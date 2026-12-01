import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FileBox,
  Loader2,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAppTranslation } from '../../i18n/LanguageContext';
import type {
  InspectionFeatureResult,
  InspectionResult,
  OverallVerdict,
  PartImageFile,
  StepReferenceFile,
  StepUploadStatus,
} from '../../types/inspection';
import {
  formatBytes,
  validateStepFile,
} from '../../utils/inspectionValidation';
import { parseApiResponse, validateStepFileContent } from '../../utils/apiHelpers';
import { InspectionResultsView } from '../../components/results/InspectionResultsView';
import { PartCapturePanel } from '../../components/inspection/PartCapturePanel';

const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000';
type WorkflowStage = 1 | 2 | 3;

function parseBackendVerdict(raw: unknown): OverallVerdict | undefined {
  if (raw === 'PERFECT' || raw === 'NOT CONFIRMED' || raw === 'MISMATCH') {
    return raw;
  }
  return undefined;
}

export function mapBackendFeatures(
  measurements: Record<string, any>[],
  report: Record<string, any>,
): InspectionFeatureResult[] {
  if (Array.isArray(measurements) && measurements.length > 0) {
    return measurements.map((m, index) => {
      const nominal = m.nominal || {};
      const measured = m.measured || {};
      const diameterDev =
        typeof m.diameter_dev_mm === 'number' ? m.diameter_dev_mm : null;
      const positionDev =
        typeof m.position_dev_mm === 'number' ? m.position_dev_mm : null;
      const noteParts: string[] = [];
      if (positionDev !== null) {
        noteParts.push(
          `pos dev: ${positionDev > 0 ? '+' : ''}${positionDev.toFixed(3)} mm`,
        );
      }
      if (m.note) {
        noteParts.push(String(m.note));
      }
      return {
        id: String(m.feature_id || m.id || `F-${index + 1}`),
        markerId: String(m.feature_id || m.id || `F-${index + 1}`),
        name: String(m.feature_id || m.id || `Feature ${index + 1}`),
        featureType: String(m.kind || m.shape || 'feature'),
        status: String(m.status || 'UNKNOWN'),
        nominalMm: typeof nominal.d === 'number' ? nominal.d : null,
        measuredMm:
          typeof measured.d === 'number'
            ? measured.d
            : typeof measured.size === 'number'
              ? measured.size
              : null,
        // Strictly diameter deviation only; never mix position_dev_mm here
        deviationMm: diameterDev,
        notes: noteParts.length > 0 ? noteParts.join(' · ') : undefined,
      };
    });
  }

  // Image-only mode (no drawing comparison): never put pixel values in measuredMm,
  // never hardcode OK, and never fabricate DEVIATES from edge quality flags.
  const features: InspectionFeatureResult[] = [];

  if (report?.outer_rim_fit && typeof report.outer_rim_fit.d === 'number') {
    features.push({
      id: 'OUTER_RIM',
      markerId: 'RIM',
      name: 'Outer Rim',
      featureType: report.outline?.shape || 'round',
      status: 'DETECTED',
      nominalMm: null,
      measuredMm: null,
      deviationMm: null,
      notes: `${Number(report.outer_rim_fit.d).toFixed(1)} px (uncalibrated)`,
    });
  }

  if (report?.bore && typeof report.bore.d === 'number') {
    features.push({
      id: 'CENTRAL_BORE',
      markerId: 'BORE',
      name: 'Central Bore',
      featureType: 'bore',
      status: 'DETECTED',
      nominalMm: null,
      measuredMm: null,
      deviationMm: null,
      notes: `${Number(report.bore.d).toFixed(1)} px (uncalibrated)`,
    });
  }

  const holes = Array.isArray(report?.holes) ? report.holes : [];
  holes.forEach((h: Record<string, any>, idx: number) => {
    const holeNum = h.n ?? idx + 1;
    const qualityTag = h.quality_ok === false ? ' · low edge fit' : '';
    features.push({
      id: `H${holeNum}`,
      markerId: `H${holeNum}`,
      name: `Hole #${holeNum}`,
      featureType: `${h.type || 'standard'} hole`,
      status: 'DETECTED',
      nominalMm: null,
      measuredMm: null,
      deviationMm: null,
      notes: `${Number(h.d || 0).toFixed(1)} px · R=${Number(h.R || 0).toFixed(1)} px${qualityTag}`,
    });
  });

  const notches = Array.isArray(report.notches) ? report.notches : [];
  notches.forEach((n: Record<string, any>, idx: number) => {
    const notchNum = n.n ?? idx + 1;
    features.push({
      id: `NOTCH_${notchNum}`,
      markerId: `N${notchNum}`,
      name: `Notch #${notchNum}`,
      featureType: 'notch',
      status: 'DETECTED',
      notes: n.span_deg ? `Span: ${Number(n.span_deg).toFixed(1)} deg` : 'Detected notch',
    });
  });

  return features;
}

