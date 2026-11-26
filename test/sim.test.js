import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rng } from '../src/core/rng.js';
import { median, rms, peakAbs } from '../src/core/stats.js';
import { distanceKm } from '../src/core/geo.js';
import { seismicMomentNm, momentMagnitude, cornerFrequency, ruptureLengthKm, energyRatio } from '../src/sim/source.js';
import {
  rvtPeak,
  synthesizeComponent,
  fourierAmplitude,
  shapingWindow,
  siteAmplification,
  geometricSpreading,
  saturationDepthKm,
  groundMotionAtSite,
  motionDuration,
} from '../src/sim/groundmotion.js';
import { mmiFromPga, mmiFromPgv, pgaForMmi, mmiFromMotion, romanMmi, alertTierFor } from '../src/shared/intensity.js';
import { samplePhoneSpec, orientationMatrix, renderPhone, rotateVector, G } from '../src/sim/sensor.js';
import { planDisturbances, renderDisturbances, makeEvent, DISTURBANCE_TYPES } from '../src/sim/noise.js';
import { placePhones, citiesWithin } from '../src/sim/population.js';
import { SCENARIOS, getScenario, customScenario } from '../src/sim/scenarios.js';
import { simulatePhoneRecord, peakVelocity } from '../src/sim/world.js';
import { CITIES } from '../data/cities.js';

const g = 9.80665;

test('moment magnitude scaling', () => {
  assert.ok(Math.abs(momentMagnitude(seismicMomentNm(6.7)) - 6.7) < 1e-12);
  assert.ok(Math.abs(seismicMomentNm(7) / seismicMomentNm(6) - 10 ** 1.5) < 1e-6);
  assert.ok(Math.abs(energyRatio(7, 6) - 31.62) < 0.01);
  assert.ok(cornerFrequency(5) > cornerFrequency(6) && cornerFrequency(6) > cornerFrequency(7));
  assert.ok(ruptureLengthKm(7) > 30 && ruptureLengthKm(7) < 60);
});

test('shaping window peaks at 1 and decays to eta at t_eta', () => {
  const T = 5;
  assert.ok(Math.abs(shapingWindow(0.2 * 2 * T, T) - 1) < 1e-9);
  assert.ok(Math.abs(shapingWindow(2 * T, T) - 0.05) < 1e-9);
  assert.equal(shapingWindow(0, T), 0);
});

test('site amplification and spreading behave', () => {
  assert.equal(siteAmplification(0.001, 'rock'), 1);
  assert.ok(siteAmplification(5, 'soil') > siteAmplification(5, 'rock'));
  assert.ok(geometricSpreading(10) > geometricSpreading(100));
  assert.ok(geometricSpreading(200, 'P') < geometricSpreading(200, 'S'));
  assert.ok(saturationDepthKm(7) > saturationDepthKm(5));
});

test('spectrum has a corner: flat-ish acceleration above fc, ω² below', () => {
  const lo = fourierAmplitude(0.01, 6, 20) / fourierAmplitude(0.02, 6, 20);
  assert.ok(Math.abs(lo - 0.25) < 0.02, `low-frequency slope ratio ${lo}`);
  assert.equal(fourierAmplitude(0, 6, 20), 0);
});

test('synthetic peaks match random-vibration theory', () => {
  const rng = new Rng(21);
  for (const [m, r] of [[5, 15], [6.5, 40]]) {
    const peaks = Array.from({ length: 25 }, () => peakAbs(synthesizeComponent({ mw: m, R: r, rng })));
    const ratio = median(peaks) / rvtPeak(m, r);
    assert.ok(ratio > 0.75 && ratio < 1.35, `M${m} R${r}: synth/RVT = ${ratio}`);
  }
});

test('shaking levels are in the range of published ground-motion models', () => {
  // Rock-site medians roughly consistent with NGA-West2-type models.
  const cases = [
    [5, Math.hypot(10, 10), 0.03, 0.25],
    [6, Math.hypot(20, 10), 0.05, 0.3],
    [7, Math.hypot(20, 10), 0.1, 0.5],
    [7, Math.hypot(50, 10), 0.03, 0.2],
  ];
  for (const [m, r, lo, hi] of cases) {
    const pga = rvtPeak(m, r) / g;
    assert.ok(pga > lo && pga < hi, `M${m} at ${r.toFixed(0)} km: ${pga.toFixed(3)} g`);
  }
});

