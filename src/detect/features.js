// Features that tell an earthquake's P-wave apart from everyday motion.
//
// Computed on the first ~1.5 s after the onset. Inspired by MyShake
// (Kong et al. 2016: interquartile range, cumulative absolute velocity,
// zero-crossing rate) plus a few that separate impulsive bumps from
// sustained shaking.

import { rms, peakAbs, iqr, zeroCrossingRate, cumulativeAbsoluteVelocity, kurtosis } from '../core/stats.js';

export const FEATURE_NAMES = Object.freeze([
  'logPeak', // size of the motion
  'logSnr', // how far above this phone's usual noise
  'vh', // vertical vs horizontal energy (P-waves are steep)
  'zcr', // dominant frequency, via zero crossings
  'logKurt', // spikiness (taps and doors are spiky)
  'crest', // peak-to-rms ratio
  'logIqr', // interquartile range of |a|
  'logCav', // cumulative absolute velocity
  'rise', // is the motion growing or dying away?
  'sustain', // fraction of the window that stays near the peak
]);

const EPS = 1e-6;

/**
 * window: { v, h, m } — vertical component, horizontal magnitude and total
 * magnitude of dynamic acceleration (m/s²) starting at the onset.
 * dt: sample interval (s). noiseRms: background level before the onset.
 */
export function extractFeatures({ v, h, m }, dt, noiseRms) {
  const peak = peakAbs(m);
  const half = Math.floor(m.length / 2);
  const first = m.subarray(0, Math.max(1, half));
  const second = m.subarray(half);
  let above = 0;
  for (let i = 0; i < m.length; i++) if (m[i] > 0.3 * peak) above++;
  const rmsM = rms(m);
  return [
    Math.log10(peak + EPS),
    Math.log10((peak + EPS) / Math.max(noiseRms, 1e-4)),
    Math.log10((rms(v) + EPS) / (rms(h) + EPS)),
    zeroCrossingRate(v, dt),
    Math.log10(Math.max(kurtosis(v) + 3, 0.1)),
    Math.log10((peak + EPS) / (rmsM + EPS)),
    Math.log10(iqr(m) + EPS),
    Math.log10(cumulativeAbsoluteVelocity(m, dt) + EPS),
    Math.log10((rms(second) + EPS) / (rms(first) + EPS)),
    m.length ? above / m.length : 0,
  ];
}

/** Features as a name → value object (for logs and debugging). */
export function namedFeatures(values) {
  const out = {};
  FEATURE_NAMES.forEach((n, i) => {
    out[n] = values[i];
  });
  return out;
}
