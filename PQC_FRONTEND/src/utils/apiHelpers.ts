import type { InspectionFeatureResult } from '../types/inspection';

export function buildFeaturesFromPayload(
  payload: Record<string, any>,
): InspectionFeatureResult[] {
  const measurements = payload.measurements || [];
  if (Array.isArray(measurements) && measurements.length > 0) {
    return measurements.map((m: Record<string, any>, index: number) => {
      const nominal = m.nominal || {};
      const measured = m.measured || {};
      const dev = m.diameter_dev_mm ?? m.position_dev_mm ?? null;
      const rawStatus = String(m.status || '').toUpperCase();
      const status =
        rawStatus === 'MISSING'
          ? 'MISSING'
          : !m.status || rawStatus === 'NOT MEASURED'
            ? 'DETECTED'
            : String(m.status);

      return {
        id: String(m.feature_id || m.id || `F-${index + 1}`),
        markerId: String(m.feature_id || m.id || `F-${index + 1}`),
        name: String(m.feature_id || m.id || `Feature ${index + 1}`),
        featureType: String(m.kind || m.shape || 'feature'),
        status,
        nominalMm: typeof nominal.d === 'number' ? nominal.d : null,
        measuredMm:
          typeof measured.d === 'number'
            ? measured.d
            : typeof measured.size === 'number'
              ? measured.size
              : null,
        deviationMm: typeof dev === 'number' ? dev : null,
        notes: m.note ? String(m.note) : undefined,
      };
    });
  }

  const report = payload.report || {};
  const features: InspectionFeatureResult[] = [];

  if (report.outer_rim_fit && typeof report.outer_rim_fit.d === 'number') {
    features.push({
      id: 'OUTER_RIM',
      markerId: 'RIM',
      name: 'Outer Rim',
      featureType: report.outline?.shape || 'round',
      status: 'DETECTED',
      measuredMm: Number(report.outer_rim_fit.d.toFixed(2)),
      notes: `${Number(report.outer_rim_fit.d).toFixed(1)} px diameter`,
    });
  }

  if (report.bore && typeof report.bore.d === 'number') {
    features.push({
      id: 'CENTRAL_BORE',
      markerId: 'BORE',
      name: 'Central Bore',
      featureType: 'bore',
      status: 'DETECTED',
      measuredMm: Number(report.bore.d.toFixed(2)),
      notes: `${Number(report.bore.d).toFixed(1)} px diameter`,
    });
  }

  const holes = Array.isArray(report.holes) ? report.holes : [];
  holes.forEach((h: Record<string, any>, idx: number) => {
    const holeNum = h.n ?? idx + 1;
    features.push({
      id: `H${holeNum}`,
      markerId: `H${holeNum}`,
      name: `Hole #${holeNum}`,
      featureType: `${h.type || 'standard'} hole`,
      status: h.quality_ok === false ? 'DEVIATES' : 'DETECTED',
      measuredMm: typeof h.d === 'number' ? Number(h.d.toFixed(2)) : null,
      notes: `${Number(h.d || 0).toFixed(1)} px · R=${Number(h.R || 0).toFixed(1)} px`,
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

export async function validateStepFileContent(
  file: File,
): Promise<{ valid: boolean; reason?: string }> {
  const headerSlice = await file.slice(0, 512).text();
  if (!headerSlice.includes('ISO-10303-21')) {
    return {
      valid: false,
      reason: 'Invalid STEP file: missing ISO-10303-21 header.',
    };
  }
  return { valid: true };
}

export async function parseApiResponse<T = Record<string, any>>(
  response: Response,
  fallbackError = 'Backend request failed.',
): Promise<T> {
  const contentType = response.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');

  if (!response.ok) {
    let detail = fallbackError;
    if (isJson) {
      const errBody = await response.json().catch(() => null);
      detail = errBody?.message || errBody?.detail || detail;
    } else {
      const text = await response.text().catch(() => '');
      if (text.trim()) detail = `${fallbackError} (HTTP ${response.status})`;
    }

    if (response.status === 413) throw new Error(`File too large: ${detail}`);
    if (response.status === 415) throw new Error(`Unsupported file format: ${detail}`);
    if (response.status === 422) throw new Error(`Validation / dependency error: ${detail}`);
    if (response.status === 429) throw new Error(`Server busy (rate limited): ${detail}`);
    if (response.status === 504) throw new Error(`Inspection timed out: ${detail}`);
    throw new Error(`${detail} (HTTP ${response.status})`);
  }

  if (!isJson) {
    throw new Error(`Expected JSON from backend but received ${contentType || 'unknown content'}.`);
  }
  return (await response.json()) as T;
}
