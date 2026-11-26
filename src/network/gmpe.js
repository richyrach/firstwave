// The brain's model of ground shaking.
//
// Simple regressions fitted to observations (tools/fit-models.js), used to:
//   - turn the peaks phones report into a magnitude estimate;
//   - predict how strongly every place will shake, to decide who to alert.

import FITTED from '../../models/gmpe.js';
import { mmiFromMotion } from '../shared/intensity.js';

export class GroundMotionModel {
  constructor(json = FITTED) {
    this.json = json;
    this.rel = json.relations;
  }

  has(key) {
    return Boolean(this.rel[key]);
  }

  /** Natural log of the median of quantity `key` at magnitude mw, hypocentral distance R (km). */
  ln(key, mw, hypoKm) {
    const r = this.rel[key];
    if (!r) throw new RangeError(`No relation "${key}"`);
    const [c0, c1, c2, c3, c4, c5] = r.c;
    const lr = Math.log(Math.sqrt(hypoKm * hypoKm + r.h * r.h));
    let dm = mw - 6;
    // A quadratic in M eventually turns down, which no physical measurement
    // does: past its peak, hold it flat (saturation), never decreasing.
    if (c2 < 0) {
      const peak = -(c1 + c4 * lr) / (2 * c2);
      if (dm > peak) dm = peak;
    }
    return c0 + c1 * dm + c2 * dm * dm + (c3 + c4 * dm) * lr + c5 * hypoKm;
  }

  median(key, mw, hypoKm) {
    return Math.exp(this.ln(key, mw, hypoKm));
  }

  sigma(key) {
    return this.rel[key]?.sigma ?? 0.6;
  }

  /**
   * How likely a phone is to trigger, given the wave (P or S) it's feeling.
   * Returns { a50, spread }: amplitude of 50% detection (m/s²) and a
   * log-normal spread.
   */
  detection(phase) {
    return this.json.detection?.[phase] ?? { a50: 0.05, spread: 0.5 };
  }

  /** Predicted shaking intensity (MMI) at a hypocentral distance. */
  mmi(mw, hypoKm) {
    return mmiFromMotion(this.median('pgaS', mw, hypoKm), this.median('pgvS', mw, hypoKm));
  }

  /** Magnitude range over which the relation increases with M (so it can be inverted). */
  monotoneRange(key, hypoKm, lo = 2.5, hi = 9) {
    const r = this.rel[key];
    const [, c1, c2, , c4] = r.c;
    if (c2 < 0) {
      const lr = Math.log(Math.sqrt(hypoKm * hypoKm + r.h * r.h));
      const dmStar = -(c1 + c4 * lr) / (2 * c2);
      hi = Math.min(hi, 6 + dmStar);
    }
    return [lo, Math.max(lo + 0.1, hi)];
  }

  /** The magnitude whose median prediction matches an observed peak. */
  magnitudeFrom(key, value, hypoKm) {
    const target = Math.log(Math.max(value, 1e-6));
    let [lo, hi] = this.monotoneRange(key, hypoKm);
    if (this.ln(key, lo, hypoKm) >= target) return lo;
    if (this.ln(key, hi, hypoKm) <= target) return hi;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (this.ln(key, mid, hypoKm) < target) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  /** Largest epicentral distance (km) where the predicted MMI reaches `level`. */
  radiusForMmi(mw, depthKm, level, maxKm = 1500) {
    if (this.mmi(mw, depthKm) < level) return 0;
    if (this.mmi(mw, Math.hypot(maxKm, depthKm)) >= level) return maxKm;
    let lo = 0;
    let hi = maxKm;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (this.mmi(mw, Math.hypot(mid, depthKm)) >= level) lo = mid;
      else hi = mid;
    }
    return lo;
  }
}

export const DEFAULT_GROUND_MOTION = new GroundMotionModel();
