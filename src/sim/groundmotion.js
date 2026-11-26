// Synthetic ground motion by the stochastic method (Boore 2003).
//
// The idea: real strong ground motion looks like random noise whose
// spectrum and duration follow physical laws. So we take Gaussian noise,
// shape it in time with a realistic envelope, and shape its Fourier spectrum
// to match a seismological model of the earthquake:
//
//   A(f) = C · M0 · S(f) · G(R) · exp(−π f R / (Q(f) v)) · exp(−π κ f) · Amp(f)
//
//   S(f)    Brune ω² source (acceleration form)
//   G(R)    geometric spreading of the wavefront
//   Q(f)    anelastic attenuation in the crust
//   κ       high-frequency loss right under the site
//   Amp(f)  amplification by near-surface rock or soil
//
// This is the same family of models used to build seismic hazard maps, so
// the simulated phones feel shaking with realistic amplitude, frequency
// content and duration — not invented sine waves.

import { fft, nextPow2 } from '../core/fft.js';
import { cornerFrequency, seismicMomentDyneCm } from './source.js';
import { firstArrival, incidenceAngle, DEFAULT_MODEL } from '../earth/traveltime.js';

export const PARAMS = Object.freeze({
  rho: 2.8, // density at the source, g/cm³
  beta: 3.55, // shear-wave speed at the source, km/s
  alpha: 6.1, // P-wave speed at the source, km/s
  stressDropBar: 100,
  q0: 180, // Q_S(f) = q0 · f^qEta (generic active crust)
  qEta: 0.45,
  qPFactor: 1.0, // Q_P = qPFactor · Q_S
  radiationS: 0.55, // average S radiation pattern
  radiationP: 0.52, // average P radiation pattern
  freeSurface: 2.0,
  partition: Math.SQRT1_2, // energy split onto one horizontal component
  fcPRatio: 1.5, // P-wave corner frequency relative to S
  // Empirical scaling of P relative to the plain point-source model, so that
  // vertical P peaks are ~1/3 of horizontal S peaks near the source, as
  // observed in strong-motion records used for early warning.
  pAmpScale: 0.45,
  pathDurationPerKm: 0.05, // s/km added to source duration
  windowEps: 0.2, // Boore (2003) Saragoni–Hart window parameters
  windowEta: 0.05,
  windowFT: 2.0,
});

/** Site classes: kappa and an amplification curve. */
export const SITES = Object.freeze({
  // Generic rock, Vs30 ≈ 620 m/s (after Boore & Joyner 1997).
  rock: {
    kappa: 0.035,
    amp: [
      [0.01, 1.0], [0.09, 1.1], [0.16, 1.18], [0.51, 1.42], [0.84, 1.58], [1.25, 1.74],
      [2.26, 2.06], [3.17, 2.25], [6.05, 2.58], [16.6, 3.13], [61.2, 4.0],
    ],
  },
  // Generic stiff soil, Vs30 ≈ 300 m/s (approximate shape).
  soil: {
    kappa: 0.05,
    amp: [
      [0.01, 1.0], [0.1, 1.4], [0.2, 1.7], [0.5, 2.4], [1.0, 2.9], [2.0, 3.2],
      [5.0, 3.3], [10, 3.3], [30, 3.2], [61.2, 3.1],
    ],
  },
  // Very hard rock: no amplification (for tests and reference).
  hardrock: { kappa: 0.006, amp: [[0.01, 1], [100, 1]] },
});

/** Log-log interpolation in an amplification table. */
export function siteAmplification(f, site = 'rock') {
  const table = (SITES[site] || SITES.rock).amp;
  if (f <= table[0][0]) return table[0][1];
  const last = table[table.length - 1];
  if (f >= last[0]) return last[1];
  for (let i = 1; i < table.length; i++) {
    if (f <= table[i][0]) {
      const [f0, a0] = table[i - 1];
      const [f1, a1] = table[i];
      const w = Math.log(f / f0) / Math.log(f1 / f0);
      return Math.exp(Math.log(a0) + w * (Math.log(a1) - Math.log(a0)));
    }
  }
  return last[1];
}

/**
 * Near-source saturation depth (km) for an equivalent point source,
 * Yenier & Atkinson (2015): h = 10^(−0.405 + 0.235·M). Stops a point source
 * from predicting impossible shaking right above a big fault.
 */
export function saturationDepthKm(mw) {
  return 10 ** (-0.405 + 0.235 * mw);
}

