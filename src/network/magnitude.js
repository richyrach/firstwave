// Magnitude from many phones, done carefully.
//
// The naive approach — invert each phone's peak into a magnitude and take
// the median — fails for big earthquakes. Near a large fault, shaking in the
// first seconds barely grows with magnitude ("saturation"), so a 10%
// amplitude error can become a full magnitude unit of error.
//
// Instead we compute a posterior over magnitude from the *level* of the
// shaking, robustly:
//
//   ln Y_i = μ(M, R_i) + η + ε_i
//
//   μ    the fitted relation for phone i's measurement
//   η    an event term shared by every phone (this earthquake shakes a bit
//        more or less than average everywhere) — σ_η ≈ 0.3
//   ε_i  that phone's own scatter (site, table, sensor)
//
// For each candidate M, the residuals r_i = ln Y_i − μ(M, R_i) are summarised
// by their weighted median (one bad table or clock can't move it). The
// likelihood treats that median as one measurement whose uncertainty can
// never drop below σ_η, however many phones report: a thousand phones that
// all read 30% high are still one earthquake that happened to shake 30%
// harder. (An earlier version let η absorb the common level and judged M by
// how amplitudes fall off with distance; that made the fitted relations'
// small shape errors decide the magnitude. See JOURNAL.md.)
//
// Silent armed phones add censored evidence through the measured detection
// curve, capped in total so they inform but can't overwhelm. The prior is a
// softened Gutenberg–Richter law (bigger earthquakes are rarer), in the
// spirit of the Virtual Seismologist method (Cua & Heaton). Alerts use the
// posterior's upper end.

export const MAGNITUDE_DEFAULTS = Object.freeze({
  sigmaEvent: 0.3,
  // Half the Gutenberg–Richter slope (b = 1 for the population of all
  // earthquakes). The full prior is statistically right on average, but for
  // big earthquakes, whose early shaking barely grows with magnitude, it
  // dominates the weak evidence and pulls estimates down — the one mistake
  // early warning can least afford.
  bValue: 0.5,
  mMin: 3,
  mMax: 8.8,
  step: 0.02,
  capSigmas: 3,
  maxObservations: 300,
  // Silent phones: probability an armed phone stays quiet for reasons that
  // have nothing to do with the shaking (picked up, app paused, lost packet),
  // and how much each one counts.
  silentFloor: 0.15,
  silentWeight: 0.5,
  silentTotal: 12,
  maxSilent: 200,
});

/** Standard normal CDF (Abramowitz & Stegun 26.2.17). */
export function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp(-0.5 * z * z);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}

