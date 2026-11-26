// Seismic travel times through a layered Earth.
//
// The model is the classic two-layer crust: a crust of constant velocity over
// a faster mantle. Two P (and two S) paths reach a surface receiver:
//
//   Pg  — the direct wave through the crust.
//   Pn  — the head wave that refracts along the Moho at mantle speed. It
//         starts arriving first beyond the "crossover distance" (~150 km).
//
// The first arrival is the earliest of the two. This is the textbook model
// regional seismic networks use for fast locations.

export const MODELS = {
  'continental-2layer': {
    id: 'continental-2layer',
    name: 'Two-layer continental crust (40 km)',
    crustKm: 40,
    vpCrust: 6.1,
    vsCrust: 3.55,
    vpMantle: 8.0,
    vsMantle: 4.5,
  },
  'thin-2layer': {
    id: 'thin-2layer',
    name: 'Two-layer crust, thinner (35 km)',
    crustKm: 35,
    vpCrust: 6.0,
    vsCrust: 3.5,
    vpMantle: 8.1,
    vsMantle: 4.6,
  },
};

export const DEFAULT_MODEL = MODELS['continental-2layer'];

function velocities(phase, model) {
  if (phase === 'P') return [model.vpCrust, model.vpMantle];
  if (phase === 'S') return [model.vsCrust, model.vsMantle];
  throw new RangeError(`Unknown phase ${phase}`);
}

/** Direct wave time through a uniform crust. */
export function directTime(v, epiKm, depthKm) {
  return Math.sqrt(epiKm * epiKm + depthKm * depthKm) / v;
}

/**
 * Head-wave time for a source at depth h above a refractor at depth H,
 * receiver at the surface: t = Δ/V2 + (2H − h)·sqrt(1/V1² − 1/V2²).
 * Returns Infinity inside the critical distance, where no head wave exists.
 */
export function headWaveTime(v1, v2, crustKm, epiKm, depthKm) {
  if (v2 <= v1) return Infinity;
  const ic = Math.asin(v1 / v2);
  const legs = 2 * crustKm - depthKm;
  const critical = legs * Math.tan(ic);
  if (epiKm < critical) return Infinity;
  return epiKm / v2 + legs * Math.sqrt(1 / (v1 * v1) - 1 / (v2 * v2));
}

/** Clamp a source depth into the crust, where this model is valid. */
function crustalDepth(depthKm, model) {
  return Math.min(Math.max(depthKm, 0), model.crustKm - 0.5);
}

/**
 * First arrival of a phase ('P' or 'S').
 * Returns { time, kind } where kind is 'Pg', 'Pn', 'Sg' or 'Sn'.
 */
export function firstArrival(phase, epiKm, depthKm, model = DEFAULT_MODEL) {
  const [v1, v2] = velocities(phase, model);
  const h = crustalDepth(depthKm, model);
  const tg = directTime(v1, epiKm, h);
  const tn = headWaveTime(v1, v2, model.crustKm, epiKm, h);
  return tn < tg ? { time: tn, kind: `${phase}n` } : { time: tg, kind: `${phase}g` };
}

export function travelTime(phase, epiKm, depthKm, model = DEFAULT_MODEL) {
  return firstArrival(phase, epiKm, depthKm, model).time;
}

/** S minus P time: roughly 1 second per 8 km of distance near the source. */
export function sMinusP(epiKm, depthKm, model = DEFAULT_MODEL) {
  return travelTime('S', epiKm, depthKm, model) - travelTime('P', epiKm, depthKm, model);
}