export function effectiveDistance(hypoKm, mw) {
  const h = saturationDepthKm(mw);
  return Math.sqrt(hypoKm * hypoKm + h * h);
}

/**
 * Geometric spreading. S energy is trapped in the crust at regional
 * distances (Lg), so it decays as 1/R, then flat, then 1/√R (trilinear).
 * P is a body wave and keeps decaying as 1/R.
 */
export function geometricSpreading(R, wave = 'S') {
  const r = Math.max(R, 1);
  if (wave === 'P' || r <= 70) return 1 / r;
  if (r <= 130) return 1 / 70;
  return (1 / 70) * Math.sqrt(130 / r);
}

function waveConstants(wave, p) {
  if (wave === 'S') return { v: p.beta, rad: p.radiationS, part: p.partition, qf: 1, fcRatio: 1 };
  if (wave === 'P') return { v: p.alpha, rad: p.radiationP * p.pAmpScale, part: 1, qf: p.qPFactor, fcRatio: p.fcPRatio };
  throw new RangeError(`Unknown wave type ${wave}`);
}

/**
 * Fourier amplitude of ground acceleration (cm/s) at frequency f (Hz)
 * for magnitude mw at hypocentral distance R (km).
 */
export function fourierAmplitude(f, mw, R, { wave = 'S', site = 'rock', params = PARAMS } = {}) {
  if (f <= 0) return 0;
  const p = params;
  const w = waveConstants(wave, p);
  const C = ((w.rad * w.part * p.freeSurface) / (4 * Math.PI * p.rho * w.v ** 3)) * 1e-20;
  const m0 = seismicMomentDyneCm(mw);
  const fc = cornerFrequency(mw, p.stressDropBar, p.beta) * w.fcRatio;
  const omega = 2 * Math.PI * f;
  const source = (m0 * omega * omega) / (1 + (f / fc) ** 2);
  const reff = effectiveDistance(R, mw);
  const q = p.q0 * f ** p.qEta * w.qf;
  const anelastic = Math.exp((-Math.PI * f * R) / (q * w.v));
  const siteInfo = SITES[site] || SITES.rock;
  const diminution = Math.exp(-Math.PI * siteInfo.kappa * f);
  return C * source * geometricSpreading(reff, wave) * anelastic * diminution * siteAmplification(f, site);
}

/** Duration of strong motion (s): source duration 1/fc plus a path term. */
export function motionDuration(mw, R, wave = 'S', params = PARAMS) {
  const w = waveConstants(wave, params);
  const fc = cornerFrequency(mw, params.stressDropBar, params.beta) * w.fcRatio;
  return 1 / fc + params.pathDurationPerKm * R;
}

/** Boore (2003) shaping window, normalised to peak 1 at t = ε·tη. */
export function shapingWindow(t, durationS, params = PARAMS) {
  const eps = params.windowEps;
  const eta = params.windowEta;
  const tEta = params.windowFT * durationS;
  if (t <= 0) return 0;
  const b = (-eps * Math.log(eta)) / (1 + eps * (Math.log(eps) - 1));
  const c = b / eps;
  const a = (Math.E / eps) ** b;
  const x = t / tEta;
  return a * x ** b * Math.exp(-c * x);
}

/**
 * One component of synthetic acceleration (m/s²), starting at the wave's
 * arrival (sample 0). `scale` multiplies the amplitude (site or event terms).
 */
export function synthesizeComponent({ mw, R, wave = 'S', site = 'rock', dt = 0.01, rng, params = PARAMS, scale = 1 }) {
  if (!rng) throw new Error('synthesizeComponent needs an rng');
  const T = motionDuration(mw, R, wave, params);
  const tEta = params.windowFT * T;
  const len = Math.ceil((tEta * 1.3) / dt) + 1;
  const pre = Math.ceil(2 / dt);
  const tail = Math.ceil(2 / dt);
  const n = nextPow2(2 * (pre + len + tail));
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < len; i++) re[pre + i] = shapingWindow(i * dt, T, params) * rng.normal();

  fft(re, im);
  let ms = 0;
  for (let k = 0; k < n; k++) ms += re[k] * re[k] + im[k] * im[k];
  ms /= n;
  const norm = ms > 0 ? 1 / Math.sqrt(ms) : 0;
  const df = 1 / (n * dt);
  for (let k = 0; k < n; k++) {
    const f = (k <= n / 2 ? k : n - k) * df;
    const g = (norm * fourierAmplitude(f, mw, R, { wave, site, params }) * scale) / dt;
    re[k] *= g;
    im[k] *= g;
  }
  fft(re, im, true);

  const out = new Float64Array(len + tail);
  for (let i = 0; i < out.length; i++) out[i] = re[pre + i] * 0.01; // cm/s² → m/s²
  // The spectral shaping is zero-phase, so a little energy leaks before the
  // arrival. Real waves can't arrive early: cut it and ramp in over 0.1 s.
  const ramp = Math.max(1, Math.ceil(0.1 / dt));
  for (let i = 0; i < ramp && i < out.length; i++) out[i] *= i / ramp;
  return out;
}

