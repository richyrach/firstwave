import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rng, hashString } from '../src/core/rng.js';
import { distanceKm, destination, bearingDeg, LocalProjection, gridCell, centroid, bboxAround, inBbox } from '../src/core/geo.js';
import { fft, nextPow2, amplitudeSpectrum, dominantFrequency } from '../src/core/fft.js';
import { Biquad, butterworthLowpass, butterworthHighpass, filterArray, filtfilt, integrate, detrend, MovingAverage, RunningStats, OnePoleLowpass } from '../src/core/filters.js';
import { mean, std, median, quantile, iqr, rms, kurtosis, linearFit, leastSquares, weightedMedian, zeroCrossingRate, histogram } from '../src/core/stats.js';

test('rng is deterministic and forks are independent of parent use', () => {
  const a = new Rng(42);
  const b = new Rng(42);
  for (let i = 0; i < 100; i++) assert.equal(a.next(), b.next());
  const c = new Rng(42);
  const f1 = c.fork('x').next();
  c.next();
  c.next();
  assert.equal(c.fork('x').next(), f1);
  assert.notEqual(new Rng(42).fork('y').next(), f1);
  assert.equal(new Rng('hello').seed, hashString('hello'));
});

test('rng distributions have the right moments', () => {
  const r = new Rng(7);
  const u = Array.from({ length: 20000 }, () => r.next());
  assert.ok(Math.abs(mean(u) - 0.5) < 0.01);
  assert.ok(u.every((x) => x >= 0 && x < 1));
  const n = Array.from({ length: 20000 }, () => r.normal(3, 2));
  assert.ok(Math.abs(mean(n) - 3) < 0.05);
  assert.ok(Math.abs(std(n) - 2) < 0.05);
  const p = Array.from({ length: 5000 }, () => r.poisson(4));
  assert.ok(Math.abs(mean(p) - 4) < 0.1);
  const big = Array.from({ length: 2000 }, () => r.poisson(100));
  assert.ok(Math.abs(mean(big) - 100) < 1.5);
  const ln = Array.from({ length: 20000 }, () => r.lognormal(2, 0.5));
  assert.ok(Math.abs(median(ln) - 2) < 0.05);
  const ints = Array.from({ length: 5000 }, () => r.int(1, 6));
  assert.ok(ints.every((x) => x >= 1 && x <= 6 && Number.isInteger(x)));
  const w = Array.from({ length: 10000 }, () => r.weightedIndex([1, 3]));
  assert.ok(Math.abs(mean(w) - 0.75) < 0.02);
});

test('shuffle is a permutation', () => {
  const arr = Array.from({ length: 50 }, (_, i) => i);
  const s = new Rng(1).shuffle(arr.slice());
  assert.deepEqual([...s].sort((a, b) => a - b), arr);
  assert.notDeepEqual(s, arr);
});

test('great-circle distances match known values', () => {
  // Los Angeles to San Francisco is about 559 km.
  const d = distanceKm(34.052, -118.244, 37.775, -122.419);
  assert.ok(d > 550 && d < 570, `got ${d}`);
  // A quarter of the equator.
  assert.ok(Math.abs(distanceKm(0, 0, 0, 90) - 10007.5) < 1);
  assert.equal(distanceKm(10, 20, 10, 20), 0);
});

test('destination and bearing invert each other', () => {
  const r = new Rng(3);
  for (let i = 0; i < 100; i++) {
    const lat = r.uniform(-60, 60);
    const lon = r.uniform(-170, 170);
    const b = r.uniform(0, 360);
    const dist = r.uniform(1, 800);
    const p = destination(lat, lon, b, dist);
    assert.ok(Math.abs(distanceKm(lat, lon, p.lat, p.lon) - dist) < 1e-6 * dist + 1e-6);
    const back = bearingDeg(lat, lon, p.lat, p.lon);
    const diff = Math.abs(((back - b + 540) % 360) - 180);
    assert.ok(diff < 1e-6, `bearing ${back} vs ${b}`);
  }
});

test('local projection round-trips and preserves short distances', () => {
  const proj = new LocalProjection(34.05, -118.25);
  const r = new Rng(9);
  for (let i = 0; i < 50; i++) {
    const lat = 34.05 + r.uniform(-1, 1);
    const lon = -118.25 + r.uniform(-1, 1);
    const { x, y } = proj.toXY(lat, lon);
    const back = proj.toLatLon(x, y);
    assert.ok(Math.abs(back.lat - lat) < 1e-9 && Math.abs(back.lon - lon) < 1e-9);
    const dTrue = distanceKm(34.05, -118.25, lat, lon);
    assert.ok(Math.abs(Math.hypot(x, y) - dTrue) / dTrue < 0.01);
  }
});

test('grid cells are stable and about the right size', () => {
  const a = gridCell(35.7001, 51.4001, 1);
  const b = gridCell(35.7002, 51.4002, 1);
  assert.equal(a.key, b.key);
  assert.ok(distanceKm(35.7001, 51.4001, a.lat, a.lon) < 0.75);
  const far = gridCell(35.72, 51.4, 1);
  assert.notEqual(far.key, a.key);
});