/** Median by quickselect (O(n)); scratch is reused to avoid allocation. */
function middle(arr, scratch) {
  const a = scratch;
  const n = arr.length;
  for (let i = 0; i < n; i++) a[i] = arr[i];
  const k = n >> 1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const pivot = a[(lo + hi) >> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        const t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return a[k];
}

/**
 * observations: [{ key, value, hypoKm, w }] — w in (0, 1] lowers the
 * influence of less trusted phones.
 * silent: [{ key, hypoKm, n }] — armed phones the wave has already passed
 * that did NOT trigger. Using the measured detection curve, each one says
 * "the shaking here was probably small". These are what stop a few loud
 * phones (or fake ones) from inflating the magnitude.
 * gm: GroundMotionModel. Returns { mw, map, low, high, sigma, n } or null.
 */
export function bayesianMagnitude(observations, gm, options = {}) {
  const o = { ...MAGNITUDE_DEFAULTS, ...options };
  let obs = observations.filter((x) => x.value > 0 && gm.has(x.key));
  if (!obs.length) return null;
  const silent = (o.silent || []).filter((x) => gm.has(x.key)).slice(0, o.maxSilent);
  // P(phone triggers | M, R) = Φ((μ − ln A50) / √(σ² + σ_η² + spread²)):
  // the detection curve convolved with ground-motion scatter.
  const silentInfo = silent.map((x) => {
    const det = gm.detection(x.key[0]);
    return { lnA50: Math.log(det.a50), sd: Math.sqrt(gm.sigma(x.key) ** 2 + o.sigmaEvent ** 2 + det.spread ** 2) };
  });
  if (obs.length > o.maxObservations) {
    const stride = obs.length / o.maxObservations;
    obs = Array.from({ length: o.maxObservations }, (_, i) => obs[Math.floor(i * stride)]);
  }
  const lnY = obs.map((x) => Math.log(x.value));
  const w = obs.map((x) => Math.min(1, Math.max(0.1, x.w ?? 1)));
  const sig = obs.map((x) => gm.sigma(x.key));
  let sw = 0;
  let sw2 = 0;
  for (const v of w) {
    sw += v;
    sw2 += v * v;
  }
  const nEff = (sw * sw) / sw2;
  const typical = middle(sig, new Float64Array(sig.length));
  // Uncertainty of the robust level: scatter shrinks with more phones (1.57
  // is the efficiency loss of a median), the event term never does.
  const levelVar = o.sigmaEvent * o.sigmaEvent + (1.57 * typical * typical) / nEff;
  const silentScale = silent.length ? Math.min(o.silentWeight, o.silentTotal / silent.reduce((a, x) => a + x.n, 0)) : 0;
  const r = new Float64Array(obs.length);
  const order = obs.map((_, i) => i);
  const logPostAt = (m) => {
    for (let i = 0; i < obs.length; i++) r[i] = lnY[i] - gm.ln(obs[i].key, m, obs[i].hypoKm);
    order.sort((a, b) => r[a] - r[b]);
    let acc = 0;
    let level = r[order[order.length - 1]];
    for (const i of order) {
      acc += w[i];
      if (acc >= sw / 2) {
        level = r[i];
        break;
      }
    }
    let silentLog = 0;
    for (let j = 0; j < silent.length; j++) {
      const z = (silentInfo[j].lnA50 - gm.ln(silent[j].key, m, silent[j].hypoKm)) / silentInfo[j].sd;
      const pQuiet = o.silentFloor + (1 - o.silentFloor) * normCdf(z);
      silentLog += silent[j].n * silentScale * Math.log(pQuiet);
    }
    return (-0.5 * level * level) / levelVar + silentLog - o.bValue * Math.LN10 * m;
  };

  // Coarse pass over the whole range, then a fine pass where the posterior
  // actually lives.
  const coarse = [];
  for (let m = o.mMin; m <= o.mMax + 1e-9; m += 0.1) coarse.push([m, logPostAt(m)]);
  const peak = Math.max(...coarse.map((c) => c[1]));
  const alive = coarse.filter((c) => c[1] > peak - 12).map((c) => c[0]);
  const from = Math.max(o.mMin, Math.min(...alive) - 0.1);
  const to = Math.min(o.mMax, Math.max(...alive) + 0.1);
  const grid = [];
  const logPost = [];
  for (let m = from; m <= to + 1e-9; m += o.step) {
    grid.push(m);
    logPost.push(logPostAt(m));
  }
  let max = -Infinity;
  let iMax = 0;
  logPost.forEach((v, i) => {
    if (v > max) {
      max = v;
      iMax = i;
    }
  });
  const p = logPost.map((v) => Math.exp(v - max));
  const total = p.reduce((a, b) => a + b, 0);
  let acc = 0;
  let low = grid[0];
  let med = grid[0];
  let high = grid[grid.length - 1];
  let gotLow = false;
  let gotMed = false;
  let gotHigh = false;
  for (let i = 0; i < p.length; i++) {
    acc += p[i] / total;
    if (!gotLow && acc >= 0.16) {
      low = grid[i];
      gotLow = true;
    }
    if (!gotMed && acc >= 0.5) {
      med = grid[i];
      gotMed = true;
    }
    if (!gotHigh && acc >= 0.84) {
      high = grid[i];
      gotHigh = true;
    }
  }
  return { mw: med, map: grid[iMax], low, high, sigma: Math.max(0.05, (high - low) / 2), n: obs.length };
}
