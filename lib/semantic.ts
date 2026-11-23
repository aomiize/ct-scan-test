/**
 * Semantic consistency checks on a report draft, next to the numeric check (unverifiedNumbers). Each rule compares
 * what the text says with what the payload allows: vertebral levels outside the analysed range, structures that were
 * never segmented, interpretations a failed quality check disabled, statements that contradict the supplied values,
 * and evaluative wording for volumes that have no reference range. Flags are shown to the physician before signing.
 */
import { deriveIndices, type EdgePayload } from './edge';
import { levelCode, levelName, LEVELS } from './quality';

export interface SemanticFlag {
  rule: 'level' | 'structure' | 'disabled' | 'contradiction' | 'evaluative';
  text: string;
  message: string;
}

const NOT_ANALYSED: [RegExp, string][] = [
  [/\b(liver|hepatic|steatosis)\b/i, 'the liver'],
  [/\b(kidneys?|renal)\b/i, 'the kidneys'],
  [/\b(spleen|splenic|pancrea\w*)\b/i, 'other abdominal organs'],
  [/\b(lungs?|pulmonary|heart|cardiac)\b(?!\s*metabolic)/i, 'the chest organs'],
  [/\b(bone (mineral )?density|osteopor\w*|osteopeni\w*|fractures?)\b/i, 'bone'],
  [/\b(aort\w*|calcifi\w*|atheroscl\w*)\b/i, 'the vessels'],
  [/\b(tumou?rs?|lesions?|masses|malignan\w*|metasta\w*)\b/i, 'tumours or lesions'],
];

const DENSITY_WORDS = /\b(myosteatosis|attenuation|fatty infiltration|muscle quality|muscle density|density|hounsfield|HU)\b/i;
const BODY_WORDS = /\b(body volume|share of (the )?body|of (the )?(total )?body volume|percent(age)? of (the )?body)\b/i;
const EVALUATIVE = /\b(significant(ly)?|substantial|considerable|excessive|abnormal(ly)?|elevated|relatively (low|high|small|large)|(low|high|normal|reduced|increased|decreased|large|small) (amount|muscle|fat|visceral|subcutaneous|volume|mass)\w*)\b/i;
const MORE = /\b(higher|greater|larger|more|exceeds?|exceeding|predominan\w*|dominat\w*)\b/i;

const sentences = (t: string) => t.split(/(?<=[.!?;])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

/** Levels mentioned in a sentence, including both ends of ranges such as "T12-L4" or "L1 to L3". */
function levelsIn(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/\b([TL])\s?(\d{1,2})\b/g)) {
    const name = `${m[1]}${+m[2]}`;
    if (levelCode(name)) out.push(name);
  }
  return out;
}

export function semanticFlags(text: string, p: EdgePayload): SemanticFlag[] {
  const flags: SemanticFlag[] = [];
  const add = (rule: SemanticFlag['rule'], s: string, message: string) => {
    if (!flags.some((f) => f.rule === rule && f.text === s && f.message === message)) flags.push({ rule, text: s, message });
  };
  const top = p.range_top_level, bottom = p.range_bottom_level;
  const allowed = new Set<string>(top && bottom ? LEVELS.slice(top - 1, bottom) : []);
  const d = deriveIndices(p);
  const ratio = d.vfat_sfat_ratio;

  for (const s of sentences(text)) {
    // 1. vertebral levels outside the analysed range (L3 is allowed when the density cut-offs, which come from L3, apply)
    for (const lv of levelsIn(s)) {
      if (allowed.has(lv)) continue;
      if (lv === 'L3' && p.muscle_density_hu != null && /cut-?off|slice|martin/i.test(s)) continue;
      add('level', s, allowed.size
        ? `mentions ${lv}, outside the analysed range ${levelName(top)}–${levelName(bottom)}`
        : `mentions ${lv}, but no vertebral level was identified in the analysed range`);
    }
    // 2. structures that were never segmented
    for (const [re, what] of NOT_ANALYSED) if (re.test(s)) add('structure', s, `refers to ${what}, which was not analysed`);
    // 3. interpretations disabled by a failed check
    if (p.muscle_density_hu == null && DENSITY_WORDS.test(s) && !/not available|cannot|could not|unavailable|not (be )?assessed|not calibrated/i.test(s))
      add('disabled', s, 'interprets muscle density or myosteatosis, which was disabled (no HU-calibrated density)');
    if (p.body_volume_mm3 == null && BODY_WORDS.test(s) && !/not available|cannot|unavailable/i.test(s))
      add('disabled', s, 'uses body volume, which was disabled');
    // 4. contradictions with the supplied values
    const v = s.search(/visceral/i), sc = s.search(/subcutaneous/i), more = s.search(MORE);
    if (ratio != null && v >= 0 && sc >= 0 && more >= 0 && !/\bratio\b/i.test(s)) {
      const claimsVatMore = v < more && more < sc, claimsSatMore = sc < more && more < v;
      if (claimsVatMore && ratio < 1) add('contradiction', s, `says visceral fat exceeds subcutaneous fat, but the VAT/SAT ratio is ${ratio}`);
      if (claimsSatMore && ratio > 1) add('contradiction', s, `says subcutaneous fat exceeds visceral fat, but the VAT/SAT ratio is ${ratio}`);
    }
    if (ratio != null && ratio < 1 && /\b(central(ly)?|predominantly visceral|visceral(ly)? (dominant|predominant))\b/i.test(s) && !/\bnot\b|\bless\b/i.test(s))
      add('contradiction', s, `describes a central (visceral) fat distribution, but subcutaneous fat exceeds visceral fat (VAT/SAT ratio ${ratio})`);
    if (d.myosteatosis === 'likely' && /muscle/i.test(s) && /\b(healthy|normal)\b/i.test(s) && !/\bnot\b/i.test(s))
      add('contradiction', s, 'calls the muscle healthy or normal, but myosteatosis is indicated as likely');
    // 5. evaluative wording without a reference range
    const ev = s.match(EVALUATIVE);
    if (ev && /(fat|muscle|adipose|volume|visceral|subcutaneous)/i.test(s)) add('evaluative', s, `uses “${ev[0]}”, but no reference range exists for these volumes`);
  }
  return flags;
}