test('centroid and bounding boxes', () => {
  const c = centroid([{ lat: 10, lon: 10 }, { lat: 12, lon: 12 }]);
  assert.ok(Math.abs(c.lat - 11) < 0.01 && Math.abs(c.lon - 11) < 0.02);
  const box = bboxAround(35, 51, 50);
  assert.ok(inBbox(box, 35.3, 51.3));
  assert.ok(!inBbox(box, 36, 51));
});

test('fft round-trips and obeys Parseval', () => {
  const r = new Rng(5);
  const n = 256;
  const re = Float64Array.from({ length: n }, () => r.normal());
  const im = new Float64Array(n);
  const orig = re.slice();
  let energyT = 0;
  for (const v of orig) energyT += v * v;
  fft(re, im);
  let energyF = 0;
  for (let k = 0; k < n; k++) energyF += re[k] * re[k] + im[k] * im[k];
  assert.ok(Math.abs(energyF / n - energyT) < 1e-8 * energyT);
  fft(re, im, true);
  for (let i = 0; i < n; i++) assert.ok(Math.abs(re[i] - orig[i]) < 1e-10);
  assert.throws(() => fft(new Float64Array(3), new Float64Array(3)));
  assert.equal(nextPow2(1000), 1024);
});

test('fft finds the frequency of a sine', () => {
  const dt = 0.01;
  const sig = Float64Array.from({ length: 1000 }, (_, i) => Math.sin(2 * Math.PI * 7 * i * dt));
  assert.ok(Math.abs(dominantFrequency(sig, dt) - 7) < 0.15);
  const { amp } = amplitudeSpectrum(sig, dt);
  assert.ok(amp.length === 513);
});

test('butterworth filters pass and stop the right frequencies', () => {
  const fs = 100;
  const tone = (f) => Float64Array.from({ length: 2000 }, (_, i) => Math.sin((2 * Math.PI * f * i) / fs));
  const lp = (f) => rms(filterArray(butterworthLowpass(4, 5, fs), tone(f)).subarray(500));
  const hp = (f) => rms(filterArray(butterworthHighpass(4, 5, fs), tone(f)).subarray(500));
  assert.ok(lp(1) > 0.69 && lp(1) < 0.72);
  assert.ok(lp(20) < 0.01);
  assert.ok(hp(20) > 0.69);
  assert.ok(hp(1) < 0.01);
  // DC is removed by a high-pass.
  const dc = filterArray(butterworthHighpass(2, 0.5, fs), new Float64Array(3000).fill(9.81));
  assert.ok(Math.abs(dc[2999]) < 1e-3);
  assert.ok(Biquad.bandpass(5, fs).process(1) !== undefined);
});

test('zero-phase filtering keeps peaks in place', () => {
  const n = 1000;
  const x = new Float64Array(n);
  x[500] = 1;
  const y = filtfilt(() => butterworthLowpass(2, 5, 100), x);
  let best = 0;
  for (let i = 1; i < n; i++) if (y[i] > y[best]) best = i;
  assert.equal(best, 500);
});

test('integration and detrending', () => {
  const dt = 0.01;
  const ones = new Float64Array(101).fill(1);
  const v = integrate(ones, dt);
  assert.ok(Math.abs(v[100] - 1) < 1e-12);
  const line = Float64Array.from({ length: 100 }, (_, i) => 3 + 2 * i);
  assert.ok(rms(detrend(line)) < 1e-9);
});

test('running averages and statistics', () => {
  const ma = new MovingAverage(4);
  [1, 2, 3, 4, 5].forEach((v) => ma.push(v));
  assert.equal(ma.value, 3.5);
  assert.ok(ma.full);
  const rs = new RunningStats();
  [2, 4, 4, 4, 5, 5, 7, 9].forEach((v) => rs.push(v));
  assert.equal(rs.mean, 5);
  assert.ok(Math.abs(rs.std - 2.138) < 0.001);
  const lp = new OnePoleLowpass(1, 50);
  let y = 0;
  for (let i = 0; i < 1000; i++) y = lp.process(i < 1 ? 0 : 1);
  assert.ok(Math.abs(y - 1) < 1e-6);
});

test('stats helpers', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(quantile([0, 10], 0.25), 2.5);
  assert.equal(iqr([1, 2, 3, 4, 5]), 2);
  const r = new Rng(11);
  const g = Array.from({ length: 50000 }, () => r.normal());
  assert.ok(Math.abs(kurtosis(g)) < 0.1);
  const fit = linearFit([0, 1, 2, 3], [1, 3, 5, 7]);
  assert.ok(Math.abs(fit.slope - 2) < 1e-12 && Math.abs(fit.intercept - 1) < 1e-12);
  const beta = leastSquares([[1, 0], [1, 1], [1, 2], [1, 3]], [1, 3, 5, 7]);
  assert.ok(Math.abs(beta[0] - 1) < 1e-9 && Math.abs(beta[1] - 2) < 1e-9);
  assert.equal(weightedMedian([1, 2, 3], [1, 1, 10]), 3);
  const sine = Float64Array.from({ length: 1001 }, (_, i) => Math.sin(2 * Math.PI * 5 * i * 0.001 + 0.3));
  assert.ok(Math.abs(zeroCrossingRate(sine, 0.001) - 10) < 0.5);
  assert.deepEqual(histogram([0.1, 0.2, 0.9], 0, 1, 2), [2, 1]);
});
