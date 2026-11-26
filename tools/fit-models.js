#!/usr/bin/env node
// Fit the relations the server brain uses to size earthquakes and predict
// shaking.
//
//   node tools/fit-models.js [--records 1600] [--seed 3]
//
// The brain must not peek at the simulator's internals (that would be the
// "inverse crime": a model that agrees with itself). Instead, like a real
// seismological agency, it fits simple regressions to observations:
//
//   pgaS, pgvS   median S-wave shaking (rock/soil mix) — for alert regions
//   P1.5 … P20   peak of the phone's processed signal 1.5–20 s after the
//                P arrival (what a phone that triggered on P reports)
//   S1.5 … S20   the same after the S arrival (phones that triggered on S)
//
// Form: ln Y = c0 + c1·dM + c2·dM² + (c3 + c4·dM)·ln√(R² + h²) + c5·R,
// dM = M − 6, R hypocentral distance (km), h chosen by grid search.
// Writes models/gmpe.js.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Rng } from '../src/core/rng.js';
import { destination } from '../src/core/geo.js';
import { leastSquares } from '../src/core/stats.js';
import { rvtPeak } from '../src/sim/groundmotion.js';
import { samplePhoneSpec } from '../src/sim/sensor.js';
import { simulatePhoneRecord } from '../src/sim/world.js';
import { runDetector } from '../src/detect/detector.js';
import { travelTime } from '../src/earth/traveltime.js';
import { DetectorModel } from '../src/detect/classifier.js';
import detectorJson from '../models/detector.js';

const here = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const nRecords = Number(args.records ?? 2400);
const seed = Number(args.seed ?? 3);

function design(mw, R, h) {
  const dm = mw - 6;
  const lr = Math.log(Math.sqrt(R * R + h * h));
  return [1, dm, dm * dm, lr, dm * lr, R];
}

function normPdf(z) {
  return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
}

function normCdf(z) {
  // Abramowitz & Stegun 26.2.17, |error| < 7.5e-8
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp(-0.5 * z * z);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}

/**
 * Least-squares fit of the relation, with Tobit-style EM for censored
 * samples: { mw, R, below } means "the true value is below `below`" (the
 * signal was lost in the noise). Ignoring those samples would bias the
 * relation upward at long distances, where only the unusually strong cases
 * rise above the noise.
 */
export function fitRelation(samples, hGrid = [2, 4, 6, 8, 11, 15]) {
  let best = null;
  for (const h of hGrid) {
    const rows = samples.map((s) => design(s.mw, s.R, h));
    const cens = samples.map((s) => s.below !== undefined);
    const yObs = samples.map((s) => Math.log(s.below !== undefined ? s.below : s.y));
    let y = yObs.slice();
    let c = leastSquares(rows.filter((_, i) => !cens[i]), y.filter((_, i) => !cens[i]), 1e-6);
    let sigma = 0.5;
    for (let iter = 0; iter < 12; iter++) {
      // E-step: replace censored values with their expected value given the
      // current fit; M-step: refit.
      let ss = 0;
      let nObs = 0;
      for (let i = 0; i < rows.length; i++) {
        const mu = rows[i].reduce((a, v, k) => a + v * c[k], 0);
        if (cens[i]) {
          const a = (yObs[i] - mu) / sigma;
          const ratio = normPdf(a) / Math.max(normCdf(a), 1e-12);
          y[i] = mu - sigma * ratio;
        } else {
          ss += (yObs[i] - mu) ** 2;
          nObs++;
        }
      }
      sigma = Math.max(0.15, Math.sqrt(ss / Math.max(1, nObs - 6)));
      c = leastSquares(rows, y, 1e-6);
    }
    let ss = 0;
    let n = 0;
    rows.forEach((r, i) => {
      if (cens[i]) return;
      const pred = r.reduce((a, v, k) => a + v * c[k], 0);
      ss += (yObs[i] - pred) ** 2;
      n++;
    });
    const s = Math.sqrt(ss / Math.max(1, n - 6));
    if (!best || s < best.sigma) best = { h, c, sigma: s, n, censored: cens.filter(Boolean).length };
  }
  return best;
}

function rvtSamples(rng) {
  const out = { pgaS: [], pgvS: [] };
  for (let mw = 3.5; mw <= 8.01; mw += 0.25) {
    for (let i = 0; i < 26; i++) {
      const R = 4 * Math.exp((i / 25) * Math.log(600 / 4));
      for (const site of ['rock', 'soil']) {
        // Weight soil 60/40 by repeating; add the scatter the simulator uses.
        const reps = site === 'soil' ? 3 : 2;
        for (let k = 0; k < reps; k++) {
          const scatter = rng.lognormal(1, 0.35);
          out.pgaS.push({ mw, R, y: rvtPeak(mw, R, { site }) * scatter });
          out.pgvS.push({ mw, R, y: rvtPeak(mw, R, { site, quantity: 'vel' }) * scatter });
        }
      }
    }
  }
  return out;
}

export const WINDOWS = [1.5, 3, 6, 12, 20];

/**
 * Peaks of the detector's processed signal in windows anchored at the true
 * P and S arrivals, for every simulated phone — not only those that
 * triggered — so the relations describe the physics plus the phone's
 * processing, free of trigger selection.
 */
