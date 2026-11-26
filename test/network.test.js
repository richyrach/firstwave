import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rng } from '../src/core/rng.js';
import { destination, distanceKm } from '../src/core/geo.js';
import { getTable } from '../src/earth/traveltime.js';
import { gridLocate } from '../src/network/locate.js';
import { DEFAULT_GROUND_MOTION as gm, GroundMotionModel } from '../src/network/gmpe.js';
import { bayesianMagnitude, normCdf } from '../src/network/magnitude.js';
import { Brain } from '../src/network/brain.js';
import { localWarning } from '../src/shared/alert.js';

const ttP = getTable('P');
const EPI = { lat: 34.05, lon: -118.25, depthKm: 12 };

function ring(n, rng, maxKm = 70) {
  return Array.from({ length: n }, (_, i) => ({ id: `d${i}`, ...destination(EPI.lat, EPI.lon, rng.uniform(0, 360), 2 + maxKm * Math.sqrt(rng.next())) }));
}

test('grid search recovers the epicentre from clean arrival times', () => {
  const rng = new Rng(1);
  const obs = ring(30, rng).map((p) => ({ ...p, t: 5 + ttP.time(distanceKm(EPI.lat, EPI.lon, p.lat, p.lon), EPI.depthKm), w: 1 }));
  const loc = gridLocate(obs, { ttP, center: { lat: 34.2, lon: -118.4 } });
  assert.ok(distanceKm(loc.lat, loc.lon, EPI.lat, EPI.lon) < 1, `error ${distanceKm(loc.lat, loc.lon, EPI.lat, EPI.lon)}`);
  assert.ok(Math.abs(loc.t0 - 5) < 0.2);
  assert.equal(loc.nInliers, 30);
});

test('grid search shrugs off bad clocks and false triggers', () => {
  const rng = new Rng(2);
  const obs = ring(40, rng).map((p) => ({ ...p, t: ttP.time(distanceKm(EPI.lat, EPI.lon, p.lat, p.lon), EPI.depthKm) + rng.normal(0, 0.25), w: 1 }));
  for (let i = 0; i < 8; i++) obs[i].t += rng.uniform(-15, 15);
  const loc = gridLocate(obs, { ttP, center: { lat: 34.12, lon: -118.15 } });
  assert.ok(distanceKm(loc.lat, loc.lon, EPI.lat, EPI.lon) < 4);
  assert.ok(loc.nInliers >= 30);
});

test('relations never decrease with magnitude', () => {
  for (const key of Object.keys(gm.rel)) {
    for (const R of [5, 40, 150]) {
      let last = -Infinity;
      for (let m = 3; m <= 8.5; m += 0.1) {
        const v = gm.ln(key, m, R);
        assert.ok(v >= last - 1e-9, `${key} at ${R} km falls at M${m.toFixed(1)}`);
        last = v;
      }
    }
  }
});

test('ground-motion model inverts cleanly', () => {
  for (const key of ['P1.5', 'S3', 'P20', 'pgaS']) {
    for (const m of [4.5, 5.5, 6.5]) {
      const y = gm.median(key, m, 30);
      assert.ok(Math.abs(gm.magnitudeFrom(key, y, 30) - m) < 0.02, `${key} M${m}`);
    }
  }
  assert.ok(gm.radiusForMmi(7, 10, 4) > gm.radiusForMmi(6, 10, 4));
  assert.equal(gm.radiusForMmi(3, 10, 8), 0);
  assert.ok(gm.mmi(6.5, 15) > gm.mmi(6.5, 80));
  assert.throws(() => gm.ln('nope', 6, 10));
  assert.ok(new GroundMotionModel().detection('P').a50 > 0);
});

