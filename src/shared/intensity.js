// Shaking intensity on the Modified Mercalli Intensity (MMI) scale.
//
// MMI describes what people feel and what happens to buildings, from
// I (not felt) to X+ (extreme). It is what an alert should talk about: not
// "magnitude 6.8 at 40 km" but "strong shaking expected where you are".
//
// Conversions from peak ground motion: Worden et al. (2012), BSSA 102(1).

/** MMI from peak ground acceleration in cm/s². */
export function mmiFromPga(pgaCmS2) {
  if (!(pgaCmS2 > 0)) return 1;
  const l = Math.log10(pgaCmS2);
  const v = l <= 1.57 ? 1.78 + 1.55 * l : -1.6 + 3.7 * l;
  return clampMmi(v);
}

/** MMI from peak ground velocity in cm/s. */
export function mmiFromPgv(pgvCmS) {
  if (!(pgvCmS > 0)) return 1;
  const l = Math.log10(pgvCmS);
  const v = l <= 0.53 ? 3.78 + 1.47 * l : 2.89 + 3.16 * l;
  return clampMmi(v);
}

/** Inverse of mmiFromPga: the PGA (cm/s²) that produces a given MMI. */
export function pgaForMmi(mmi) {
  const kink = 1.78 + 1.55 * 1.57;
  const l = mmi <= kink ? (mmi - 1.78) / 1.55 : (mmi + 1.6) / 3.7;
  return 10 ** l;
}

/**
 * Combined estimate. PGA describes weak shaking better and PGV describes
 * damaging shaking better, so blend from one to the other between V and VII
 * (the classic ShakeMap approach).
 */
export function mmiFromMotion(pgaMs2, pgvMs = null) {
  const a = mmiFromPga(pgaMs2 * 100);
  if (pgvMs === null || pgvMs === undefined) return a;
  const v = mmiFromPgv(pgvMs * 100);
  const hi = Math.max(a, v);
  if (hi < 5) return a;
  if (hi >= 7) return v;
  const w = (hi - 5) / 2;
  return a * (1 - w) + v * w;
}

function clampMmi(v) {
  return Math.min(10, Math.max(1, v));
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

export function romanMmi(mmi) {
  const k = Math.min(10, Math.max(1, Math.round(mmi)));
  return k === 10 ? 'X+' : ROMAN[k - 1];
}

/** Descriptions used by USGS ShakeMap. */
export const MMI_LEVELS = [
  { level: 1, en: 'Not felt', fa: 'احساس نمی‌شود', color: '#ffffff' },
  { level: 2, en: 'Weak', fa: 'ضعیف', color: '#bfccff' },
  { level: 3, en: 'Weak', fa: 'ضعیف', color: '#a0e6ff' },
  { level: 4, en: 'Light', fa: 'خفیف', color: '#80ffff' },
  { level: 5, en: 'Moderate', fa: 'متوسط', color: '#7aff93' },
  { level: 6, en: 'Strong', fa: 'شدید', color: '#ffff00' },
  { level: 7, en: 'Very strong', fa: 'خیلی شدید', color: '#ffc800' },
  { level: 8, en: 'Severe', fa: 'سهمگین', color: '#ff9100' },
  { level: 9, en: 'Violent', fa: 'ویرانگر', color: '#ff0000' },
  { level: 10, en: 'Extreme', fa: 'فاجعه‌بار', color: '#c80000' },
];

export function mmiInfo(mmi) {
  const k = Math.min(10, Math.max(1, Math.round(mmi)));
  return MMI_LEVELS[k - 1];
}

/**
 * Alert tiers, following the two levels used by phone-based systems:
 * "be aware" for light shaking, "take action" when it can hurt people.
 */
export const ALERT_TIERS = Object.freeze({
  aware: 3.5,
  action: 4.5,
});

export function alertTierFor(mmi) {
  if (mmi >= ALERT_TIERS.action) return 'action';
  if (mmi >= ALERT_TIERS.aware) return 'aware';
  return null;
}
