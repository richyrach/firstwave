import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rng } from '../src/core/rng.js';
import { destination } from '../src/core/geo.js';
import { aicPick } from '../src/detect/picker.js';
import { extractFeatures, FEATURE_NAMES, namedFeatures } from '../src/detect/features.js';
import { Mlp, Standardizer, DetectorModel, FALLBACK_MODEL, sigmoid } from '../src/detect/classifier.js';
import { PhoneDetector, runDetector } from '../src/detect/detector.js';
import { samplePhoneSpec, renderPhone, G } from '../src/sim/sensor.js';
import { simulatePhoneRecord } from '../src/sim/world.js';
import { defaultDetectorModel } from '../src/eval/run.js';

test('AIC picker finds a change in variance', () => {
  const r = new Rng(1);
  const x = Float64Array.from({ length: 400 }, (_, i) => r.normal(0, i < 230 ? 1 : 6));
  const k = aicPick(x, 100, 350);
  assert.ok(Math.abs(k - 230) <= 6, `picked ${k}`);
  assert.equal(aicPick(x, 0, 3), 0);
});

test('features have the documented length and sensible values', () => {
  const r = new Rng(2);
  const n = 75;
  const v = Float64Array.from({ length: n }, () => r.normal(0, 0.1));
  const h = Float64Array.from({ length: n }, () => Math.abs(r.normal(0, 0.05)));
  const m = Float64Array.from({ length: n }, (_, i) => Math.hypot(v[i], h[i]));
  const f = extractFeatures({ v, h, m }, 0.02, 0.01);
  assert.equal(f.length, FEATURE_NAMES.length);
  assert.ok(f.every(Number.isFinite));
  const named = namedFeatures(f);
  assert.ok(named.logSnr > 0.5);
  assert.ok(named.sustain > 0 && named.sustain <= 1);
});

test('the network learns a separable problem from scratch', () => {
  const r = new Rng(3);
  const X = [];
  const y = [];
  for (let i = 0; i < 400; i++) {
    const a = r.normal();
    const b = r.normal();
    X.push([a, b]);
    y.push(a * a + b * b < 1 ? 1 : 0); // a circle: needs the hidden layer
  }
  const std = Standardizer.fit(X);
  const Xs = X.map((x) => std.apply(x));
  const net = Mlp.random(2, 8, r);
  const hist = net.train(Xs, y, { epochs: 300, lr: 0.03, rng: r });
  assert.ok(hist[hist.length - 1] < hist[0]);
  const acc = Xs.filter((x, i) => (net.predict(x) >= 0.5 ? 1 : 0) === y[i]).length / X.length;
  assert.ok(acc > 0.93, `accuracy ${acc}`);
  assert.ok(Math.abs(sigmoid(0) - 0.5) < 1e-12 && sigmoid(-800) >= 0 && sigmoid(800) <= 1);
});

test('detector models survive a JSON round trip', () => {
  const m = defaultDetectorModel();
  const copy = DetectorModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
  const f = [-1, 1, 0.2, 10, 0.5, 0.4, -2, -2, 0.1, 0.4];
  assert.equal(copy.score(f), m.score(f));
  assert.ok(m.meta.heldOut, 'trained model records its held-out performance');
  assert.ok(FALLBACK_MODEL.score(f) >= 0);
});

test('the detector arms only after the phone has been still, and disarms when moved', () => {
  const rng = new Rng(4);
  const spec = samplePhoneSpec(rng);
  const rotations = [{ start: 40, end: 43, axis: [1, 0, 0], angle: Math.PI / 3 }];
  const rec = renderPhone(spec, { t0: 0, t1: 60, rng, rotations });
  const { events } = runDetector(rec, { model: defaultDetectorModel() });
  const armed = events.find((e) => e.type === 'armed');
  const disarmed = events.find((e) => e.type === 'disarmed');
  assert.ok(armed && armed.t >= 20 && armed.t < 30, `armed at ${armed?.t}`);
  assert.ok(disarmed && disarmed.t > 40 && disarmed.t < 43);
  assert.ok(!events.some((e) => e.type === 'trigger'));
});

test('the detector catches a nearby earthquake on the P-wave', () => {
  let caught = 0;
  let onTime = 0;
  for (let i = 0; i < 6; i++) {
    const rng = new Rng(`near${i}`);
    const pos = destination(34.05, -118.24, rng.uniform(0, 360), 20);
    const phone = { id: 'p', ...pos, site: 'soil', spec: samplePhoneSpec(rng) };
    const { record, truth } = simulatePhoneRecord({ scenario: { mw: 6, lat: 34.05, lon: -118.24, depthKm: 10 }, phone, rng, t0: -35, t1: 25, profile: 'night' });
    const { events } = runDetector(record, { model: defaultDetectorModel() });
    const tr = events.find((e) => e.type === 'trigger');
    if (tr) {
      caught++;
      if (Math.abs(tr.t - truth.tP) < 1.2) onTime++;
      assert.ok(tr.p >= defaultDetectorModel().threshold);
      assert.ok(events.some((e) => e.type === 'amp' && e.t === tr.t));
    }
  }
  assert.ok(caught >= 5, `caught ${caught}/6`);
  assert.ok(onTime >= 4, `on time ${onTime}/6`);
});

test('a quiet night produces no triggers', () => {
  for (let i = 0; i < 3; i++) {
    const rng = new Rng(`quiet${i}`);
    const phone = { id: 'q', lat: 34, lon: -118, site: 'rock', spec: samplePhoneSpec(rng) };
    const { record } = simulatePhoneRecord({ scenario: null, phone, rng, t0: 0, t1: 300, profile: 'night' });
    const { events } = runDetector(record, { model: defaultDetectorModel() });
    assert.equal(events.filter((e) => e.type === 'trigger').length, 0);
  }
});

test('the detector rejects a bare sample rate of zero and tolerates odd orientations', () => {
  assert.throws(() => new PhoneDetector({ fs: 0 }));
  const det = new PhoneDetector({ fs: 50 });
  for (let i = 0; i < 2000; i++) det.push(i / 50, G, 0, 0);
  assert.ok(det.armed, 'arms when lying on its side');
  assert.ok(det.noiseLevel < 0.01);
});