test('shaking grows with magnitude, falls with distance, and P is weaker than S', () => {
  assert.ok(rvtPeak(6, 30) > rvtPeak(5, 30));
  assert.ok(rvtPeak(6, 30) > rvtPeak(6, 90));
  for (const r of [10, 50, 150]) {
    const ratio = rvtPeak(6.5, r, { wave: 'P' }) / rvtPeak(6.5, r);
    assert.ok(ratio > 0.1 && ratio < 0.6, `P/S at ${r} km: ${ratio}`);
  }
  assert.ok(rvtPeak(6, 30, { site: 'soil' }) > rvtPeak(6, 30, { site: 'rock' }));
  assert.ok(motionDuration(7, 50) > motionDuration(5, 50));
});

test('three-component motion arrives on time', () => {
  const rng = new Rng(4);
  const gm = groundMotionAtSite({ mw: 6, epiKm: 40, depthKm: 10, rng, t0: -5, t1: 40 });
  const iP = Math.round((gm.tP - gm.t0) / gm.dt);
  const iS = Math.round((gm.tS - gm.t0) / gm.dt);
  assert.equal(peakAbs(gm.z.subarray(0, iP - 2)), 0);
  assert.ok(peakAbs(gm.z.subarray(iP, iS)) > 0);
  assert.ok(peakAbs(gm.e.subarray(iS)) > peakAbs(gm.e.subarray(iP, iS)));
});

test('intensity conversions are consistent', () => {
  for (const m of [2, 3.5, 5, 6, 8]) assert.ok(Math.abs(mmiFromPga(pgaForMmi(m)) - m) < 1e-9);
  assert.ok(mmiFromPga(1000) > mmiFromPga(10));
  assert.ok(mmiFromPgv(50) > mmiFromPgv(1));
  assert.equal(mmiFromPga(0), 1);
  assert.equal(romanMmi(7.4), 'VII');
  assert.equal(romanMmi(11), 'X+');
  assert.equal(alertTierFor(5), 'action');
  assert.equal(alertTierFor(4), 'aware');
  assert.equal(alertTierFor(2), null);
  assert.ok(mmiFromMotion(3, 0.3) > 6);
});

test('orientation matrices are rotations', () => {
  const r = new Rng(8);
  for (let i = 0; i < 20; i++) {
    const R = orientationMatrix({ yawDeg: r.uniform(0, 360), tiltDeg: r.uniform(0, 90), tiltDirDeg: r.uniform(0, 360), faceDown: r.bool() });
    for (let a = 0; a < 3; a++) {
      assert.ok(Math.abs(Math.hypot(...R[a]) - 1) < 1e-12);
      for (let b = a + 1; b < 3; b++) assert.ok(Math.abs(R[a][0] * R[b][0] + R[a][1] * R[b][1] + R[a][2] * R[b][2]) < 1e-12);
    }
  }
  const v = rotateVector([1, 0, 0], [0, 0, 1], Math.PI / 2);
  assert.ok(Math.abs(v[1] - 1) < 1e-12);
});

test('a phone at rest reads gravity plus its noise floor', () => {
  const rng = new Rng(12);
  const spec = samplePhoneSpec(rng);
  const rec = renderPhone(spec, { t0: 0, t1: 20, rng });
  const mags = Array.from(rec.t, (_, i) => Math.hypot(rec.x[i], rec.y[i], rec.z[i]));
  assert.ok(Math.abs(median(mags) - G) < 0.3);
  assert.equal(rec.t.length, Math.floor(20 * spec.fs));
  for (let i = 1; i < rec.t.length; i++) assert.ok(rec.t[i] > rec.t[i - 1]);
  const noise = rms(Float64Array.from(rec.x, (v) => v - median(rec.x)));
  assert.ok(noise < spec.noiseRms * 3 + spec.lsb);
});