function windowSamples(rng, n, model) {
  const out = { detectP: [], detectS: [] };
  for (const w of WINDOWS) {
    out[`P${w}`] = [];
    out[`S${w}`] = [];
  }
  for (let i = 0; i < n; i++) {
    const r = rng.fork(`fit${i}`);
    const mw = r.uniform(3.5, 8);
    const epiKm = 2 + 298 * r.next() ** 1.3;
    const depthKm = r.uniform(5, 22);
    const scenario = { mw, lat: 35, lon: 51, depthKm };
    const pos = destination(35, 51, r.uniform(0, 360), epiKm);
    const phone = { id: 'f', ...pos, site: r.bool(0.6) ? 'soil' : 'rock', spec: samplePhoneSpec(r) };
    const tS0 = travelTime('S', epiKm, depthKm);
    const { record, truth } = simulatePhoneRecord({ scenario, phone, rng: r, t0: -30, t1: Math.max(50, tS0 + 25), profile: 'night' });
    const { detector, events } = runDetector(record, { model, trace: true });
    const { t, m } = detector.trace;
    const trig = events.filter((e) => e.type === 'trigger');
    const onP = trig.some((e) => e.t >= truth.tP - 0.5 && e.t <= truth.tP + 3);
    const onS = trig.some((e) => e.t >= truth.tS - 0.5 && e.t <= truth.tS + 5);
    const R = Math.sqrt(epiKm * epiKm + depthKm * depthKm);
    let n0 = 0;
    let s2 = 0;
    for (let k = 0; k < t.length; k++) {
      if (t[k] >= truth.tP - 12 && t[k] < truth.tP - 2) {
        s2 += m[k] * m[k];
        n0++;
      }
    }
    const floor = 3 * Math.sqrt(s2 / Math.max(1, n0));
    const peak = (from, to) => {
      let p = 0;
      for (let k = 0; k < t.length; k++) if (t[k] >= from && t[k] <= to && m[k] > p) p = m[k];
      return p;
    };
    for (const w of WINDOWS) {
      for (const [phase, onset] of [['P', truth.tP], ['S', truth.tS]]) {
        const y = peak(onset, onset + w);
        out[`${phase}${w}`].push(y >= floor ? { mw, R, y } : { mw, R, below: floor });
      }
    }
    // Did the phone trigger, as a function of how hard the wave shook it?
    out.detectP.push({ x: Math.log(Math.max(peak(truth.tP, truth.tP + 1.5), 1e-4)), y: onP ? 1 : 0 });
    if (!onP) out.detectS.push({ x: Math.log(Math.max(peak(truth.tS, truth.tS + 1.5), 1e-4)), y: onS ? 1 : 0 });
  }
  return out;
}

/**
 * Logistic detection curve P(trigger) = σ(a + b·ln A), reported as the
 * amplitude of 50% detection and a probit-equivalent spread (1.7/b), so the
 * brain can convolve it with ground-motion scatter in closed form.
 */
export function fitDetectionCurve(samples) {
  let a = 0;
  let b = 1;
  for (let iter = 0; iter < 4000; iter++) {
    let ga = 0;
    let gb = 0;
    for (const s of samples) {
      const p = 1 / (1 + Math.exp(-(a + b * s.x)));
      ga += p - s.y;
      gb += (p - s.y) * s.x;
    }
    a -= (0.5 * ga) / samples.length;
    b -= (0.5 * gb) / samples.length;
  }
  return { a50: Math.exp(-a / b), spread: 1.7 / Math.max(b, 0.1), n: samples.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const rng = new Rng(seed);
  const t0 = Date.now();
  const relations = {};
  const rvt = rvtSamples(rng.fork('rvt'));
  for (const [k, s] of Object.entries(rvt)) relations[k] = fitRelation(s);
  console.log(`Fitted S-wave relations from ${rvt.pgaS.length} random-vibration samples`);
  console.log(`Simulating ${nRecords} phone records through the detector's signal processing...`);
  const model = DetectorModel.fromJSON(detectorJson);
  const win = windowSamples(rng.fork('win'), nRecords, model);
  const detection = { P: fitDetectionCurve(win.detectP), S: fitDetectionCurve(win.detectS) };
  delete win.detectP;
  delete win.detectS;
  for (const [k, s] of Object.entries(win)) relations[k] = fitRelation(s);
  console.log(`  detection: P 50% at ${detection.P.a50.toFixed(3)} m/s² (spread ${detection.P.spread.toFixed(2)}), S 50% at ${detection.S.a50.toFixed(3)} m/s² (spread ${detection.S.spread.toFixed(2)})`);
  for (const [k, r] of Object.entries(relations)) {
    console.log(`  ${k.padEnd(6)} n=${String(r.n).padStart(5)}  censored=${String(r.censored ?? 0).padStart(4)}  h=${String(r.h).padStart(2)} km  σ(ln)=${r.sigma.toFixed(2)}`);
  }
  console.log(`(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  const json = { form: 'ln Y = c0 + c1·dM + c2·dM² + (c3 + c4·dM)·ln√(R²+h²) + c5·R; dM = M−6; Y in m/s² or m/s', seed, date: new Date().toISOString().slice(0, 10), relations, detection };
  const out = join(here, '..', 'models', 'gmpe.js');
  writeFileSync(out, `// Generated by tools/fit-models.js — do not edit by hand.\n// Fitted to simulated observations; refit to recorded data before real use.\nexport default ${JSON.stringify(json, null, 1)};\n`);
  console.log(`Wrote ${out}`);
}
