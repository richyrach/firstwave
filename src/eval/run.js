// End-to-end simulation of one earthquake through the whole system.
//
//   simulated earthquake
//     → every simulated phone's raw accelerometer stream
//     → the real on-phone detector
//     → messages with clock errors, coarse locations, network delay and loss
//     → the real server brain, ticking every 100 ms
//     → alerts, delivered back to phones with delay and loss
//     → measured outcomes against ground truth
//
// Nothing in the loop knows the true answer except the scorer at the end.

import { Rng } from '../core/rng.js';
import { gridCell } from '../core/geo.js';
import { placePhones } from '../sim/population.js';
import { simulatePhoneRecord } from '../sim/world.js';
import { runDetector } from '../detect/detector.js';
import { DetectorModel } from '../detect/classifier.js';
import detectorJson from '../../models/detector.js';
import { Brain } from '../network/brain.js';
import { localWarning } from '../shared/alert.js';
import { computeMetrics } from './metrics.js';
import { planRegionalNoise, attackMessages } from './adversity.js';

export const RUN_DEFAULTS = Object.freeze({
  nPhones: 1500,
  radiusKm: 250,
  seed: 1,
  profile: 'night',
  noiseRate: 1,
  t0: -40,
  t1: 100,
  tickS: 0.1,
  coarsenKm: 1,
  uplink: { medianS: 0.3, sigmaLn: 0.6, loss: 0.02 },
  downlink: { medianS: 0.5, sigmaLn: 0.7, loss: 0.01 },
});

let cachedModel = null;
export function defaultDetectorModel() {
  if (!cachedModel) cachedModel = DetectorModel.fromJSON(detectorJson);
  return cachedModel;
}

const TIER_RANK = { aware: 1, action: 2 };

/**
 * Turn every phone's simulated record into network messages.
 * Returns { messages, truths, stats } with messages sorted by arrival time.
 */
/** Shared state for simulating a set of phones one at a time. */
export function phoneSimContext(scenario, o, rng) {
  return {
    scenario,
    o,
    rng,
    model: o.detectorModel || defaultDetectorModel(),
    net: rng.fork('uplink'),
    eventTerm: scenario ? rng.fork('event').lognormal(1, 0.25) : 1,
    stats: { triggers: 0, quakeTriggers: 0, falseTriggers: 0, rejected: 0, armedAtOrigin: 0 },
  };
}

/**
 * Simulate one phone and turn what its detector did into network messages.
 * Returns { messages, truth }.
 */
export function simulatePhone(ctx, phone, extraDisturbances = []) {
  const { scenario, o, net, stats } = ctx;
  const prng = ctx.rng.fork(`phone:${phone.id}`);
  const { record, truth } = simulatePhoneRecord({
    scenario,
    phone,
    rng: prng,
    t0: o.t0,
    t1: o.t1,
    profile: o.profile,
    noiseRate: o.noiseRate,
    eventTerm: ctx.eventTerm,
    extraDisturbances,
  });
  const { events } = runDetector(record, { model: ctx.model });
  const cell = gridCell(phone.lat, phone.lon, o.coarsenKm);
  const clock = phone.spec.clockErrorMs / 1000;
  const base = { id: phone.id, lat: cell.lat, lon: cell.lon };
  const messages = [{ at: -3600 + net.uniform(0, 60), msg: { type: 'hb', ...base, armed: false } }];
  let armed = false;
  const send = (at, msg) => {
    if (net.bool(o.uplink.loss)) return;
    messages.push({ at: at + net.lognormal(o.uplink.medianS, o.uplink.sigmaLn), msg });
  };
  for (const ev of events) {
    if (ev.type === 'armed' || ev.type === 'disarmed') {
      if (ev.t <= 0) armed = ev.type === 'armed';
      send(ev.emittedAt, { type: 'hb', ...base, armed: ev.type === 'armed' });
    } else if (ev.type === 'trigger') {
      stats.triggers++;
      if (truth && ev.t >= truth.tP - 0.5) stats.quakeTriggers++;
      else stats.falseTriggers++;
      send(ev.emittedAt, { type: 'trigger', ...base, t: ev.t + clock, p: ev.p, pga: ev.pga });
    } else if (ev.type === 'amp') {
      send(ev.emittedAt, { type: 'amp', id: phone.id, t: ev.t + clock, at: ev.at, peak: ev.peak });
    } else if (ev.type === 'rejected') {
      stats.rejected++;
    }
  }
  if (armed) stats.armedAtOrigin++;
  return { messages, truth };
}

