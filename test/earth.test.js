import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODELS,
  DEFAULT_MODEL,
  travelTime,
  firstArrival,
  directTime,
  headWaveTime,
  sMinusP,
  crossoverDistance,
  incidenceAngle,
  TravelTimeTable,
  getTable,
} from '../src/earth/traveltime.js';

const M = DEFAULT_MODEL;

test('directly above the source, P arrives after depth / Vp', () => {
  assert.ok(Math.abs(travelTime('P', 0, 10) - 10 / M.vpCrust) < 1e-12);
  assert.ok(Math.abs(travelTime('S', 0, 10) - 10 / M.vsCrust) < 1e-12);
});

test('travel time grows with distance and S is always slower than P', () => {
  let lastP = 0;
  for (let d = 0; d <= 800; d += 5) {
    const p = travelTime('P', d, 12);
    const s = travelTime('S', d, 12);
    assert.ok(p >= lastP);
    assert.ok(s > p);
    lastP = p;
  }
});

test('S minus P is about one second per 8 km near the source', () => {
  const k = 50 / sMinusP(50, 0);
  assert.ok(k > 7.5 && k < 9, `km per second of S-P: ${k}`);
});

test('the head wave exists only beyond the critical distance and wins beyond crossover', () => {
  const ic = Math.asin(M.vpCrust / M.vpMantle);
  const critical = (2 * M.crustKm - 10) * Math.tan(ic);
  assert.equal(headWaveTime(M.vpCrust, M.vpMantle, M.crustKm, critical - 1, 10), Infinity);
  assert.ok(Number.isFinite(headWaveTime(M.vpCrust, M.vpMantle, M.crustKm, critical + 1, 10)));
  const x = crossoverDistance('P', 10);
  assert.ok(x > critical && x < 300);
  assert.equal(firstArrival('P', x - 5, 10).kind, 'Pg');
  assert.equal(firstArrival('P', x + 5, 10).kind, 'Pn');
  assert.ok(Math.abs(directTime(M.vpCrust, x, 10) - headWaveTime(M.vpCrust, M.vpMantle, M.crustKm, x, 10)) < 1e-6);
});

test('incidence angle is steep nearby and fixed for head waves', () => {
  assert.ok(incidenceAngle('P', 1, 10) < 10);
  const far = incidenceAngle('P', 400, 10);
  assert.ok(Math.abs(far - (Math.asin(M.vpCrust / M.vpMantle) * 180) / Math.PI) < 1e-9);
});

test('lookup tables match the exact times', () => {
  const t = new TravelTimeTable('P', M);
  for (const [d, h] of [[0, 0], [3.3, 7.7], [55.5, 12.1], [210, 20], [640, 5]]) {
    assert.ok(Math.abs(t.time(d, h) - travelTime('P', d, h)) < 0.05, `at ${d} km, ${h} km deep`);
  }
  // Beyond the table edge it extrapolates at mantle speed.
  assert.ok(t.time(1100, 10) > t.time(1000, 10));
  assert.equal(getTable('S'), getTable('S'));
});

test('distanceAt inverts time', () => {
  const t = getTable('S');
  for (const d of [10, 80, 300]) {
    const time = t.time(d, 10);
    assert.ok(Math.abs(t.distanceAt(time, 10) - d) < 0.5);
  }
  assert.equal(t.distanceAt(0, 10), 0);
});

test('every built-in model is physically sensible', () => {
  for (const m of Object.values(MODELS)) {
    assert.ok(m.vpMantle > m.vpCrust && m.vsMantle > m.vsCrust);
    assert.ok(m.vpCrust / m.vsCrust > 1.6 && m.vpCrust / m.vsCrust < 1.85);
  }
});