test('Bayesian magnitude recovers the truth despite a shared bias', () => {
  // An earthquake that shakes 30% less than average everywhere looks like a
  // smaller earthquake to any method. How much smaller depends on how fast
  // shaking grows with magnitude: ~1.1 per unit at M5, only ~0.6 at M7
  // (saturation), so the achievable accuracy is ±0.6 at M5–6 and ±0.85 at M7.
  const rng = new Rng(5);
  for (const mTrue of [5, 6.2, 7]) {
    for (const eventTerm of [-0.3, 0, 0.3]) {
      const obs = [];
      for (let i = 0; i < 80; i++) {
        const R = 8 + 90 * rng.next();
        const key = rng.pick(['P1.5', 'P6', 'P20', 'S6', 'S12', 'S20']);
        obs.push({ key, value: Math.exp(gm.ln(key, mTrue, R) + eventTerm + rng.normal(0, gm.sigma(key))), hypoKm: R, w: 1 });
      }
      const est = bayesianMagnitude(obs, gm);
      const tol = eventTerm === 0 ? 0.3 : mTrue >= 7 ? 0.85 : 0.6;
      assert.ok(Math.abs(est.mw - mTrue) < tol, `M${mTrue} with event term ${eventTerm}: got ${est.mw.toFixed(2)}`);
      assert.ok(est.low <= est.mw && est.mw <= est.high);
    }
  }
  assert.equal(bayesianMagnitude([], gm), null);
});

test('silent phones pull a magnitude down when loud ones lie', () => {
  const rng = new Rng(6);
  // Ten phones report shaking far bigger than a M5 would cause...
  const obs = Array.from({ length: 10 }, () => ({ key: 'P1.5', value: gm.median('P1.5', 6.8, 20), hypoKm: 20, w: 1 }));
  const loud = bayesianMagnitude(obs, gm).mw;
  // ...while 150 armed phones around them felt nothing.
  const silent = Array.from({ length: 150 }, () => ({ key: 'S1.5', hypoKm: 15 + 60 * rng.next(), n: 1 }));
  const withSilent = bayesianMagnitude(obs, gm, { silent }).mw;
  assert.ok(withSilent < loud - 0.5, `loud ${loud.toFixed(2)}, with silence ${withSilent.toFixed(2)}`);
  assert.ok(Math.abs(normCdf(0) - 0.5) < 1e-7 && normCdf(3) > 0.998);
});

/** Build a physically consistent stream of phone messages for an earthquake. */
function quakeMessages({ mw, phones, rng, established = true, startS = 0 }) {
  const msgs = [];
  for (const p of phones) msgs.push({ at: established ? -7200 : startS - 100, msg: { type: 'hb', id: p.id, lat: p.lat, lon: p.lon, armed: true } });
  for (const p of phones) {
    const d = distanceKm(EPI.lat, EPI.lon, p.lat, p.lon);
    const R = Math.hypot(d, EPI.depthKm);
    const pga = Math.exp(gm.ln('P1.5', mw, R) + rng.normal(0, 0.45));
    if (pga < gm.detection('P').a50) continue;
    const t = startS + ttP.time(d, EPI.depthKm) + rng.normal(0, 0.15);
    msgs.push({ at: t + 1.8 + rng.lognormal(0.3, 0.5), msg: { type: 'trigger', id: p.id, lat: p.lat, lon: p.lon, t, p: 0.95, pga } });
    for (const at of [3, 6, 12, 20]) {
      msgs.push({ at: t + at + 0.4, msg: { type: 'amp', id: p.id, t, at, peak: Math.exp(gm.ln(`P${at}`, mw, R) + rng.normal(0, 0.45)) } });
    }
  }
  return msgs.sort((a, b) => a.at - b.at);
}

function drive(brain, msgs, t0, t1) {
  const out = [];
  let i = 0;
  for (let now = t0; now <= t1; now += 0.1) {
    while (i < msgs.length && msgs[i].at <= now) {
      brain.handle(msgs[i].msg, msgs[i].at);
      i++;
    }
    out.push(...brain.tick(now));
  }
  return out;
}

