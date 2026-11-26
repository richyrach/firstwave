// Everyday motion that is NOT an earthquake.
//
// A phone on a table feels footsteps, doors slamming, someone tapping the
// screen, trucks going past, a washing machine, and being picked up. These
// cause almost all false triggers in phone-based detection, so the
// simulator has to produce plenty of them, with realistic shapes.

/** Average events per hour for a phone in each kind of environment. */
export const PROFILES = Object.freeze({
  night: { footsteps: 0.5, door: 0.2, tap: 0.3, vehicle: 1, machine: 0.2, handling: 0.3 },
  day: { footsteps: 8, door: 3, tap: 6, vehicle: 6, machine: 1, handling: 1.5 },
  busy: { footsteps: 20, door: 8, tap: 12, vehicle: 20, machine: 2, handling: 3 },
});

export const DISTURBANCE_TYPES = Object.freeze(['footsteps', 'door', 'tap', 'vehicle', 'machine', 'handling']);

/** Draw a schedule of disturbances between t0 and t1 (seconds). */
export function planDisturbances(rng, t0, t1, profile = 'day', rateMultiplier = 1) {
  const rates = typeof profile === 'string' ? PROFILES[profile] : profile;
  const hours = (t1 - t0) / 3600;
  const events = [];
  for (const type of DISTURBANCE_TYPES) {
    const k = rng.poisson((rates[type] || 0) * hours * rateMultiplier);
    for (let i = 0; i < k; i++) events.push(makeEvent(type, rng.uniform(t0, t1), rng));
  }
  return events.sort((a, b) => a.start - b.start);
}

/** Build one disturbance with random but plausible parameters. */
export function makeEvent(type, start, rng) {
  switch (type) {
    case 'footsteps': {
      const steps = rng.int(5, 25);
      const interval = rng.normal(0.55, 0.05);
      return {
        type,
        start,
        duration: steps * interval + 0.3,
        steps,
        interval,
        amp: Math.min(0.4, rng.lognormal(0.03, 0.7)),
        freq: rng.uniform(8, 25),
        decay: rng.uniform(0.03, 0.12),
        horizontal: rng.uniform(0.1, 0.5),
      };
    }
    case 'door':
      return {
        type,
        start,
        duration: 1.5,
        amp: Math.min(1.5, rng.lognormal(0.08, 0.8)),
        freq: rng.uniform(5, 20),
        decay: rng.uniform(0.1, 0.4),
        horizontal: rng.uniform(0.3, 1),
      };
    case 'tap':
      return {
        type,
        start,
        duration: 0.3,
        amp: Math.min(4, rng.lognormal(0.5, 0.8)),
        freq: rng.uniform(20, 45),
        decay: rng.uniform(0.01, 0.03),
        horizontal: rng.uniform(0.05, 0.3),
      };
    case 'vehicle':
      return {
        type,
        start,
        duration: rng.uniform(4, 20),
        amp: Math.min(0.2, rng.lognormal(0.01, 0.6)),
        tones: Array.from({ length: 4 }, () => ({ f: rng.uniform(3, 15), phase: rng.uniform(0, 2 * Math.PI), w: rng.uniform(0.5, 1) })),
      };
    case 'machine':
      return {
        type,
        start,
        duration: rng.uniform(60, 600),
        amp: Math.min(0.1, rng.lognormal(0.01, 0.5)),
        freq: rng.uniform(10, 25),
        phase: rng.uniform(0, 2 * Math.PI),
      };
    case 'handling': {
      const ax = rng.uniform(0, 2 * Math.PI);
      return {
        type,
        start,
        duration: rng.uniform(1, 6),
        amp: rng.uniform(0.5, 3),
        tones: Array.from({ length: 3 }, () => ({ f: rng.uniform(0.5, 3), phase: rng.uniform(0, 2 * Math.PI), w: rng.uniform(0.5, 1) })),
        axis: [Math.cos(ax), Math.sin(ax), 0],
        angle: (rng.uniform(20, 90) * Math.PI) / 180,
      };
    }
    default:
      throw new RangeError(`Unknown disturbance ${type}`);
  }
}

