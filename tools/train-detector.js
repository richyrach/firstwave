#!/usr/bin/env node
// Train the on-phone classifier from simulated examples.
//
//   node tools/train-detector.js [--quakes 2400] [--noise 360] [--seed 1]
//
// Positives: STA/LTA triggers caused by simulated earthquakes (P or S waves)
// across magnitudes 4–7.8 and distances 3–220 km. Negatives: triggers caused
// by everyday motion in noise-only records. Every trigger is kept (the
// detector runs with an "accept everything" model) so the network learns
// from exactly the windows the real detector will hand it.
//
// Writes models/detector.js and prints held-out accuracy.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Rng } from '../src/core/rng.js';
import { destination } from '../src/core/geo.js';
import { samplePhoneSpec } from '../src/sim/sensor.js';
import { simulatePhoneRecord } from '../src/sim/world.js';
import { runDetector } from '../src/detect/detector.js';
import { Mlp, Standardizer, DetectorModel } from '../src/detect/classifier.js';
import { FEATURE_NAMES } from '../src/detect/features.js';

const here = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const nQuakes = Number(args.quakes ?? 2400);
const nNoise = Number(args.noise ?? 360);
const seed = Number(args.seed ?? 1);

const ACCEPT_ALL = { score: () => 1, threshold: 0 };

export function collectExamples({ nQuakes, nNoise, seed }) {
  const rng = new Rng(seed);
  const X = [];
  const y = [];
  const meta = [];
  for (let i = 0; i < nQuakes; i++) {
    const r = rng.fork(`q${i}`);
    const mw = r.uniform(4, 7.8);
    const epiKm = 3 + 217 * r.next() ** 1.5;
    const scenario = { mw, lat: 35, lon: 51, depthKm: r.uniform(5, 25) };
    const pos = destination(35, 51, r.uniform(0, 360), epiKm);
    const phone = { id: 'q', ...pos, site: r.bool(0.6) ? 'soil' : 'rock', spec: samplePhoneSpec(r) };
    const { record, truth } = simulatePhoneRecord({ scenario, phone, rng: r, t0: -30, t1: 30, profile: r.pick(['night', 'day']) });
    const { events } = runDetector(record, { model: ACCEPT_ALL });
    for (const ev of events) {
      if (ev.type !== 'trigger') continue;
      const quake = ev.t >= truth.tP - 0.5 && ev.t <= truth.tS + 15;
      const before = ev.t < truth.tP - 0.5;
      if (!quake && !before) continue; // coda: ambiguous, skip
      X.push(ev.features);
      y.push(quake ? 1 : 0);
      meta.push({ mw, epiKm, quake });
    }
  }
  for (let i = 0; i < nNoise; i++) {
    const r = rng.fork(`n${i}`);
    const phone = { id: 'n', lat: 35, lon: 51, site: 'rock', spec: samplePhoneSpec(r) };
    const { record } = simulatePhoneRecord({ scenario: null, phone, rng: r, t0: 0, t1: 600, profile: r.pick(['day', 'busy']) });
    const { events } = runDetector(record, { model: ACCEPT_ALL });
    for (const ev of events) {
      if (ev.type !== 'trigger') continue;
      X.push(ev.features);
      y.push(0);
      meta.push({ quake: false });
    }
  }
  return { X, y, meta };
}

function evaluate(model, X, y) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (let i = 0; i < X.length; i++) {
    const p = model.score(X[i]) >= model.threshold;
    if (p && y[i]) tp++;
    else if (p) fp++;
    else if (y[i]) fn++;
    else tn++;
  }
  return { tpr: tp / Math.max(1, tp + fn), fpr: fp / Math.max(1, fp + tn), tp, fp, tn, fn };
}

/** Lowest threshold whose false-positive rate on held-out noise is ≤ target. */
function chooseThreshold(model, X, y, targetFpr) {
  const negScores = X.filter((_, i) => !y[i]).map((x) => model.score(x)).sort((a, b) => b - a);
  const k = Math.floor(targetFpr * negScores.length);
  return Math.min(0.99, Math.max(0.3, (negScores[k] ?? 0.5) + 1e-6));
}

export function train({ X, y, seed = 1, hidden = 8, epochs = 300, targetFpr = 0.01 }) {
  const rng = new Rng(seed + 1000);
  const idx = rng.shuffle(X.map((_, i) => i));
  const cut = Math.floor(idx.length * 0.8);
  const trainIdx = idx.slice(0, cut);
  const testIdx = idx.slice(cut);
  const Xtr = trainIdx.map((i) => X[i]);
  const ytr = trainIdx.map((i) => y[i]);
  const Xte = testIdx.map((i) => X[i]);
  const yte = testIdx.map((i) => y[i]);
  const std = Standardizer.fit(Xtr);
  const net = Mlp.random(FEATURE_NAMES.length, hidden, rng);
  const history = net.train(Xtr.map((x) => std.apply(x)), ytr, { epochs, lr: 0.01, rng });
  const model = new DetectorModel({ standardizer: std, net, threshold: 0.5 });
  model.threshold = chooseThreshold(model, Xte, yte, targetFpr);
  return { model, history, train: evaluate(model, Xtr, ytr), test: evaluate(model, Xte, yte), nTrain: Xtr.length, nTest: Xte.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const t0 = Date.now();
  console.log(`Simulating ${nQuakes} quake records and ${nNoise} ten-minute noise records...`);
  const { X, y } = collectExamples({ nQuakes, nNoise, seed });
  const pos = y.reduce((a, b) => a + b, 0);
  console.log(`  ${X.length} triggers: ${pos} earthquake, ${X.length - pos} everyday motion (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  const res = train({ X, y, seed });
  console.log(`Trained ${FEATURE_NAMES.length}→8→1 network. Final loss ${res.history.at(-1).toFixed(4)}`);
  console.log(`  threshold ${res.model.threshold.toFixed(3)} (chosen for ≤1% false positives on held-out noise)`);
  console.log(`  held-out: catches ${(res.test.tpr * 100).toFixed(1)}% of earthquake triggers, passes ${(res.test.fpr * 100).toFixed(2)}% of everyday-motion triggers`);
  res.model.meta = {
    name: 'mlp-10-8-1',
    trainedOn: 'simulation',
    seed,
    examples: X.length,
    heldOut: { tpr: res.test.tpr, fpr: res.test.fpr, n: res.nTest },
    date: new Date().toISOString().slice(0, 10),
  };
  const out = join(here, '..', 'models', 'detector.js');
  writeFileSync(
    out,
    `// Generated by tools/train-detector.js — do not edit by hand.\n// Trained on simulated data only; retrain on real phone recordings before real use.\nexport default ${JSON.stringify(res.model.toJSON(), null, 1)};\n`,
  );
  console.log(`Wrote ${out}`);
}
