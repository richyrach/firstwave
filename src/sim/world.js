// One phone, one earthquake: the full raw sensor record plus ground truth.
//
// Times are seconds relative to the earthquake's origin time. The record
// starts well before the origin so the phone's detector has time to settle
// (and so everyday noise has a chance to cause false triggers).

import { distanceKm, bearingDeg } from '../core/geo.js';
import { groundMotionAtSite } from './groundmotion.js';
import { planDisturbances, renderDisturbances } from './noise.js';
import { renderPhone } from './sensor.js';
import { butterworthHighpass, filtfilt, integrate, detrend } from '../core/filters.js';
import { peakAbs } from '../core/stats.js';
import { mmiFromMotion } from '../shared/intensity.js';
import { firstArrival, DEFAULT_MODEL } from '../earth/traveltime.js';

/** Peak ground velocity (m/s) from an acceleration series. */
export function peakVelocity(acc, dt) {
  if (!acc || acc.length < 8) return 0;
  const v = integrate(detrend(acc), dt);
  const hp = filtfilt(() => butterworthHighpass(2, 0.05, 1 / dt), v);
  return peakAbs(hp);
}

/** Ground truth for a site: arrival times and the shaking it experiences. */
export function groundTruth(scenario, phone, gm = null, model = DEFAULT_MODEL) {
  const epiKm = distanceKm(scenario.lat, scenario.lon, phone.lat, phone.lon);
  const p = firstArrival('P', epiKm, scenario.depthKm, model);
  const s = firstArrival('S', epiKm, scenario.depthKm, model);
  const truth = { epiKm, tP: p.time, tS: s.time, phaseP: p.kind, pga: 0, pgv: 0, mmi: 1 };
  if (gm) {
    truth.pga = Math.max(peakAbs(gm.e), peakAbs(gm.n));
    truth.pgv = Math.max(peakVelocity(gm.e, gm.dt), peakVelocity(gm.n, gm.dt));
    truth.mmi = mmiFromMotion(truth.pga, truth.pgv);
  }
  return truth;
}

/**
 * Simulate one phone's raw accelerometer stream through a scenario.
 * Pass scenario = null for a noise-only record.
 */
export function simulatePhoneRecord({
  scenario,
  phone,
  rng,
  t0 = -40,
  t1 = 90,
  profile = 'day',
  noiseRate = 1,
  eventTerm = 1,
  maxShakingKm = 450,
  model = DEFAULT_MODEL,
  extraDisturbances = [],
}) {
  let gm = null;
  if (scenario) {
    const epiKm = distanceKm(scenario.lat, scenario.lon, phone.lat, phone.lon);
    if (epiKm <= maxShakingKm) {
      const siteTerm = rng.lognormal(1, 0.35);
      gm = groundMotionAtSite({
        mw: scenario.mw,
        epiKm,
        depthKm: scenario.depthKm,
        backAzimuthDeg: bearingDeg(phone.lat, phone.lon, scenario.lat, scenario.lon),
        site: phone.site,
        rng,
        dt: 0.01,
        t0,
        t1,
        scale: siteTerm * eventTerm,
        model,
      });
    }
  }
  const truth = scenario ? groundTruth(scenario, phone, gm, model) : null;
  const events = planDisturbances(rng, t0, t1, profile, noiseRate).concat(extraDisturbances);
  const dist = events.length ? renderDisturbances(events, { t0, t1, dt: 0.01, rng }) : null;
  const record = renderPhone(phone.spec, {
    ground: gm,
    disturbance: dist,
    rotations: dist ? dist.rotations : [],
    t0,
    t1,
    rng,
  });
  return { record, truth, disturbances: events };
}
