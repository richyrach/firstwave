#!/usr/bin/env node
// Load-test the brain with a city-sized network.
//
//   node tools/bench-brain.js [--phones 50000] [--mw 7]
//
// Phones are placed around Los Angeles. Trigger and amplitude messages are
// drawn from the brain's own ground-motion relations, so this measures speed
// and scaling, not accuracy (`firstwave eval` measures accuracy with full
// waveform simulation).

import { Rng } from '../src/core/rng.js';
import { distanceKm, gridCell } from '../src/core/geo.js';
import { getTable } from '../src/earth/traveltime.js';
import { placePhones } from '../src/sim/population.js';
import { DEFAULT_GROUND_MOTION as gm } from '../src/network/gmpe.js';
import { Brain } from '../src/network/brain.js';

const args = process.argv.slice(2);
const flag = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? Number(args[i + 1]) : d;
};
const nPhones = flag('phones', 50000);
const mw = flag('mw', 7);
const epi = { lat: 34.02, lon: -118.05, depthKm: 12 };
const rng = new Rng(5);
const ttP = getTable('P');
const ttS = getTable('S');

let t = Date.now();
const phones = placePhones({ lat: epi.lat, lon: epi.lon, radiusKm: 250, count: nPhones, rng: rng.fork('phones') });
console.log(`Placed ${nPhones.toLocaleString()} phones in ${Date.now() - t} ms`);

const msgs = [];
const detP = gm.detection('P');
const detS = gm.detection('S');
for (const p of phones) {
  const c = gridCell(p.lat, p.lon, 1);
  msgs.push({ at: -7200, msg: { type: 'hb', id: p.id, lat: c.lat, lon: c.lon, armed: true } });
  const d = distanceKm(epi.lat, epi.lon, p.lat, p.lon);
  const R = Math.hypot(d, epi.depthKm);
  const eps = rng.normal(0, 0.45);
  let phase = null;
  if (Math.exp(gm.ln('P1.5', mw, R) + eps) >= detP.a50) phase = 'P';
  else if (Math.exp(gm.ln('S1.5', mw, R) + eps) >= detS.a50) phase = 'S';
  if (!phase) continue;
  const onset = (phase === 'P' ? ttP : ttS).time(d, epi.depthKm) + rng.normal(0, 0.2);
  const pga = Math.exp(gm.ln(`${phase}1.5`, mw, R) + eps);
  msgs.push({ at: onset + 1.8 + rng.lognormal(0.3, 0.6), msg: { type: 'trigger', id: p.id, lat: c.lat, lon: c.lon, t: onset, p: 0.95, pga } });
  for (const at of [3, 6, 12, 20]) {
    msgs.push({ at: onset + at + rng.lognormal(0.3, 0.6), msg: { type: 'amp', id: p.id, t: onset, at, peak: Math.exp(gm.ln(`${phase}${at}`, mw, R) + eps) } });
  }
}
msgs.sort((a, b) => a.at - b.at);
const nTrig = msgs.filter((m) => m.msg.type === 'trigger').length;
console.log(`${msgs.length.toLocaleString()} messages, ${nTrig.toLocaleString()} triggers`);

const brain = new Brain();
let i = 0;
const ticks = [];
let first = null;
let last = null;
t = Date.now();
for (let now = -10; now <= 90; now += 0.1) {
  const s = performance.now();
  while (i < msgs.length && msgs[i].at <= now) {
    brain.handle(msgs[i].msg, msgs[i].at);
    i++;
  }
  for (const out of brain.tick(now)) {
    if (out.type === 'alert') {
      if (!first) first = out;
      last = out;
    }
  }
  ticks.push(performance.now() - s);
}
ticks.sort((a, b) => a - b);
const q = (p) => ticks[Math.min(ticks.length - 1, Math.floor(p * ticks.length))].toFixed(1);
console.log(`Replayed 100 s of network time in ${((Date.now() - t) / 1000).toFixed(1)} s of wall time`);
console.log(`Per 100 ms tick: median ${q(0.5)} ms, 99th percentile ${q(0.99)} ms, worst ${ticks[ticks.length - 1].toFixed(1)} ms`);
if (first) {
  console.log(`First alert ${first.issuedAt.toFixed(1)} s after origin, M${first.mw.toFixed(1)}; final M${last.mw.toFixed(1)} from ${last.nPhones.toLocaleString()} phones`);
}
console.log(`Memory: ${(process.memoryUsage().heapUsed / 1e6).toFixed(0)} MB heap`);