/**
 * Random-vibration estimate of peak ground motion (m/s² for acceleration,
 * m/s for velocity), the median of what synthesizeComponent produces.
 * Cartwright & Longuet-Higgins peak factor.
 */
export function rvtPeak(mw, R, { wave = 'S', site = 'rock', params = PARAMS, quantity = 'acc' } = {}) {
  const T = motionDuration(mw, R, wave, params);
  let m0 = 0;
  let m2 = 0;
  const fMin = 0.005;
  const fMax = 60;
  const steps = 400;
  const lr = Math.log(fMax / fMin) / steps;
  for (let i = 0; i < steps; i++) {
    const f = fMin * Math.exp((i + 0.5) * lr);
    const df = f * lr;
    let a = fourierAmplitude(f, mw, R, { wave, site, params });
    if (quantity === 'vel') a /= 2 * Math.PI * f;
    const w2 = (2 * Math.PI * f) ** 2;
    m0 += 2 * a * a * df;
    m2 += 2 * w2 * a * a * df;
  }
  const rmsValue = Math.sqrt(m0 / T);
  const fz = Math.sqrt(m2 / m0) / (2 * Math.PI);
  const nz = Math.max(2 * fz * T, 1.34);
  const l = Math.sqrt(2 * Math.log(nz));
  const peakFactor = l + 0.5772 / l;
  return peakFactor * rmsValue * 0.01; // cm → m
}

/**
 * Three-component ground acceleration (world frame: east, north, up) at a
 * site, sampled every dt from `t0` to `t1` seconds after the origin time.
 *
 * P-waves move the ground along the ray (mostly up-down near the source);
 * S-waves shake it sideways and carry most of the damage.
 */
export function groundMotionAtSite({
  mw,
  epiKm,
  depthKm,
  backAzimuthDeg = 0,
  site = 'rock',
  rng,
  dt = 0.01,
  t0 = 0,
  t1 = 120,
  scale = 1,
  model = DEFAULT_MODEL,
  params = PARAMS,
}) {
  const n = Math.max(0, Math.round((t1 - t0) / dt));
  const e = new Float64Array(n);
  const nn = new Float64Array(n);
  const z = new Float64Array(n);
  const R = Math.sqrt(epiKm * epiKm + depthKm * depthKm);
  const p = firstArrival('P', epiKm, depthKm, model);
  const s = firstArrival('S', epiKm, depthKm, model);
  const inc = (incidenceAngle('P', epiKm, depthKm, model) * Math.PI) / 180;
  const radial = Math.sin(inc);
  const vertical = Math.cos(inc);
  // Radial direction points away from the epicentre.
  const az = ((backAzimuthDeg + 180) * Math.PI) / 180;
  const re = Math.sin(az);
  const rn = Math.cos(az);

  const add = (target, series, arrival, gain) => {
    const start = Math.round((arrival - t0) / dt);
    for (let i = 0; i < series.length; i++) {
      const k = start + i;
      if (k >= 0 && k < n) target[k] += series[i] * gain;
    }
  };

  const pSeries = synthesizeComponent({ mw, R, wave: 'P', site, dt, rng, params, scale });
  add(z, pSeries, p.time, vertical);
  add(e, pSeries, p.time, radial * re);
  add(nn, pSeries, p.time, radial * rn);

  add(e, synthesizeComponent({ mw, R, wave: 'S', site, dt, rng, params, scale }), s.time, 1);
  add(nn, synthesizeComponent({ mw, R, wave: 'S', site, dt, rng, params, scale }), s.time, 1);
  add(z, synthesizeComponent({ mw, R, wave: 'S', site, dt, rng, params, scale }), s.time, 0.4);

  return { e, n: nn, z, dt, t0, tP: p.time, tS: s.time, phaseP: p.kind, phaseS: s.kind, hypoKm: R };
}
