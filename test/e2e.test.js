// End-to-end: simulated earthquake → simulated phones → real detector →
// real brain → alerts, scored against ground truth. Small networks so the
// suite stays quick; `firstwave eval` runs the big version.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runScenario } from '../src/eval/run.js';
import { customScenario } from '../src/sim/scenarios.js';
import { findCity } from '../data/cities.js';
import { formatRun } from '../src/eval/report.js';

test('a moderate earthquake near Los Angeles is caught, located and sized', () => {
  const sc = customScenario({ lat: 34.1, lon: -118.1, depthKm: 10, mw: 6.3 });
  const r = runScenario(sc, { nPhones: 260, radiusKm: 150, seed: 11, t1: 70 });
  const m = r.metrics;
  assert.ok(m.detected, 'detected');
  assert.ok(m.first.issuedAtS < 10, `first alert at ${m.first.issuedAtS}`);
  assert.ok(m.first.locationErrorKm < 10, `location error ${m.first.locationErrorKm}`);
  assert.ok(Math.abs(m.final.magnitudeError) < 0.8, `magnitude error ${m.final.magnitudeError}`);
  assert.equal(m.falseEvents, 0);
  assert.ok(m.needAction > 0 && m.missed / m.needAction < 0.1);
  assert.match(formatRun(m, { seed: 11 }), /First alert/);
});

test('ten minutes of busy everyday life, with correlated street noise, raise no alarm', () => {
  const r = runScenario(null, {
    centre: findCity('Los Angeles'),
    nPhones: 200,
    radiusKm: 25,
    seed: 12,
    t0: -40,
    t1: 600,
    profile: 'busy',
    regionalNoise: { count: 30, radiusKm: 0.5 },
  });
  assert.equal(r.metrics.alerts, 0);
  assert.equal(r.metrics.falseAlarm, false);
});

test('a coordinated fake earthquake from new devices is blocked', () => {
  const c = findCity('Los Angeles');
  const r = runScenario(null, {
    centre: c,
    nPhones: 250,
    radiusKm: 50,
    seed: 13,
    t0: -40,
    t1: 80,
    attack: { devices: 60, lat: c.lat, lon: c.lon, radiusKm: 25, startS: 10 },
  });
  const alerts = r.outputs.filter((o) => o.type === 'alert');
  const cancels = r.outputs.filter((o) => o.type === 'cancel');
  assert.ok(alerts.length === 0 || cancels.length > 0);
});