/** Distance at which the head wave overtakes the direct wave. */
export function crossoverDistance(phase, depthKm, model = DEFAULT_MODEL) {
  let lo = 0;
  let hi = 2000;
  const h = crustalDepth(depthKm, model);
  const [v1, v2] = velocities(phase, model);
  if (headWaveTime(v1, v2, model.crustKm, hi, h) >= directTime(v1, hi, h)) return Infinity;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (headWaveTime(v1, v2, model.crustKm, mid, h) < directTime(v1, mid, h)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * Apparent incidence angle (degrees from vertical) of the first arrival at
 * the surface. Steep near the source, shallower for distant head waves.
 */
export function incidenceAngle(phase, epiKm, depthKm, model = DEFAULT_MODEL) {
  const [v1, v2] = velocities(phase, model);
  const { kind } = firstArrival(phase, epiKm, depthKm, model);
  if (kind.endsWith('n')) return (Math.asin(v1 / v2) * 180) / Math.PI;
  const h = crustalDepth(depthKm, model);
  return (Math.atan2(epiKm, h) * 180) / Math.PI;
}

/**
 * Precomputed first-arrival table with bilinear interpolation. Grid searches
 * evaluate millions of travel times; this keeps each one to a few flops.
 */
export class TravelTimeTable {
  constructor(phase, model = DEFAULT_MODEL, { maxEpiKm = 1000, maxDepthKm = 38, dEpi = 1, dDepth = 2 } = {}) {
    this.phase = phase;
    this.model = model;
    this.dEpi = dEpi;
    this.dDepth = dDepth;
    this.nEpi = Math.ceil(maxEpiKm / dEpi) + 1;
    this.nDepth = Math.ceil(maxDepthKm / dDepth) + 1;
    this.maxEpiKm = (this.nEpi - 1) * dEpi;
    this.maxDepthKm = (this.nDepth - 1) * dDepth;
    this.t = new Float64Array(this.nEpi * this.nDepth);
    for (let j = 0; j < this.nDepth; j++) {
      for (let i = 0; i < this.nEpi; i++) {
        this.t[j * this.nEpi + i] = travelTime(phase, i * dEpi, j * dDepth, model);
      }
    }
    // Slowness beyond the table edge (for extrapolation).
    this.farSlowness = 1 / velocities(phase, model)[1];
  }

  time(epiKm, depthKm) {
    if (epiKm < 0) epiKm = -epiKm;
    const d = Math.min(Math.max(depthKm, 0), this.maxDepthKm);
    const fj = d / this.dDepth;
    const j0 = Math.min(Math.floor(fj), this.nDepth - 2);
    const wj = fj - j0;
    if (epiKm >= this.maxEpiKm) {
      const edge = this.t[j0 * this.nEpi + this.nEpi - 1] * (1 - wj) + this.t[(j0 + 1) * this.nEpi + this.nEpi - 1] * wj;
      return edge + (epiKm - this.maxEpiKm) * this.farSlowness;
    }
    const fi = epiKm / this.dEpi;
    const i0 = Math.min(Math.floor(fi), this.nEpi - 2);
    const wi = fi - i0;
    const a = this.t[j0 * this.nEpi + i0];
    const b = this.t[j0 * this.nEpi + i0 + 1];
    const c = this.t[(j0 + 1) * this.nEpi + i0];
    const e = this.t[(j0 + 1) * this.nEpi + i0 + 1];
    return (a * (1 - wi) + b * wi) * (1 - wj) + (c * (1 - wi) + e * wi) * wj;
  }

  /** Epicentral distance (km) reached by the wavefront at time t after origin. */
  distanceAt(t, depthKm) {
    if (t <= this.time(0, depthKm)) return 0;
    let lo = 0;
    let hi = this.maxEpiKm * 4;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (this.time(mid, depthKm) < t) lo = mid;
      else hi = mid;
    }
    return lo;
  }
}

const tableCache = new Map();

/** Shared tables per (phase, model). */
export function getTable(phase, model = DEFAULT_MODEL) {
  const key = `${phase}:${model.id}`;
  let t = tableCache.get(key);
  if (!t) {
    t = new TravelTimeTable(phase, model);
    tableCache.set(key, t);
  }
  return t;
}
