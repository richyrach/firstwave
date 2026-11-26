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
//   pgaS, pgvS  median S-wave shaking (rock/soil mix) — for alert regions
//   trigP       the peak the detector reports in its 1.5 s trigger window
//   amp3..amp20 the running peaks phones report 3–20 s after onset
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
import { DetectorModel } from '../src/detect/classifier.js';
import detectorJson from '../models/detector.js';

const here = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const nRecords = Number(args.records ?? 1600);
const seed = Number(args.seed ?? 3);

function design(mw, R, h) {
  const dm = mw - 6;
  const lr = Math.log(Math.sqrt(R * R + h * h));
  return [1, dm, dm * dm, lr, dm * lr, R];
}

export function fitRelation(samples, hGrid = [2, 4, 6, 8, 11, 15]) {
  let best = null;
  for (const h of hGrid) {
    const rows = samples.map((s) => design(s.mw, s.R, h));
    const yv = samples.map((s) => Math.log(s.y));
    const c = leastSquares(rows, yv, 1e-6);
    let ss = 0;
    rows.forEach((r, i) => {
      const pred = r.reduce((a, v, k) => a + v * c[k], 0);
      ss += (yv[i] - pred) ** 2;
    });
    const sigma = Math.sqrt(ss / Math.max(1, samples.length - 6));
    if (!best || sigma < best.sigma) best = { h, c, sigma, n: samples.length };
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

function detectorSamples(rng, n, model) {
  const out = { trigP: [], amp3: [], amp6: [], amp12: [], amp20: [] };
  for (let i = 0; i < n; i++) {
    const r = rng.fork(`fit${i}`);
    const mw = r.uniform(4, 8);
    const epiKm = 2 + 198 * r.next() ** 1.4;
    const depthKm = r.uniform(5, 22);
    const scenario = { mw, lat: 35, lon: 51, depthKm };
    const pos = destination(35, 51, r.uniform(0, 360), epiKm);
    const phone = { id: 'f', ...pos, site: r.bool(0.6) ? 'soil' : 'rock', spec: samplePhoneSpec(r) };
    const { record, truth } = simulatePhoneRecord({ scenario, phone, rng: r, t0: -30, t1: 60, profile: 'night' });
    const { events } = runDetector(record, { model });
    const trig = events.find((e) => e.type === 'trigger' && e.t >= truth.tP - 0.5 && e.t <= truth.tS + 10);
    if (!trig) continue;
    const R = Math.sqrt(epiKm * epiKm + depthKm * depthKm);
    // Only P-wave triggers inform the trigger relation; S triggers are
    // a different measurement and the brain treats them separately.
    if (trig.t < truth.tS - 0.5) out.trigP.push({ mw, R, y: Math.max(trig.pga, 1e-4) });
    for (const ev of events) {
      if (ev.type === 'amp' && Math.abs(ev.t - trig.t) < 1e-9) out[`amp${ev.at}`]?.push({ mw, R, y: Math.max(ev.peak, 1e-4) });
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const rng = new Rng(seed);
  const t0 = Date.now();
  const relations = {};
  const rvt = rvtSamples(rng.fork('rvt'));
  for (const [k, s] of Object.entries(rvt)) relations[k] = fitRelation(s);
  console.log(`Fitted S-wave relations from ${rvt.pgaS.length} random-vibration samples`);
  const model = DetectorModel.fromJSON(detectorJson);
  console.log(`Simulating ${nRecords} phone records through the trained detector...`);
  const det = detectorSamples(rng.fork('det'), nRecords, model);
  for (const [k, s] of Object.entries(det)) if (s.length > 20) relations[k] = fitRelation(s);
  for (const [k, r] of Object.entries(relations)) {
    console.log(`  ${k.padEnd(6)} n=${String(r.n).padStart(5)}  h=${String(r.h).padStart(2)} km  σ(ln)=${r.sigma.toFixed(2)}`);
  }
  console.log(`(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  const json = { form: 'ln Y = c0 + c1·dM + c2·dM² + (c3 + c4·dM)·ln√(R²+h²) + c5·R; dM = M−6; Y in m/s² or m/s', seed, date: new Date().toISOString().slice(0, 10), relations };
  const out = join(here, '..', 'models', 'gmpe.js');
  writeFileSync(out, `// Generated by tools/fit-models.js — do not edit by hand.\n// Fitted to simulated observations; refit to recorded data before real use.\nexport default ${JSON.stringify(json, null, 1)};\n`);
  console.log(`Wrote ${out}`);
}