test('everyday disturbances follow their rates and render', () => {
  const rng = new Rng(14);
  const ev = planDisturbances(rng, 0, 3600 * 10, 'day');
  const steps = ev.filter((e) => e.type === 'footsteps').length;
  assert.ok(steps > 50 && steps < 110, `footsteps in 10 h: ${steps}`);
  for (const t of DISTURBANCE_TYPES) assert.ok(makeEvent(t, 1, rng).duration > 0);
  const one = [makeEvent('door', 1, rng), makeEvent('handling', 3, rng)];
  const r = renderDisturbances(one, { t0: 0, t1: 10, rng });
  assert.ok(peakAbs(r.z) > 0);
  assert.equal(r.rotations.length, 1);
  assert.throws(() => makeEvent('meteor', 0, rng));
});

test('phones are placed where people live, inside the region', () => {
  const rng = new Rng(2);
  const phones = placePhones({ lat: 34.05, lon: -118.24, radiusKm: 100, count: 500, rng });
  assert.equal(phones.length, 500);
  for (const p of phones) assert.ok(distanceKm(34.05, -118.24, p.lat, p.lon) <= 100.01);
  const la = phones.filter((p) => p.city === 'Los Angeles').length;
  assert.ok(la > 250, `Los Angeles share ${la}`);
  assert.ok(new Set(phones.map((p) => p.id)).size === 500);
  assert.ok(citiesWithin(34.05, -118.24, 150).some((c) => c.name === 'San Bernardino'));
  // Southern hemisphere and the antimeridian side of the world work too.
  const nz = placePhones({ lat: -43.53, lon: 172.64, radiusKm: 60, count: 50, rng });
  for (const p of nz) assert.ok(distanceKm(-43.53, 172.64, p.lat, p.lon) <= 60.01);
});

test('scenarios and cities are valid', () => {
  for (const s of SCENARIOS) {
    assert.ok(s.mw >= 4 && s.mw <= 8.5);
    assert.ok(s.depthKm > 0 && s.depthKm < 40);
    assert.ok(typeof s.name === 'string' && s.region && s.note);
  }
  assert.equal(getScenario('bam-2003').mw, 6.6);
  assert.throws(() => getScenario('nope'));
  assert.throws(() => customScenario({ lat: 0, lon: 0, mw: 12 }));
  assert.equal(new Set(CITIES.map((c) => c.name)).size, CITIES.length);
  // Worldwide, not one region.
  assert.ok(new Set(CITIES.map((c) => c.country)).size >= 30);
  assert.ok(new Set(SCENARIOS.map((s) => s.region)).size >= 5);
});

test('a full phone record carries the earthquake at the right time', () => {
  const rng = new Rng(31);
  const phone = { id: 'p', lat: 34.25, lon: -118.24, site: 'soil', spec: samplePhoneSpec(rng) };
  const sc = { mw: 6, lat: 34.05, lon: -118.24, depthKm: 10 };
  const { record, truth } = simulatePhoneRecord({ scenario: sc, phone, rng, t0: -10, t1: 30, profile: 'night' });
  assert.ok(truth.tP > 0 && truth.tS > truth.tP);
  assert.ok(truth.mmi > 4);
  // Compare each axis against its resting value: sideways shaking barely
  // changes the length of the gravity vector, but it moves every axis.
  const before = (arr) => median(Array.from(arr).filter((_, i) => record.t[i] < truth.tP - 1));
  const ref = [before(record.x), before(record.y), before(record.z)];
  const quiet = [];
  const loud = [];
  for (let i = 0; i < record.t.length; i++) {
    const v = Math.hypot(record.x[i] - ref[0], record.y[i] - ref[1], record.z[i] - ref[2]);
    if (record.t[i] < truth.tP - 1) quiet.push(v);
    if (record.t[i] > truth.tS && record.t[i] < truth.tS + 5) loud.push(v);
  }
  assert.ok(rms(loud) > 5 * rms(quiet), `loud ${rms(loud)} vs quiet ${rms(quiet)}`);
  assert.ok(peakVelocity(Float64Array.from({ length: 100 }, () => 0), 0.01) === 0);
});
