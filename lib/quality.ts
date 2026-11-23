/**
 * Checks that run in the browser before a report is generated: is the volume HU-calibrated CT, is the voxel spacing
 * plausible, and which vertebral levels does the analysed range actually cover. Measurements that depend on a failed
 * check are not transmitted (sent as null), and the report is told the range that was really analysed.
 */
import type { EdgeRange } from './edge-build';
import type { LabelMap, Volume } from './types';
import type { VolumeStats } from './volumetrics';

/** Vertebral levels in head-to-feet order. A level's code is its index + 1; 0 means "not identified". */
export const LEVELS = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12', 'L1', 'L2', 'L3', 'L4', 'L5', 'S1'] as const;
export const levelCode = (name: string) => LEVELS.indexOf(name as (typeof LEVELS)[number]) + 1;
export const levelName = (code: number | null | undefined) => (code && code >= 1 && code <= LEVELS.length ? LEVELS[code - 1] : null);

/** spacing_status: 1 = plausible values from the image header, 2 = 1 × 1 × 1 mm (usually a default, not measured), 0 = implausible. */
export type SpacingStatus = 0 | 1 | 2;

export interface QualityCheck {
  hu: { ok: boolean; min: number; airFraction: number; reason: string };
  spacing: { status: SpacingStatus; mm: [number, number, number]; reason: string };
  coverage: {
    /** vertebral levels whose centre lies inside the analysed slices, head to feet */
    levels: string[];
    top: string | null;
    bottom: string | null;
    /** T12 and L4 were both found and the range is exactly T12–L4 */
    expected: boolean;
    label: string;
    reason: string;
  };
  /** Measurements not transmitted because a check failed, with the reason. */
  disabled: { field: string; reason: string }[];
}

const AIR_HU = -500;

/** HU check: real CT has air (around -1000 HU) outside or inside the body; 8-bit images and raw detector values do not. */
export function checkHU(vol: Volume): QualityCheck['hu'] {
  const d = vol.data;
  const step = Math.max(1, Math.floor(d.length / 2_000_000));
  let min = Infinity, max = -Infinity, air = 0, n = 0;
  for (let p = 0; p < d.length; p += step) {
    const v = d[p];
    if (v < min) min = v;
    if (v > max) max = v;
    if (v < AIR_HU) air++;
    n++;
  }
  const airFraction = n ? air / n : 0;
  if (min >= 0 && max <= 255)
    return { ok: false, min, airFraction, reason: `values lie between ${min} and ${max}, as in an 8-bit image (for example JPEG), not Hounsfield units` };
  if (min >= 0)
    return { ok: false, min, airFraction, reason: `no negative values (minimum ${min}); the rescale to Hounsfield units seems to be missing` };
  if (airFraction < 0.005)
    return { ok: false, min, airFraction, reason: `almost no voxels below ${AIR_HU} HU (${(airFraction * 100).toFixed(2)}%); the scan may not be HU-calibrated or is cropped to the body` };
  return { ok: true, min, airFraction, reason: `HU-calibrated (minimum ${min} HU, ${(airFraction * 100).toFixed(1)}% air)` };
}

export function checkSpacing(vol: Volume): QualityCheck['spacing'] {
  const mm: [number, number, number] = [vol.sx, vol.sy, vol.sz];
  const fin = mm.every((v) => Number.isFinite(v) && v > 0);
  if (!fin || vol.sx < 0.2 || vol.sx > 2.5 || vol.sy < 0.2 || vol.sy > 2.5 || vol.sz < 0.3 || vol.sz > 10)
    return { status: 0, mm, reason: `${mm.map((v) => +v.toFixed(2)).join(' × ')} mm is outside the range of clinical CT (0.2–2.5 mm in plane, 0.3–10 mm between slices)` };
  if (mm.every((v) => Math.abs(v - 1) < 1e-6))
    return { status: 2, mm, reason: '1 × 1 × 1 mm is the usual default when an image carries no spacing; areas and volumes are approximate' };
  return { status: 1, mm, reason: `${mm.map((v) => +v.toFixed(2)).join(' × ')} mm from the image header` };
}

/** Levels whose vertebra centre lies inside the analysed slices. */
export function checkCoverage(labels: LabelMap, st: VolumeStats, range: EdgeRange): QualityCheck['coverage'] {
  const found: { name: string; centre: number }[] = [];
  for (const [L, d] of Object.entries(labels)) {
    const m = /^(T\d{1,2}|L[1-5]|S1) vertebra$/.exec(d.name);
    if (!m || !levelCode(m[1])) continue;
    let lo = -1, hi = -1;
    for (let k = 0; k < st.nz; k++) if (st.sliceN[+L * st.nz + k]) { if (lo < 0) lo = k; hi = k; }
    if (lo >= 0) found.push({ name: m[1], centre: (lo + hi) / 2 });
  }
  const inside = found
    .filter((v) => v.centre >= range.kMin && v.centre <= range.kMax)
    .map((v) => v.name)
    .sort((a, b) => levelCode(a) - levelCode(b));
  const top = inside[0] ?? null, bottom = inside[inside.length - 1] ?? null;
  const expected = range.source === 'vertebrae';
  const label = expected ? 'T12–L4' : top && bottom ? (top === bottom ? top : `${top}–${bottom}`) : 'vertebral levels not identified';
  const reason = expected
    ? 'T12 and L4 found; the range is T12–L4'
    : found.length
      ? `T12 and L4 not both in the scan; the analysed slices cover ${label}`
      : 'no vertebrae were identified, so the range is every slice with tissue labels';
  return { levels: inside, top, bottom, expected, label, reason };
}

export function assessQuality(vol: Volume, labels: LabelMap, st: VolumeStats, range: EdgeRange): QualityCheck {
  const hu = checkHU(vol), spacing = checkSpacing(vol), coverage = checkCoverage(labels, st, range);
  const disabled: QualityCheck['disabled'] = [];
  if (!hu.ok) {
    disabled.push({ field: 'muscle_density_hu', reason: 'not HU-calibrated' });
    disabled.push({ field: 'body_volume_mm3', reason: `body outline uses the ${AIR_HU} HU threshold` });
  }
  if (spacing.status === 0) {
    for (const f of ['muscle_volume_mm3', 'sfat_volume_mm3', 'vfat_volume_mm3', 'mfat_volume_mm3', 'total_fat_volume_mm3', 'body_volume_mm3', 'body_height_mm'])
      if (!disabled.some((d) => d.field === f)) disabled.push({ field: f, reason: 'voxel spacing implausible' });
  }
  return { hu, spacing, coverage, disabled };
}