export const NewInspectionPage: React.FC = () => {
  const { t, effectiveReducedMotion } = useAppTranslation();
  const [stage, setStage] = useState<WorkflowStage>(1);

  const [selectedStepFile, setSelectedStepFile] = useState<File | null>(null);
  const [stepReference, setStepReference] = useState<StepReferenceFile | null>(null);
  const [stepStatus, setStepStatus] = useState<StepUploadStatus>('idle');
  const [stepError, setStepError] = useState<string | null>(null);
  const [isDraggingStep, setIsDraggingStep] = useState(false);
  const [stageUnlockHint, setStageUnlockHint] = useState<string | null>(null);
  const stepInputRef = useRef<HTMLInputElement | null>(null);
  const capturePanelRef = useRef<HTMLDivElement | null>(null);
  const stepPanelRef = useRef<HTMLElement | null>(null);
  const autoAdvanceTimerRef = useRef<number | null>(null);

  const [partImage, setPartImage] = useState<PartImageFile | null>(null);

  const [liveResult, setLiveResult] = useState<InspectionResult | null>(null);
  const [stage3Loading, setStage3Loading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current) {
        window.clearTimeout(autoAdvanceTimerRef.current);
      }
    };
  }, []);

  const scrollToCapturePanel = () => {
    capturePanelRef.current?.scrollIntoView({
      behavior: effectiveReducedMotion ? 'auto' : 'smooth',
      block: 'start',
    });
  };

  const scrollToStepPanel = () => {
    stepPanelRef.current?.scrollIntoView({
      behavior: effectiveReducedMotion ? 'auto' : 'smooth',
      block: 'start',
    });
  };

  const handleStepFileSelection = async (file: File | undefined) => {
    if (!file) return;
    setStepError(null);
    setStageUnlockHint(null);
    setStepStatus('validating');
    const check = validateStepFile(file);
    if (!check.valid) {
      setSelectedStepFile(null);
      setStepReference(null);
      setStepStatus('error');
      if (check.reasonCode === 'DXF_NOT_SUPPORTED') {
        setStepError(t.inspection.stage1ErrorDxf);
      } else if (check.reasonCode === 'EMPTY_FILE') {
        setStepError(t.inspection.stage1ErrorEmpty);
      } else if (check.reasonCode === 'FILE_TOO_LARGE') {
        setStepError(t.inspection.stage1ErrorTooLarge);
      } else {
        setStepError(t.inspection.stage1ErrorFormat);
      }
      return;
    }

    const headerCheck = await validateStepFileContent(file);
    if (!headerCheck.valid) {
      setSelectedStepFile(null);
      setStepReference(null);
      setStepStatus('error');
      setStepError(headerCheck.reason || t.inspection.stage1ErrorFormat);
      return;
    }
    setSelectedStepFile(file);
    setStepReference(null);
    setStepStatus('selected');
  };

  const runStepAttach = (fileToAttach: File) => {
    setStepError(null);
    const ext = fileToAttach.name.toLowerCase().endsWith('.stp') ? '.stp' : '.step';
    setStepReference({
      id: `step-${Date.now()}`,
      fileName: fileToAttach.name,
      fileSizeBytes: fileToAttach.size,
      extension: ext,
      uploadedAt: new Date().toISOString(),
      uploadMode: 'backend',
      partLabel: fileToAttach.name.replace(/\.(step|stp)$/i, ''),
      rawFile: fileToAttach,
    });
    setStepStatus('success');
    setStageUnlockHint(null);

    autoAdvanceTimerRef.current = window.setTimeout(() => {
      setStage(2);
      window.scrollTo({
        top: 0,
        behavior: effectiveReducedMotion ? 'auto' : 'smooth',
      });
    }, 350);
  };

  const handleUploadStep = () => {
    if (!selectedStepFile) return;
    runStepAttach(selectedStepFile);
  };

  const handleRemoveStepFile = () => {
    if (autoAdvanceTimerRef.current) {
      window.clearTimeout(autoAdvanceTimerRef.current);
    }
    setSelectedStepFile(null);
    setStepReference(null);
    setStepError(null);
    setStageUnlockHint(null);
    setStepStatus('idle');
    if (stepInputRef.current) {
      stepInputRef.current.value = '';
    }
  };

  const handleContinueToInspection = async () => {
    if (!partImage || stage3Loading) return;
    setStage(3);
    setLiveResult(null);
    setApiError(null);
    setStage3Loading(true);
    window.scrollTo({
      top: 0,
      behavior: effectiveReducedMotion ? 'auto' : 'smooth',
    });

    try {
      let imageFile = partImage.rawFile;
      if (!imageFile) {
        const blobRes = await fetch(partImage.previewUrl);
        const blob = await blobRes.blob();
        imageFile = new File([blob], partImage.fileName, { type: partImage.mimeType });
      }

      const formData = new FormData();
      formData.append('image', imageFile, partImage.fileName);

      if (stepReference?.rawFile) {
        formData.append('drawing', stepReference.rawFile, stepReference.fileName);
        formData.append('options', JSON.stringify({ profile: 'drawing' }));
      } else {
        formData.append('options', JSON.stringify({ profile: 'auto' }));
      }

      const response = await fetch(`${API_BASE}/api/v1/inspections`, {
        method: 'POST',
        body: formData,
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload?.message || `HTTP ${response.status}`);
      }

      const mappedFeatures = mapBackendFeatures(
        payload.measurements || [],
        payload.report || {},
      );

      const annotatedImages = (payload.files || [])
        .filter((f: Record<string, any>) => f.kind === 'ANNOTATED_IMAGE' && f.content_url)
        .map((f: Record<string, any>) => ({
          label: f.original_filename || 'Annotated Result',
          imageUrl: `${API_BASE}${f.content_url}`,
          kind: 'annotated' as const,
        }));

      if (annotatedImages.length === 0) {
        annotatedImages.push({
          label: partImage.fileName,
          imageUrl: partImage.previewUrl,
          kind: 'original' as const,
        });
      }

      const verdict = parseBackendVerdict(payload.result_status);

      const effectiveStep: StepReferenceFile = stepReference ?? {
        id: 'image-only',
        fileName: 'Image-only inspection (no STEP)',
        fileSizeBytes: 0,
        extension: '.step',
        uploadedAt: new Date().toISOString(),
        uploadMode: 'backend',
      };

      setLiveResult({
        inspectionId: String(payload.inspection_id),
        jobId: String(payload.inspection_id),
        partName: partImage.fileName.replace(/\.[^.]+$/, ''),
        stepReference: effectiveStep,
        partImage,
        verdict,
        isDemoData: false,
        inspectedAt: payload.completed_at || new Date().toISOString(),
        features: mappedFeatures,
        annotatedImages,
        warnings: [...(payload.report?.warnings || []), ...(payload.report?.notes || [])],
      });
    } catch (err: unknown) {
      setApiError(
        err instanceof Error ? err.message : 'Failed to connect to backend API.',
      );
    } finally {
      setStage3Loading(false);
    }
  };

  const handleResetAll = () => {
    handleRemoveStepFile();
    if (partImage?.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(partImage.previewUrl);
    }
    setPartImage(null);
    setLiveResult(null);
    setApiError(null);
    setStage(1);
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-[#DCE3E8] bg-[#FFFFFF] p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-[#17232D]">
              {t.inspection.pageHeading}
            </h1>
            <p className="mt-1 text-sm text-[#455563]">
              {t.inspection.pageSupport}
            </p>
          </div>

          <ol className="flex flex-wrap items-center gap-2 text-xs font-medium">
            <li>
              <button
                type="button"
                onClick={() => {
                  setStageUnlockHint(null);
                  if (stage === 1) {
                    scrollToStepPanel();
                  } else {
                    setStage(1);
                  }
                }}
                className={`rounded-md border px-3 py-1.5 whitespace-nowrap transition-colors ${
                  stage === 1
                    ? 'border-[#087E8B] bg-[#087E8B] text-white'
                    : stepReference
                      ? 'border-[#16A36A]/40 bg-[#16A36A]/10 text-[#16A36A] hover:bg-[#16A36A]/15'
                      : 'border-[#DCE3E8] bg-[#F2F5F7] text-[#647586]'
                }`}
              >
                {t.inspection.stage1Indicator}
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => {
                  if (stepReference) {
                    setStageUnlockHint(null);
                    setStage(2);
                  } else {
                    setStageUnlockHint(t.inspection.stage1UnlockNotice);
                    scrollToStepPanel();
                  }
                }}
                className={`rounded-md border px-3 py-1.5 whitespace-nowrap transition-colors ${
                  stage === 2
                    ? 'border-[#087E8B] bg-[#087E8B] text-white'
                    : partImage
                      ? 'border-[#16A36A]/40 bg-[#16A36A]/10 text-[#16A36A] hover:bg-[#16A36A]/15'
                      : stepReference
                        ? 'border-[#087E8B]/40 bg-[#087E8B]/8 text-[#087E8B] hover:bg-[#087E8B]/15'
                        : 'border-[#DCE3E8] bg-[#F2F5F7] text-[#647586] hover:border-[#087E8B]/50 hover:text-[#17232D]'
                }`}
              >
                {t.inspection.stage2Indicator}
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => {
                  if (partImage) {
                    setStageUnlockHint(null);
                    setStage(3);
                  }
                }}
                className={`rounded-md border px-3 py-1.5 whitespace-nowrap transition-colors ${
                  stage === 3
                    ? 'border-[#087E8B] bg-[#087E8B] text-white'
                    : partImage
                      ? 'border-[#087E8B]/40 bg-[#087E8B]/8 text-[#087E8B] hover:bg-[#087E8B]/15'
                      : 'border-[#DCE3E8] bg-[#F2F5F7] text-[#647586]'
                }`}
              >
                {t.inspection.stage3Indicator}
              </button>
            </li>
          </ol>
        </div>
      </section>

      <AnimatePresence mode="wait">
        {stage === 1 && (
          <motion.div
            key="stage-1"
            initial={effectiveReducedMotion ? false : { opacity: 0, x: 18 }}
            animate={{ opacity: 1, x: 0 }}
            exit={effectiveReducedMotion ? undefined : { opacity: 0, x: -18 }}
            transition={
              effectiveReducedMotion
                ? { duration: 0 }
                : { duration: 0.26, ease: [0.22, 1, 0.36, 1] }
            }
            className="mx-auto max-w-4xl space-y-6"
          >
            <div ref={capturePanelRef} className="scroll-mt-6">
              <PartCapturePanel
                variant="quick"
                headingId="quick-capture-heading"
                stepReference={stepReference}
                partImage={partImage}
                onPartImageChange={setPartImage}
                onRequestScrollToStep={scrollToStepPanel}
                onContinueToInspection={handleContinueToInspection}
              />
            </div>

            <section
              ref={stepPanelRef}
              id="step-upload-panel"
              aria-labelledby="stage1-heading"
              className="scroll-mt-6 rounded-xl border border-[#DCE3E8] bg-[#FFFFFF] p-6 sm:p-8"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2
                    id="stage1-heading"
                    className="font-display text-xl font-bold text-[#17232D]"
                  >
                    {t.inspection.stage1Heading}
                  </h2>
                  <p className="mt-1 text-xs font-medium text-[#087E8B]">
                    {t.inspection.stage1ConditionalNote}
                  </p>
                  <p className="mt-0.5 text-xs text-[#647586]">
                    {t.inspection.stage1FormatNote}
                  </p>
                </div>
              </div>

              {stepReference && !selectedStepFile ? (
                <div className="mt-5 flex flex-col gap-4 rounded-xl border border-[#16A36A]/35 bg-[#16A36A]/8 p-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-3">
                    <CheckCircle2
                      className="h-5 w-5 shrink-0 mt-0.5 text-[#16A36A]"
                      aria-hidden="true"
                    />
                    <div>
                      <p className="text-sm font-semibold text-[#17232D]">
                        {t.inspection.stepReadyBadge}:{' '}
                        <span className="font-mono">{stepReference.fileName}</span>
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={scrollToCapturePanel}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#087E8B] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#066875]"
                    >
                      <span>Back to Camera</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleRemoveStepFile}
                      className="inline-flex items-center gap-1 rounded-md border border-[#DCE3E8] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#DC5454] hover:border-[#DC5454]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t.inspection.stage1RemoveBtn}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDraggingStep(true);
                  }}
                  onDragLeave={() => setIsDraggingStep(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingStep(false);
                    handleStepFileSelection(e.dataTransfer.files?.[0]);
                  }}
                  className={`mt-5 flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
                    isDraggingStep
                      ? 'border-[#087E8B] bg-[#087E8B]/5'
                      : 'border-[#DCE3E8] bg-[#F2F5F7]'
                  }`}
                >
                  <div className="rounded-lg bg-[#FFFFFF] p-3 border border-[#DCE3E8] text-[#087E8B]">
                    <FileBox className="h-7 w-7" aria-hidden="true" />
                  </div>
                  <p className="mt-4 max-w-md text-sm text-[#455563]">
                    {t.inspection.stage1DropPrompt}
                  </p>
                  <input
                    ref={stepInputRef}
                    id="step-file-input"
                    type="file"
                    accept=".step,.stp"
                    className="hidden"
                    onChange={(e) => handleStepFileSelection(e.target.files?.[0])}
                  />
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => stepInputRef.current?.click()}
                      className="inline-flex items-center gap-2 rounded-md border border-[#087E8B] bg-[#FFFFFF] px-4 py-2 text-sm font-semibold text-[#087E8B] hover:bg-[#087E8B] hover:text-white transition-colors"
                    >
                      <Upload className="h-4 w-4" aria-hidden="true" />
                      <span>{t.inspection.stage1ChooseFile}</span>
                    </button>
                  </div>
                </div>
              )}

              {stageUnlockHint && (
                <div
                  role="status"
                  className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E5A12A]/45 bg-[#E5A12A]/12 px-4 py-3 text-xs sm:text-sm text-[#94620B]"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertCircle
                      className="h-4 w-4 shrink-0 mt-0.5 text-[#E5A12A]"
                      aria-hidden="true"
                    />
                    <span>{stageUnlockHint}</span>
                  </div>
                </div>
              )}

              {stepError && (
                <div
                  role="alert"
                  className="mt-4 flex items-start gap-2.5 rounded-lg border border-[#DC5454]/40 bg-[#DC5454]/8 px-4 py-3 text-xs sm:text-sm text-[#DC5454]"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{stepError}</span>
                </div>
              )}

              {selectedStepFile && (
                <div className="mt-5 rounded-lg border border-[#DCE3E8] bg-[#E9EFF2] p-4">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="text-xs text-[#647586]">
                        {t.inspection.stage1SelectedLabel}
                      </p>
                      <p className="mt-0.5 truncate font-mono text-sm font-semibold text-[#17232D]">
                        {selectedStepFile.name}
                      </p>
                      <p className="mt-0.5 text-xs text-[#647586] tabular-nums">
                        {t.inspection.stage1SizeLabel}:{' '}
                        {formatBytes(selectedStepFile.size)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => stepInputRef.current?.click()}
                        className="rounded-md border border-[#DCE3E8] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#455563] hover:text-[#17232D]"
                      >
                        {t.inspection.stage1ReplaceBtn}
                      </button>
                      <button
                        type="button"
                        onClick={handleRemoveStepFile}
                        className="inline-flex items-center gap-1 rounded-md border border-[#DCE3E8] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#DC5454] hover:border-[#DC5454]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t.inspection.stage1RemoveBtn}</span>
                      </button>
                      {stepStatus !== 'success' && (
                        <button
                          type="button"
                          onClick={handleUploadStep}
                          className="inline-flex items-center gap-2 rounded-md bg-[#087E8B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#066875] transition-colors"
                        >
                          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t.inspection.stage1UploadBtn}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {stepStatus === 'success' && (
                    <motion.div
                      role="status"
                      initial={effectiveReducedMotion ? false : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.22 }}
                      className="mt-4 flex items-center justify-between gap-3 rounded-md border border-[#16A36A]/40 bg-[#16A36A]/10 px-3.5 py-2.5 text-xs sm:text-sm font-medium text-[#16A36A]"
                    >
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{t.inspection.stage1SuccessMessage}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setStage(2)}
                        className="inline-flex items-center gap-1 rounded bg-[#16A36A] px-2.5 py-1 text-xs font-semibold text-white shrink-0 hover:bg-[#128a58] transition-colors"
                      >
                        <span>Next</span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </motion.div>
                  )}
                </div>
              )}
            </section>
          </motion.div>
        )}

        {stage === 2 && stepReference && (
          <motion.div
            key="stage-2"
            initial={effectiveReducedMotion ? false : { opacity: 0, x: 18 }}
            animate={{ opacity: 1, x: 0 }}
            exit={effectiveReducedMotion ? undefined : { opacity: 0, x: -18 }}
            transition={
              effectiveReducedMotion
                ? { duration: 0 }
                : { duration: 0.26, ease: [0.22, 1, 0.36, 1] }
            }
          >
            <PartCapturePanel
              variant="stage2"
              headingId="stage2-heading"
              stepReference={stepReference}
              partImage={partImage}
              onPartImageChange={setPartImage}
              onBackToStep={() => setStage(1)}
              onContinueToInspection={handleContinueToInspection}
            />
          </motion.div>
        )}

        {stage === 3 && partImage && (
          <motion.div
            key="stage-3"
            initial={effectiveReducedMotion ? false : { opacity: 0, x: 18 }}
            animate={{ opacity: 1, x: 0 }}
            exit={effectiveReducedMotion ? undefined : { opacity: 0, x: -18 }}
            transition={
              effectiveReducedMotion
                ? { duration: 0 }
                : { duration: 0.26, ease: [0.22, 1, 0.36, 1] }
            }
            className="space-y-6"
          >
            <section className="rounded-xl border border-[#DCE3E8] bg-[#FFFFFF] p-6 sm:p-8">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-xl font-bold text-[#17232D]">
                    {t.inspection.stage3Heading}
                  </h2>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#647586]">
                    <span className="font-mono text-[#17232D]">
                      {stepReference?.fileName ?? 'Image-only inspection'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-[#17232D]">
                      {partImage.fileName}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setStage(stepReference ? 2 : 1)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#DCE3E8] bg-[#F2F5F7] px-3.5 py-2 text-xs font-medium text-[#17232D] hover:border-[#087E8B]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.inspection.stage3BackToImageBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleResetAll}
                    className="rounded-md border border-[#DCE3E8] bg-[#FFFFFF] px-3.5 py-2 text-xs font-medium text-[#455563] hover:text-[#17232D]"
                  >
                    {t.inspection.stage3StartAnotherBtn}
                  </button>
                </div>
              </div>

              {stage3Loading && (
                <div className="mt-8 space-y-3">
                  <div className="flex items-center gap-3 text-sm font-medium text-[#087E8B]">
                    <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                    <span>{t.inspection.stage3Processing}</span>
                  </div>
                </div>
              )}

              {apiError && (
                <div
                  role="alert"
                  className="mt-6 flex items-start gap-2.5 rounded-lg border border-[#DC5454]/40 bg-[#DC5454]/8 px-4 py-3 text-sm text-[#DC5454]"
                >
                  <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <p className="font-semibold">Backend Inspection Error</p>
                    <p className="mt-0.5 text-xs">{apiError}</p>
                  </div>
                </div>
              )}
            </section>

            {liveResult && <InspectionResultsView result={liveResult} />}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};