function dampedSine(t, amp, f, decay) {
  return t < 0 ? 0 : amp * Math.exp(-t / decay) * Math.sin(2 * Math.PI * f * t);
}

/**
 * Render disturbances into world-frame acceleration arrays on a regular grid.
 * Returns { e, n, z, dt, t0, rotations } ready for renderPhone().
 */
export function renderDisturbances(events, { t0, t1, dt = 0.01, rng }) {
  const count = Math.max(0, Math.round((t1 - t0) / dt));
  const e = new Float64Array(count);
  const n = new Float64Array(count);
  const z = new Float64Array(count);
  const rotations = [];
  for (const ev of events) {
    const dir = rng.uniform(0, 2 * Math.PI);
    const he = Math.cos(dir);
    const hn = Math.sin(dir);
    const i0 = Math.max(0, Math.floor((ev.start - t0) / dt));
    const i1 = Math.min(count, Math.ceil((ev.start + ev.duration - t0) / dt) + 1);
    for (let i = i0; i < i1; i++) {
      const tt = t0 + i * dt - ev.start;
      if (tt < 0) continue;
      let vz = 0;
      let vh = 0;
      let ve = 0;
      let vn = 0;
      switch (ev.type) {
        case 'footsteps': {
          for (let s = 0; s < ev.steps; s++) {
            const ts = tt - s * ev.interval;
            if (ts >= 0 && ts < 0.6) vz += dampedSine(ts, ev.amp, ev.freq, ev.decay);
          }
          vh = vz * ev.horizontal;
          break;
        }
        case 'door':
        case 'tap':
          vz = dampedSine(tt, ev.amp, ev.freq, ev.decay);
          vh = vz * ev.horizontal;
          break;
        case 'vehicle': {
          const env = Math.sin((Math.PI * tt) / ev.duration) ** 2;
          let sumE = 0;
          let sumN = 0;
          let sumZ = 0;
          for (const tone of ev.tones) {
            const s = Math.sin(2 * Math.PI * tone.f * tt + tone.phase) * tone.w;
            sumZ += s;
            sumE += Math.sin(2 * Math.PI * tone.f * tt + tone.phase * 1.7) * tone.w;
            sumN += Math.sin(2 * Math.PI * tone.f * tt + tone.phase * 2.3) * tone.w;
          }
          vz = (ev.amp * env * sumZ) / 2;
          ve = (ev.amp * env * sumE) / 3;
          vn = (ev.amp * env * sumN) / 3;
          break;
        }
        case 'machine': {
          const ramp = Math.min(1, tt / 2, (ev.duration - tt) / 2);
          const s = Math.sin(2 * Math.PI * ev.freq * tt + ev.phase) + 0.3 * Math.sin(4 * Math.PI * ev.freq * tt);
          vz = ev.amp * Math.max(0, ramp) * s;
          vh = vz * 0.5;
          break;
        }
        case 'handling': {
          const env = Math.sin((Math.PI * tt) / ev.duration);
          let s1 = 0;
          let s2 = 0;
          let s3 = 0;
          for (const tone of ev.tones) {
            s1 += Math.sin(2 * Math.PI * tone.f * tt + tone.phase) * tone.w;
            s2 += Math.cos(2 * Math.PI * tone.f * tt + tone.phase) * tone.w;
            s3 += Math.sin(2 * Math.PI * tone.f * 1.3 * tt + tone.phase) * tone.w;
          }
          ve = ev.amp * env * s1 * 0.5;
          vn = ev.amp * env * s2 * 0.5;
          vz = ev.amp * env * s3 * 0.5;
          break;
        }
        default:
          break;
      }
      e[i] += ve + vh * he;
      n[i] += vn + vh * hn;
      z[i] += vz;
    }
    if (ev.type === 'handling') rotations.push({ start: ev.start, end: ev.start + ev.duration, axis: ev.axis, angle: ev.angle });
  }
  return { e, n, z, dt, t0, rotations };
}