/**
 * Turn every phone's simulated record into network messages.
 * Returns { messages, truths, stats } with messages sorted by arrival time.
 */
export function simulatePhones(scenario, phones, o, rng, regional = new Map()) {
  const ctx = phoneSimContext(scenario, o, rng);
  const messages = [];
  const truths = new Map();
  for (const phone of phones) {
    const r = simulatePhone(ctx, phone, regional.get(phone.id) || []);
    if (r.truth) truths.set(phone.id, r.truth);
    for (const m of r.messages) messages.push(m);
  }
  messages.sort((a, b) => a.at - b.at);
  return { messages, truths, stats: ctx.stats };
}

/** Replay messages through a brain on a fixed tick. */
export function replay(messages, { t0, t1, tickS, brain, extra = [] }) {
  const all = extra.length ? [...messages, ...extra].sort((a, b) => a.at - b.at) : messages;
  const outputs = [];
  let i = 0;
  for (let now = t0; now <= t1 + 1e-9; now += tickS) {
    while (i < all.length && all[i].at <= now) {
      brain.handle(all[i].msg, all[i].at);
      i++;
    }
    for (const out of brain.tick(now)) outputs.push(out);
  }
  return outputs;
}

/** Deliver alerts to phones, each phone deciding its own warning level. */
export function deliverAlerts(alerts, cancels, phones, o, rng) {
  const net = rng.fork('downlink');
  const receipts = new Map();
  const cancelledAt = new Map(cancels.map((c) => [c.eventId, c.issuedAt]));
  for (const a of alerts) {
    for (const phone of phones) {
      const lw = localWarning(a, phone, a.issuedAt);
      if (!lw.tier) continue;
      if (net.bool(o.downlink.loss)) continue;
      const at = a.issuedAt + net.lognormal(o.downlink.medianS, o.downlink.sigmaLn);
      const c = cancelledAt.get(a.eventId);
      if (c !== undefined && at > c) continue;
      const prev = receipts.get(phone.id);
      if (!prev) receipts.set(phone.id, { at, tier: lw.tier, eventId: a.eventId, version: a.version, mmiPredicted: lw.mmi });
      else if (TIER_RANK[lw.tier] > TIER_RANK[prev.tier]) {
        prev.tier = lw.tier;
        prev.upgradedAt = at;
      }
    }
  }
  return receipts;
}

/** Run one scenario end to end and score it. */
export function runScenario(scenario, options = {}) {
  const o = { ...RUN_DEFAULTS, ...options };
  const rng = new Rng(o.seed);
  const centre = scenario || o.centre;
  const phones = o.phones || placePhones({ lat: centre.lat, lon: centre.lon, radiusKm: o.radiusKm, count: o.nPhones, rng: rng.fork('phones') });
  const started = Date.now();
  const regional = o.regionalNoise
    ? planRegionalNoise(phones, { ...o.regionalNoise, t0: o.t0, t1: o.t1, rng: rng.fork('regional') })
    : new Map();
  const { messages, truths, stats } = simulatePhones(scenario, phones, o, rng, regional);
  const simMs = Date.now() - started;
  const brain = new Brain(o.brain || {});
  const extra = [...(o.extraMessages || [])];
  if (o.attack) extra.push(...attackMessages({ ...o.attack, rng: rng.fork('attack') }));
  const outputs = replay(messages, { t0: o.t0, t1: o.t1, tickS: o.tickS, brain, extra });
  const alerts = outputs.filter((x) => x.type === 'alert');
  const cancels = outputs.filter((x) => x.type === 'cancel');
  const receipts = deliverAlerts(alerts, cancels, phones, o, rng);
  const metrics = computeMetrics({ scenario, phones, truths, alerts, cancels, receipts });
  metrics.deviceStats = stats;
  metrics.regionalNoisePhones = [...regional.values()].length;
  metrics.timing = { simulateMs: simMs, totalMs: Date.now() - started };
  return { scenario, options: o, phones, truths, messages, outputs, alerts, cancels, receipts, brain, metrics };
}
