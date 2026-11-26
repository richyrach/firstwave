// Things that try to fool the network.
//
// Independent random noise on each phone is the easy case: the server needs
// several phones in several places to agree, so one phone's bump never
// becomes an alert. The hard cases are correlated:
//
//   - regional noise: a heavy truck, a train or a construction blast shakes
//     every phone within a few hundred metres at nearly the same moment;
//   - attacks: someone registers fake devices and makes them report a fake
//     earthquake, with fake arrival times that look like a real wavefront.

import { distanceKm, destination } from '../core/geo.js';
import { makeEvent } from '../sim/noise.js';
import { getTable } from '../earth/traveltime.js';

/**
 * Plan regional disturbances. Returns Map(phoneId → [disturbance events]).
 * Ground vibration from such sources travels at a few hundred m/s, so
 * neighbouring phones feel it within a fraction of a second of each other.
 */
export function planRegionalNoise(phones, { count = 20, radiusKm = 0.5, t0, t1, rng }) {
  const perPhone = new Map();
  for (let k = 0; k < count; k++) {
    const centre = rng.pick(phones);
    const start = rng.uniform(t0 + 25, t1 - 15);
    const amp = Math.min(0.5, rng.lognormal(0.08, 0.6));
    const duration = rng.uniform(3, 10);
    for (const p of phones) {
      const d = distanceKm(centre.lat, centre.lon, p.lat, p.lon);
      if (d > radiusKm) continue;
      const ev = makeEvent('vehicle', start + d / 0.3 + rng.normal(0, 0.1), rng);
      ev.amp = amp * Math.exp(-d / radiusKm);
      ev.duration = duration;
      if (!perPhone.has(p.id)) perPhone.set(p.id, []);
      perPhone.get(p.id).push(ev);
    }
  }
  return perPhone;
}

/**
 * A coordinated spoofing attack: `devices` fake phones report a fake
 * earthquake at (lat, lon) with perfectly consistent P arrival times and
 * large amplitudes. `established: true` means the attacker registered the
 * devices hours in advance (the harder case).
 */
export function attackMessages({ devices = 60, lat, lon, radiusKm = 30, startS = 10, established = false, rng }) {
  const ttP = getTable('P');
  const msgs = [];
  for (let i = 0; i < devices; i++) {
    const pos = destination(lat, lon, rng.uniform(0, 360), radiusKm * Math.sqrt(rng.next()));
    const id = `fake${i}`;
    msgs.push({ at: established ? startS - 7200 : startS - 120, msg: { type: 'hb', id, lat: pos.lat, lon: pos.lon, armed: true } });
    const d = distanceKm(lat, lon, pos.lat, pos.lon);
    const t = startS + ttP.time(d, 10) + rng.normal(0, 0.15);
    msgs.push({ at: t + 1.8 + rng.lognormal(0.3, 0.5), msg: { type: 'trigger', id, lat: pos.lat, lon: pos.lon, t, p: 0.97, pga: 0.4 } });
    for (const at of [3, 6, 12, 20]) {
      msgs.push({ at: t + at + 0.3, msg: { type: 'amp', id, t, at, peak: 0.8 * Math.sqrt(at) } });
    }
  }
  return msgs.sort((a, b) => a.at - b.at);
}
