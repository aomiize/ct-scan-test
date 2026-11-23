/**
 * The edge → server contract: eight de-identified measurements plus four quality codes.
 *
 * This file is shared by the browser (builds and checks the payload before it is sent) and the report route
 * (checks it again before anything reaches the language model). Because every field must be a number, the payload
 * cannot carry a name, an ID, a date or a DICOM tag, whatever a bug elsewhere might put in it. The quality codes are
 * small integers from fixed sets: they say which vertebral levels the range covers and whether the HU and spacing
 * checks passed, so the report can name the real range and skip interpretations the data cannot support.
 */

export const EDGE_FIELDS = [
  'muscle_volume_mm3',
  'muscle_density_hu',
  'sfat_volume_mm3',
  'vfat_volume_mm3',
  'mfat_volume_mm3',
  'total_fat_volume_mm3',
  'body_volume_mm3',
  'body_height_mm',
] as const;

export type EdgeField = (typeof EDGE_FIELDS)[number];

/** Quality codes: integers only, each from a fixed set (see QC_ALLOWED). */
export const QC_FIELDS = ['range_top_level', 'range_bottom_level', 'hu_calibrated', 'spacing_status'] as const;
export type QcField = (typeof QC_FIELDS)[number];
/** Level codes: 0 = not identified, 1–12 = T1–T12, 13–17 = L1–L5, 18 = S1 (lib/quality.ts LEVELS). */
export const QC_ALLOWED: Record<QcField, number[]> = {
  range_top_level: Array.from({ length: 19 }, (_, i) => i),
  range_bottom_level: Array.from({ length: 19 }, (_, i) => i),
  hu_calibrated: [0, 1],
  spacing_status: [0, 1, 2],
};
export const QC_FIELD_INFO: Record<QcField, string> = {
  range_top_level: 'Top vertebral level of the analysed range (0 = not identified)',
  range_bottom_level: 'Bottom vertebral level of the analysed range (0 = not identified)',
  hu_calibrated: 'Volume is HU-calibrated CT (1) or not (0)',
  spacing_status: 'Voxel spacing: 1 = from header, 2 = assumed 1 × 1 × 1 mm, 0 = implausible',
};

export type EdgePayload = Record<EdgeField, number | null> & Record<QcField, number>;

export const EDGE_FIELD_INFO: Record<EdgeField, { label: string; unit: string }> = {
  muscle_volume_mm3: { label: 'Muscle volume', unit: 'mm³' },
  muscle_density_hu: { label: 'Mean muscle density', unit: 'HU' },
  sfat_volume_mm3: { label: 'Subcutaneous fat volume', unit: 'mm³' },
  vfat_volume_mm3: { label: 'Visceral fat volume', unit: 'mm³' },
  mfat_volume_mm3: { label: 'Intramuscular fat volume', unit: 'mm³' },
  total_fat_volume_mm3: { label: 'Total fat volume', unit: 'mm³' },
  body_volume_mm3: { label: 'Body volume', unit: 'mm³' },
  body_height_mm: { label: 'Height of the analysed range', unit: 'mm' },
};

/** Largest serialised size accepted. An admissible payload is at most 428 bytes. */
export const EDGE_MAX_BYTES = 1024;

export interface EdgeCheck {
  ok: boolean;
  errors: string[];
  bytes: number;
}

/**
 * Whitelist validation. Blocks the payload if it is not a plain object, has any key outside the twelve fields,
 * misses one, holds anything but a finite number or null in a measurement, holds anything but an allowed integer
 * in a quality code, or is larger than EDGE_MAX_BYTES.
 */
