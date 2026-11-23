import type { LabelMap, Role, SchemeKey, ViewName } from './types';

export const ROLES: Record<Role, string> = {
  muscle: 'Skeletal muscle',
  sat: 'Subcutaneous fat',
  vat: 'Visceral fat',
  imat: 'Intermuscular fat',
  bone: 'Bone',
  other: 'Other',
};

export const ROLE_COLOR: Record<Role, [number, number, number]> = {
  muscle: [226, 92, 92],
  sat: [240, 198, 80],
  vat: [64, 190, 174],
  imat: [172, 128, 255],
  bone: [200, 206, 224],
  other: [236, 150, 64],
};

const EXTRA: [number, number, number][] = [
  [96, 160, 255], [255, 120, 180], [140, 220, 90], [255, 170, 90], [90, 220, 230], [220, 220, 90], [180, 140, 100],
];

export const SCHEMES: Record<SchemeKey, Record<number, [string, Role]>> = {
  generic: {
    1: ['Skeletal muscle', 'muscle'],
    2: ['Subcutaneous fat', 'sat'],
    3: ['Visceral fat', 'vat'],
    4: ['Intermuscular fat', 'imat'],
    5: ['Bone', 'bone'],
  },
  totalseg: {
    1: ['Subcutaneous fat', 'sat'],
    2: ['Torso fat', 'vat'],
    3: ['Skeletal muscle', 'muscle'],
  },
  threshold: {
    1: ['Muscle-range HU', 'muscle'],
    5: ['Bone-range HU', 'bone'],
    6: ['Fat-range HU', 'other'],
  },
};

export const SCHEME_NAMES: Record<Exclude<SchemeKey, 'threshold'>, string> = {
  generic: 'Generic: 1 muscle · 2 SAT · 3 VAT · 4 IMAT · 5 bone',
  totalseg: 'TotalSegmentator tissue_types: 1 SAT · 2 torso fat · 3 muscle',
};

export const PRESETS: [string, number, number][] = [
  ['Soft tissue', 400, 40],
  ['Abdomen', 350, 40],
  ['Liver', 150, 60],
  ['Fat', 300, -80],
  ['Bone', 1500, 300],
  ['Lung', 1500, -600],
];

export const VIEW_COLOR: Record<ViewName, string> = {
  axial: '#f0b44c',
  coronal: '#4cc3e0',
  sagittal: '#e273c8',
};

export function labelsFor(counts: Float64Array, key: SchemeKey): LabelMap {
  const sch = SCHEMES[key];
  const out: LabelMap = {};
  let e = 0;
  for (let L = 1; L < 256; L++) {
    if (!counts[L]) continue;
    const d = sch[L];
    const role: Role = d ? d[1] : 'other';
    out[L] = {
      name: d ? d[0] : `Label ${L}`,
      role,
      color: d ? ROLE_COLOR[role] : EXTRA[e++ % EXTRA.length],
      visible: role !== 'bone',
    };
  }
  return out;
}

/** Alberta-protocol HU ranges. Includes organs and the table, so it is only an estimate. */
export function thresholdMask(data: Int16Array) {
  const m = new Uint8Array(data.length);
  for (let p = 0; p < data.length; p++) {
    const v = data[p];
    if (v >= -29 && v <= 150) m[p] = 1;
    else if (v >= -190 && v <= -30) m[p] = 6;
    else if (v >= 200 && v < 2500) m[p] = 5;
  }
  return m;
}

/** Known label names (TotalSegmentator and others) → display name and role. */
const NAME_ROLES: [RegExp, string, Role][] = [
  // names are normalised first: lower case, spaces and hyphens → "_"
  [/^torso_fat$/, 'Torso fat (VAT proxy)', 'vat'],
  [/^(sat|s_?fat|subcutaneous(_adipose)?(_fat|_tissue)?)$/, 'Subcutaneous fat', 'sat'],
  [/^(vat|v_?fat|visceral(_adipose)?(_fat|_tissue)?)$/, 'Visceral fat', 'vat'],
  [/^(imat|m_?fat|muscle_?fat|muscular_fat|intra_?muscular(_adipose)?(_fat|_tissue)?|inter_?muscular(_adipose)?(_fat|_tissue)?)$/, 'Intermuscular fat', 'imat'],
  [/^(skeletal_)?muscles?$/, 'Skeletal muscle', 'muscle'],
  [/^vertebrae_t11$/, 'T11 vertebra', 'bone'],
  [/^vertebrae_t12$/, 'T12 vertebra', 'bone'],
  [/^vertebrae_l1$/, 'L1 vertebra', 'bone'],
  [/^vertebrae_l2$/, 'L2 vertebra', 'bone'],
  [/^vertebrae_l3$/, 'L3 vertebra', 'bone'],
  [/^vertebrae_l4$/, 'L4 vertebra', 'bone'],
  [/^vertebrae_l5$/, 'L5 vertebra', 'bone'],
  [/^vertebrae_/, '', 'bone'],
  [/^muscle_hu_range$/, 'Muscle-range HU (demo)', 'muscle'],
  [/^fat_hu_range$/, 'Fat-range HU (demo)', 'vat'],
];

/** Vertebrae added by the segmentation server as landmarks (L3 slice, T12–L4 range), not a bone segmentation. */
export const isLandmark = (name: string) => /^(T11|T12|L[1-5]) vertebra$/.test(name);

/** Labels from names sent by the segmentation server, so numbering never has to be guessed. */
export function labelsFromNames(counts: Float64Array, names: Record<string, string>): LabelMap {
  const out: LabelMap = {};
  let e = 0;
  for (let L = 1; L < 256; L++) {
    if (!counts[L]) continue;
    const raw = names[String(L)];
    const key = raw?.trim().toLowerCase().replace(/[\s-]+/g, '_');
    const hit = key ? NAME_ROLES.find(([re]) => re.test(key)) : undefined;
    const role: Role = hit ? hit[2] : 'other';
    const name = hit?.[1] || (raw ? raw.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : `Label ${L}`);
    out[L] = {
      name,
      role,
      color: hit ? ROLE_COLOR[role] : EXTRA[e++ % EXTRA.length],
      // vertebra landmarks stay visible so the level and the T12–L4 range can be checked
      visible: role !== 'bone' || isLandmark(name),
    };
  }
  return out;
}

/** Middle axial slice of a label in a reoriented mask (k = superior axis), or null if absent. */
export function middleSlice(mask: Uint8Array, plane: number, nz: number, label: number): number | null {
  let lo = -1, hi = -1;
  for (let k = 0; k < nz; k++) {
    const base = k * plane;
    for (let p = 0; p < plane; p++) {
      if (mask[base + p] === label) {
        if (lo < 0) lo = k;
        hi = k;
        break;
      }
    }
  }
  return lo < 0 ? null : Math.round((lo + hi) / 2);
}