test('the brain detects, locates and sizes a well-recorded earthquake', () => {
  const rng = new Rng(7);
  const phones = ring(400, rng, 90);
  const out = drive(new Brain(), quakeMessages({ mw: 6.5, phones, rng }), -10, 60);
  const alerts = out.filter((o) => o.type === 'alert');
  assert.ok(alerts.length >= 1, 'alerted');
  const first = alerts[0];
  assert.ok(first.issuedAt < 8, `first alert at ${first.issuedAt}`);
  assert.ok(distanceKm(first.lat, first.lon, EPI.lat, EPI.lon) < 6);
  const last = alerts[alerts.length - 1];
  assert.ok(Math.abs(last.mw - 6.5) < 0.5, `final M ${last.mw}`);
  assert.ok(last.radiusActionKm > 0 && last.radiusAwareKm >= last.radiusActionKm);
  assert.equal(new Set(alerts.map((a) => a.eventId)).size, 1, 'one event, no phantoms');
  assert.ok(!out.some((o) => o.type === 'cancel'));
});

test('one noisy neighbourhood is not an earthquake', () => {
  const rng = new Rng(8);
  const phones = ring(300, rng, 60);
  const msgs = phones.map((p) => ({ at: -7200, msg: { type: 'hb', id: p.id, lat: p.lat, lon: p.lon, armed: true } }));
  // Four phones in the same block bump at once.
  const block = destination(EPI.lat, EPI.lon, 10, 30);
  for (let i = 0; i < 4; i++) {
    const pos = destination(block.lat, block.lon, rng.uniform(0, 360), 0.2);
    msgs.push({ at: -7200, msg: { type: 'hb', id: `b${i}`, ...pos, armed: true } });
    msgs.push({ at: 6, msg: { type: 'trigger', id: `b${i}`, ...pos, t: 4 + rng.normal(0, 0.1), p: 0.9, pga: 0.3 } });
  }
  msgs.sort((a, b) => a.at - b.at);
  const out = drive(new Brain(), msgs, -5, 40);
  assert.equal(out.filter((o) => o.type === 'alert').length, 0);
});

test('a crowd of new fake devices cannot fake an earthquake among real phones', () => {
  const rng = new Rng(9);
  const real = ring(400, rng, 60).map((p) => ({ ...p, id: `r${p.id}` }));
  const msgs = real.map((p) => ({ at: -7200, msg: { type: 'hb', id: p.id, lat: p.lat, lon: p.lon, armed: true } }));
  const fakes = ring(60, rng, 25).map((p) => ({ ...p, id: `f${p.id}` }));
  msgs.push(...quakeMessages({ mw: 6.8, phones: fakes, rng, established: false, startS: 0 }));
  msgs.sort((a, b) => a.at - b.at);
  const out = drive(new Brain(), msgs, -5, 60);
  const alerts = out.filter((o) => o.type === 'alert');
  const cancels = out.filter((o) => o.type === 'cancel');
  assert.ok(alerts.length === 0 || cancels.length > 0, 'blocked or retracted');
});

test('alerts tell each phone its own countdown and level', () => {
  const alert = { lat: EPI.lat, lon: EPI.lon, depthKm: 12, t0: 0, mw: 7, mwAlert: 7.2, radiusAwareKm: 300, radiusActionKm: 150 };
  const near = localWarning(alert, destination(EPI.lat, EPI.lon, 0, 30), 5);
  const far = localWarning(alert, destination(EPI.lat, EPI.lon, 0, 150), 5);
  const outside = localWarning(alert, destination(EPI.lat, EPI.lon, 0, 400), 5);
  assert.equal(near.tier, 'action');
  assert.ok(far.secondsLeft > near.secondsLeft);
  assert.ok(near.mmi > far.mmi);
  assert.equal(outside.tier, null);
});

test('brain snapshot reflects armed phones and events', () => {
  const brain = new Brain();
  brain.handle({ type: 'hb', id: 'a', lat: 34.05, lon: -118.24, armed: true }, 0);
  brain.handle({ type: 'hb', id: 'b', lat: 34.06, lon: -118.23, armed: false }, 0);
  const snap = brain.snapshot(1);
  assert.equal(snap.devices, 2);
  assert.equal(snap.armed, 1);
  assert.equal(snap.cells.length, 1);
  assert.deepEqual(brain.handle({ type: 'mystery' }, 1), []);
});