export function validateEdgePayload(o: unknown): EdgeCheck {
  const errors: string[] = [];
  let bytes = 0;
  try {
    bytes = new TextEncoder().encode(JSON.stringify(o)).length;
  } catch {
    return { ok: false, errors: ['payload cannot be serialised'], bytes: 0 };
  }
  if (!o || typeof o !== 'object' || Array.isArray(o) || Object.getPrototypeOf(o) !== Object.prototype) {
    return { ok: false, errors: ['payload must be a plain JSON object'], bytes };
  }
  const allowed = new Set<string>([...EDGE_FIELDS, ...QC_FIELDS]);
  for (const k of Object.keys(o)) if (!allowed.has(k)) errors.push(`field "${k}" is not in the whitelist`);
  for (const k of EDGE_FIELDS) {
    if (!(k in o)) {
      errors.push(`field "${k}" is missing`);
      continue;
    }
    const v = (o as Record<string, unknown>)[k];
    if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) errors.push(`field "${k}" must be a number (got ${typeof v})`);
    else if (typeof v === 'number' && v < 0 && k !== 'muscle_density_hu') errors.push(`field "${k}" cannot be negative`);
  }
  for (const k of QC_FIELDS) {
    if (!(k in o)) {
      errors.push(`field "${k}" is missing`);
      continue;
    }
    const v = (o as Record<string, unknown>)[k];
    if (typeof v !== 'number' || !QC_ALLOWED[k].includes(v)) errors.push(`field "${k}" must be one of ${QC_ALLOWED[k][0]}…${QC_ALLOWED[k].at(-1)}`);
  }
  if (!errors.length && EDGE_FIELDS.every((k) => (o as EdgePayload)[k] == null)) errors.push('all measurements are empty');
  if (bytes > EDGE_MAX_BYTES) errors.push(`payload is ${bytes} bytes, limit ${EDGE_MAX_BYTES}`);
  return { ok: errors.length === 0, errors, bytes };
}

/**
 * Server-side guard: measurements that a failed check makes meaningless are cleared even if the browser sent them,
 * so the prompt never sees a density from a non-HU volume.
 */
export function enforceQuality(p: EdgePayload): EdgePayload {
  const q = { ...p };
  if (q.hu_calibrated !== 1) {
    q.muscle_density_hu = null;
    q.body_volume_mm3 = null;
  }
  if (q.spacing_status === 0) for (const k of EDGE_FIELDS) if (k !== 'muscle_density_hu') q[k] = null;
  return q;
}

/**
 * Indices computed from the eight values at the prompt stage, so the model does not have to do arithmetic.
 * Muscle-density cut-offs are Martin et al. 2013 (L3 single slice: < 41 HU if BMI < 25, < 33 HU if BMI ≥ 25).
 * BMI is not transmitted, so density between 33 and 41 HU is reported as indeterminate.
 */
export interface DerivedIndices {
  vfat_sfat_ratio: number | null;
  total_fat_share_of_body_pct: number | null;
  sfat_share_of_body_pct: number | null;
  vfat_share_of_body_pct: number | null;
  muscle_share_of_body_pct: number | null;
  mean_muscle_cross_section_cm2: number | null;
  mean_vfat_cross_section_cm2: number | null;
  mfat_share_of_muscle_compartment_pct: number | null;
  myosteatosis: 'likely' | 'indeterminate without BMI' | 'not indicated' | 'not available';
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
const div = (a: number | null, b: number | null, scale = 1, d = 2) => (a != null && b != null && b > 0 ? round((a / b) * scale, d) : null);

export function deriveIndices(p: EdgePayload): DerivedIndices {
  const hu = p.muscle_density_hu;
  return {
    vfat_sfat_ratio: div(p.vfat_volume_mm3, p.sfat_volume_mm3),
    total_fat_share_of_body_pct: div(p.total_fat_volume_mm3, p.body_volume_mm3, 100, 1),
    sfat_share_of_body_pct: div(p.sfat_volume_mm3, p.body_volume_mm3, 100, 1),
    vfat_share_of_body_pct: div(p.vfat_volume_mm3, p.body_volume_mm3, 100, 1),
    muscle_share_of_body_pct: div(p.muscle_volume_mm3, p.body_volume_mm3, 100, 1),
    // volume / height = average area per mm of height, in mm²; /100 → cm²
    mean_muscle_cross_section_cm2: div(p.muscle_volume_mm3, p.body_height_mm, 1 / 100, 1),
    mean_vfat_cross_section_cm2: div(p.vfat_volume_mm3, p.body_height_mm, 1 / 100, 1),
    mfat_share_of_muscle_compartment_pct:
      p.mfat_volume_mm3 != null && p.muscle_volume_mm3 != null ? div(p.mfat_volume_mm3, p.mfat_volume_mm3 + p.muscle_volume_mm3, 100, 1) : null,
    myosteatosis: hu == null ? 'not available' : hu < 33 ? 'likely' : hu < 41 ? 'indeterminate without BMI' : 'not indicated',
  };
}
