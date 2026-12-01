import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertCircle,
  Download,
  FileBarChart2,
  FolderOpen,
  Printer,
  Search,
} from 'lucide-react';
import { useAppTranslation } from '../../i18n/LanguageContext';
import type {
  InspectionHistoryRecord,
  OverallVerdict,
} from '../../types/inspection';
import {
  buildInspectionCsvReport,
  filterHistoryRecords,
} from '../../utils/inspectionValidation';
import { buildFeaturesFromPayload, parseApiResponse } from '../../utils/apiHelpers';
import { VerdictIndicator } from '../../components/ui/StatusBadge';
import { InspectionResultsView } from '../../components/results/InspectionResultsView';

const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000';
type ActiveTab = 'history' | 'analysis' | 'reports';

export const HistoryReportsPage: React.FC = () => {
  const { t, effectiveReducedMotion } = useAppTranslation();
  const [activeTab, setActiveTab] = useState<ActiveTab>('history');
  const [records, setRecords] = useState<InspectionHistoryRecord[]>([]);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [loadedDetailIds, setLoadedDetailIds] = useState<Record<string, boolean>>({});
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [verdictFilter, setVerdictFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  useEffect(() => {
    setHistoryError(null);
    fetch(`${API_BASE}/api/v1/inspections?limit=100&offset=0`)
      .then((res) => parseApiResponse<{ inspections: Record<string, any>[] }>(res, 'Failed to load inspection history.'))
      .then((data) => {
        const items = data?.inspections || [];
        const summaries: InspectionHistoryRecord[] = items.map((item) => {
          const id = String(item.inspection_id);
          const isFailed = String(item.status || '').toUpperCase() === 'FAILED';
          const rawStatus = String(item.result_status || '').toUpperCase();
          const verdict: OverallVerdict = isFailed
            ? 'MISMATCH'
            : rawStatus === 'PASS' || rawStatus === 'PERFECT'
              ? 'PERFECT'
              : rawStatus === 'FAIL' || rawStatus === 'MISMATCH'
                ? 'MISMATCH'
                : 'NOT CONFIRMED';
          const partName = item.source_image_filename?.replace(/\.[^.]+$/, '') || id.slice(0, 8);
          const stepFileName = item.source_drawing_filename || (isFailed ? 'FAILED RUN' : 'Image-only');
          return {
            inspectionId: id,
            partName,
            stepFileName,
            inspectedAt: item.completed_at || item.created_at || new Date().toISOString(),
            verdict,
            featureCount: Number(item.feature_count || 0),
            isDemoData: false,
            result: {
              inspectionId: id,
              jobId: id,
              partName,
              stepReference: {
                id: 'summary',
                fileName: stepFileName,
                fileSizeBytes: 0,
                extension: '.step',
                uploadedAt: item.created_at || new Date().toISOString(),
                uploadMode: 'backend',
              },
              verdict,
              isDemoData: false,
              inspectedAt: item.completed_at || item.created_at || new Date().toISOString(),
              features: [],
              annotatedImages: [],
              warnings: isFailed && item.error_message ? [`Inspection failed: ${item.error_message}`] : [],
            },
          };
        });
        setRecords(summaries);
        if (summaries.length > 0) {
          setSelectedRecordId(summaries[0].inspectionId);
        }
      })
      .catch((err: unknown) => {
        setHistoryError(err instanceof Error ? err.message : 'Unable to reach backend history API.');
      });
  }, []);

  useEffect(() => {
    if (!selectedRecordId || loadedDetailIds[selectedRecordId]) return;
    let cancelled = false;

    Promise.all([
      fetch(`${API_BASE}/api/v1/inspections/${selectedRecordId}/measurements?limit=500&offset=0`).then((r) =>
        r.ok ? r.json() : { measurements: [] },
      ),
      fetch(`${API_BASE}/api/v1/inspections/${selectedRecordId}/files`).then((r) =>
        r.ok ? r.json() : { files: [] },
      ),
      fetch(`${API_BASE}/api/v1/inspections/${selectedRecordId}/report`).then((r) =>
        r.ok ? r.json() : { report: {} },
      ),
    ]).then(([measRes, filesRes, reportRes]) => {
      if (cancelled) return;
      const files = filesRes.files || [];
      const sourceImg = files.find((f: Record<string, any>) => f.kind === 'SOURCE_IMAGE');
      const sourceDrw = files.find((f: Record<string, any>) => f.kind === 'SOURCE_DRAWING');
      const annotatedImages = files
        .filter((f: Record<string, any>) => f.kind === 'ANNOTATED_IMAGE' && f.content_url)
        .map((f: Record<string, any>) => ({
          label: f.original_filename || 'Annotated Result',
          imageUrl: `${API_BASE}${f.content_url}`,
          kind: 'annotated' as const,
        }));

      const features = buildFeaturesFromPayload({
        measurements: measRes.measurements || [],
        report: reportRes.report || {},
      });

      setLoadedDetailIds((prev) => ({ ...prev, [selectedRecordId]: true }));
      setRecords((prev) =>
        prev.map((rec) => {
          if (rec.inspectionId !== selectedRecordId) return rec;
          const partName = sourceImg?.original_filename?.replace(/\.[^.]+$/, '') || rec.partName;
          const stepFileName = sourceDrw?.original_filename || rec.stepFileName;
          return {
            ...rec,
            partName,
            stepFileName,
            featureCount: features.length,
            result: {
              ...rec.result,
              partName,
              stepReference: {
                ...rec.result.stepReference,
                id: sourceDrw?.file_id || rec.result.stepReference.id,
                fileName: stepFileName,
                fileSizeBytes: sourceDrw?.size_bytes || 0,
              },
              features,
              annotatedImages,
              warnings: [
                ...(rec.result.warnings || []),
                ...(reportRes.report?.warnings || []),
                ...(reportRes.report?.notes || []),
              ],
            },
          };
        }),
      );
    });

    return () => {
      cancelled = true;
    };
  }, [selectedRecordId, loadedDetailIds]);

  const filteredRecords = useMemo(
    () =>
      filterHistoryRecords(records, {
        searchQuery,
        verdictFilter,
        dateFrom,
        dateTo,
      }),
    [records, searchQuery, verdictFilter, dateFrom, dateTo],
  );

  const selectedRecord = useMemo(
    () =>
      records.find((r) => r.inspectionId === selectedRecordId) ??
      filteredRecords[0] ??
      null,
    [records, filteredRecords, selectedRecordId],
  );

  const chartData = useMemo(() => {
    if (!selectedRecord) return [];
    return selectedRecord.result.features
      .filter((f) => f.deviationMm !== null && f.deviationMm !== undefined)
      .map((f) => ({
        name: f.markerId || f.id,
        fullName: f.name,
        deviation: Number((f.deviationMm ?? 0).toFixed(4)),
        status: f.status,
      }));
  }, [selectedRecord]);

  const downloadFile = (content: string, mime: string, filename: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-[#DCE3E8] bg-[#FFFFFF] p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-[#17232D]">
              {t.history.title}
            </h1>
            <p className="mt-1 text-sm text-[#455563]">
              {t.history.subtitle}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div
              role="tablist"
              aria-label="History and Reports sections"
              className="inline-flex rounded-lg bg-[#E9EFF2] p-1"
            >
              {(
                [
                  { id: 'history', label: t.history.tabHistory },
                  { id: 'analysis', label: t.history.tabAnalysis },
                  { id: 'reports', label: t.history.tabReports },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    activeTab === tab.id
                      ? 'text-[#17232D]'
                      : 'text-[#455563] hover:text-[#17232D]'
                  }`}
                >
                  {activeTab === tab.id && (
                    <motion.span
                      layoutId={
                        effectiveReducedMotion ? undefined : 'history-tab-pill'
                      }
                      transition={{ type: 'spring', stiffness: 440, damping: 34 }}
                      className="absolute inset-0 rounded-md bg-[#FFFFFF] shadow-sm"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {historyError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-[#DC5454]/40 bg-[#DC5454]/8 px-4 py-3 text-sm text-[#DC5454]"
        >
          <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">Unable to load inspection history</p>
            <p className="mt-0.5 text-xs">{historyError}</p>
          </div>
        </div>
      )}

      {!historyError && records.length === 0 ? (
        <section className="rounded-xl border border-[#DCE3E8] bg-[#FFFFFF] p-8 sm:p-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg bg-[#E9EFF2] text-[#647586]">
            <FolderOpen className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-[#17232D]">
            {t.history.emptyTitle}
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-[#647586]">
            {t.history.emptyBody}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              to="/app/inspect"
              className="rounded-md bg-[#087E8B] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#066875] transition-colors"
            >
              {t.history.startFirstBtn}
            </Link>
          </div>
        </section>
      ) : (
        <AnimatePresence mode="wait">
          {activeTab === 'history' && (
            <motion.div
              key="tab-history"
              initial={effectiveReducedMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={effectiveReducedMotion ? undefined : { opacity: 0, y: -6 }}
              transition={
                effectiveReducedMotion ? { duration: 0 } : { duration: 0.2 }
              }
              className="space-y-6"
            >
              <section className="rounded-xl border border-[#DCE3E8] bg-[#FFFFFF] p-5 space-y-4">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                  <div className="relative md:col-span-5">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#647586]"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      aria-label={t.history.searchPlaceholder}
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t.history.searchPlaceholder}
                      className="w-full rounded-md border border-[#DCE3E8] bg-[#F2F5F7] py-2 pl-9 pr-3 text-xs text-[#17232D] focus:border-[#087E8B] focus:bg-[#FFFFFF] focus:outline-none"
                    />
                  </div>

                  <div className="md:col-span-3">
                    <select
                      aria-label={t.history.allVerdicts}
                      value={verdictFilter}
                      onChange={(e) => setVerdictFilter(e.target.value)}
                      className="w-full rounded-md border border-[#DCE3E8] bg-[#F2F5F7] px-3 py-2 text-xs text-[#17232D] focus:border-[#087E8B] focus:outline-none"
                    >
                      <option value="ALL">{t.history.allVerdicts}</option>
                      <option value="PERFECT">{t.verdicts.PERFECT}</option>
                      <option value="NOT CONFIRMED">
                        {t.verdicts['NOT CONFIRMED']}
                      </option>
                      <option value="MISMATCH">{t.verdicts.MISMATCH}</option>
                    </select>
                  </div>

                  <div className="md:col-span-2">
                    <input
                      type="date"
                      aria-label={t.history.dateFrom}
                      value={dateFrom}
                      onChange={(e) => setDateFrom(e.target.value)}
                      className="w-full rounded-md border border-[#DCE3E8] bg-[#F2F5F7] px-2.5 py-2 text-xs text-[#17232D] focus:border-[#087E8B] focus:outline-none"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <input
                      type="date"
                      aria-label={t.history.dateTo}
                      value={dateTo}
                      onChange={(e) => setDateTo(e.target.value)}
                      className="w-full rounded-md border border-[#DCE3E8] bg-[#F2F5F7] px-2.5 py-2 text-xs text-[#17232D] focus:border-[#087E8B] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[600px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#DCE3E8] text-[#647586]">
                        <th className="py-2.5 pr-3 font-medium">ID</th>
                        <th className="py-2.5 px-3 font-medium">
                          {t.results.partLabel}
                        </th>
                        <th className="py-2.5 px-3 font-medium">
                          {t.results.stepFileLabel}
                        </th>
                        <th className="py-2.5 px-3 font-medium">
                          {t.results.verdictLabel}
                        </th>
                        <th className="py-2.5 px-3 text-right font-medium">
                          {t.results.featuresCountLabel}
                        </th>
                        <th className="py-2.5 pl-3 text-right font-medium" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DCE3E8]">
                      {filteredRecords.map((rec) => {
                        const isSelected =
                          selectedRecord?.inspectionId === rec.inspectionId;
                        return (
                          <tr
                            key={rec.inspectionId}
                            className={
                              isSelected ? 'bg-[#087E8B]/8' : 'hover:bg-[#F2F5F7]'
                            }
                          >
                            <td className="py-3 pr-3 font-mono tabular-nums text-[#17232D]">
                              {rec.inspectionId.slice(0, 8)}...
                            </td>
                            <td className="py-3 px-3 font-medium text-[#17232D]">
                              {rec.partName}
                            </td>
                            <td className="py-3 px-3 font-mono text-[#455563]">
                              {rec.stepFileName}
                            </td>
                            <td className="py-3 px-3">
                              <VerdictIndicator verdict={rec.verdict} />
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums text-[#17232D]">
                              {rec.featureCount}
                            </td>
                            <td className="py-3 pl-3 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedRecordId(rec.inspectionId)
                                }
                                className="rounded border border-[#DCE3E8] bg-[#FFFFFF] px-2.5 py-1 text-xs font-medium text-[#087E8B] hover:border-[#087E8B]"
                              >
                                {t.history.openDetailsBtn}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              {selectedRecord && (
                <InspectionResultsView result={selectedRecord.result} />
              )}
            </motion.div>
          )}

          {activeTab === 'analysis' && (
            <motion.section
              key="tab-analysis"
              initial={effectiveReducedMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={effectiveReducedMotion ? undefined : { opacity: 0, y: -6 }}
              transition={
                effectiveReducedMotion ? { duration: 0 } : { duration: 0.2 }
              }
              className="rounded-xl border border-[#DCE3E8] bg-[#FFFFFF] p-6"
            >
              {selectedRecord && chartData.length > 0 ? (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-base font-semibold text-[#17232D]">
                        {t.history.analysisChartTitle}
                      </h2>
                      <p className="mt-1 text-xs text-[#647586]">
                        {selectedRecord.partName} ({selectedRecord.inspectionId})
                      </p>
                    </div>
                    <VerdictIndicator verdict={selectedRecord.verdict} />
                  </div>

                  <div className="mt-6 h-[340px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={chartData}
                        margin={{ top: 16, right: 24, left: 8, bottom: 16 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#DCE3E8" />
                        <XAxis
                          dataKey="name"
                          tick={{ fontSize: 12, fill: '#455563' }}
                        />
                        <YAxis
                          tick={{ fontSize: 12, fill: '#455563' }}
                          unit=" mm"
                        />
                        <Tooltip
                          formatter={(val: unknown) => [`${val} mm`, 'Deviation']}
                        />
                        <ReferenceLine y={0} stroke="#17232D" />
                        <Bar dataKey="deviation" radius={[4, 4, 0, 0]}>
                          {chartData.map((entry) => (
                            <Cell
                              key={entry.name}
                              fill={
                                entry.status === 'OK'
                                  ? '#16A36A'
                                  : entry.status === 'DETECTED'
                                    ? '#A4B83D'
                                    : '#DC5454'
                              }
                            />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              ) : (
                <div className="py-10 text-center">
                  <FileBarChart2
                    className="mx-auto h-8 w-8 text-[#8495A5]"
                    aria-hidden="true"
                  />
                  <h2 className="mt-3 font-display text-base font-semibold text-[#17232D]">
                    {t.history.analysisEmptyTitle}
                  </h2>
                  <p className="mt-1 text-sm text-[#647586]">
                    {t.history.analysisEmptyBody}
                  </p>
                </div>
              )}
            </motion.section>
          )}

          {activeTab === 'reports' && (
            <motion.section
              key="tab-reports"
              initial={effectiveReducedMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={effectiveReducedMotion ? undefined : { opacity: 0, y: -6 }}
              transition={
                effectiveReducedMotion ? { duration: 0 } : { duration: 0.2 }
              }
              className="rounded-xl border border-[#DCE3E8] bg-[#FFFFFF] p-6 space-y-4"
            >
              {filteredRecords.map((rec) => (
                <div
                  key={rec.inspectionId}
                  className="flex flex-col gap-4 rounded-lg border border-[#DCE3E8] bg-[#F2F5F7] p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[#17232D]">
                        {rec.inspectionId}
                      </span>
                      <span className="text-sm font-medium text-[#17232D]">
                        {rec.partName}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#647586] font-mono">
                      {rec.stepFileName} · {rec.featureCount} features
                    </p>
                  </div>

                  <div className="no-print flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        downloadFile(
                          buildInspectionCsvReport(rec.result),
                          'text/csv;charset=utf-8',
                          `${rec.inspectionId}_report.csv`,
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#DCE3E8] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#17232D] hover:border-[#087E8B] hover:text-[#087E8B]"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t.results.exportCsv}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadFile(
                          JSON.stringify(rec.result, null, 2),
                          'application/json;charset=utf-8',
                          `${rec.inspectionId}_report.json`,
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#DCE3E8] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#17232D] hover:border-[#087E8B] hover:text-[#087E8B]"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t.results.exportJson}</span>
                    </button>
                    <a
                      href={`${API_BASE}/api/v1/inspections/${rec.inspectionId}/report`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#DCE3E8] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#17232D] hover:border-[#087E8B] hover:text-[#087E8B]"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Raw Backend JSON</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#DCE3E8] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#17232D] hover:border-[#087E8B] hover:text-[#087E8B]"
                    >
                      <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t.results.printReport}</span>
                    </button>
                  </div>
                </div>
              ))}
            </motion.section>
          )}
        </AnimatePresence>
      )}
    </div>
  );
};

