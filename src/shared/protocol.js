// The phone ↔ server protocol.
//
// Phones send three kinds of message, as small JSON objects:
//
//   hb       { type, id, lat, lon, armed }            "here I am, listening or not"
//   trigger  { type, id, lat, lon, t, p, pga }        "a wave reached me at t"
//   amp      { type, id, t, at, peak }                "peak so far, `at` s after t"
//
// Times on the wire are Unix milliseconds. Locations are coarsened to about
// 1 km before they leave the phone, and again on the server. `id` is a random
// pseudonym the phone rotates; it is never tied to an account or a number.
//
// Everything a phone sends is validated here before the brain sees it: the
// server is on the open internet and must assume some clients are hostile.

import { gridCell } from '../core/geo.js';

export const PROTOCOL_VERSION = 1;
export const COARSE_KM = 1;
export const AMP_TIMES = Object.freeze([3, 6, 12, 20]);
const ID_RE = /^[A-Za-z0-9:_-]{6,64}$/;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

function fail(error) {
  return { ok: false, error };
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function coarse(lat, lon) {
  const c = gridCell(lat, lon, COARSE_KM);
  return { lat: c.lat, lon: c.lon };
}

function checkPosition(b) {
  if (!num(b.lat) || b.lat < -90 || b.lat > 90) return 'lat must be a number between -90 and 90';
  if (!num(b.lon) || b.lon < -180 || b.lon > 180) return 'lon must be a number between -180 and 180';
  return null;
}

function checkId(b) {
  if (typeof b.id !== 'string' || !ID_RE.test(b.id)) return 'id must be 6–64 letters, digits, ":", "_" or "-"';
  return null;
}

export function validateHeartbeat(b) {
  if (!b || typeof b !== 'object') return fail('body must be a JSON object');
  const e = checkId(b) || checkPosition(b);
  if (e) return fail(e);
  if (typeof b.armed !== 'boolean') return fail('armed must be true or false');
  return { ok: true, msg: { type: 'hb', id: b.id, ...coarse(b.lat, b.lon), armed: b.armed } };
}

export function validateTrigger(b, nowMs) {
  if (!b || typeof b !== 'object') return fail('body must be a JSON object');
  const e = checkId(b) || checkPosition(b);
  if (e) return fail(e);
  if (!num(b.t) || Math.abs(b.t - nowMs) > MAX_CLOCK_SKEW_MS) return fail('t must be a Unix time in ms close to now');
  if (!num(b.p) || b.p < 0 || b.p > 1) return fail('p must be between 0 and 1');
  if (!num(b.pga) || b.pga < 0 || b.pga > 200) return fail('pga must be between 0 and 200 m/s²');
  return { ok: true, msg: { type: 'trigger', id: b.id, ...coarse(b.lat, b.lon), t: b.t / 1000, p: b.p, pga: b.pga } };
}

export function validateAmp(b, nowMs) {
  if (!b || typeof b !== 'object') return fail('body must be a JSON object');
  const e = checkId(b);
  if (e) return fail(e);
  if (!num(b.t) || Math.abs(b.t - nowMs) > MAX_CLOCK_SKEW_MS) return fail('t must be a Unix time in ms close to now');
  if (!AMP_TIMES.includes(b.at)) return fail(`at must be one of ${AMP_TIMES.join(', ')}`);
  if (!num(b.peak) || b.peak < 0 || b.peak > 200) return fail('peak must be between 0 and 200 m/s²');
  return { ok: true, msg: { type: 'amp', id: b.id, t: b.t / 1000, at: b.at, peak: b.peak } };
}

/** Alert as broadcast to phones and the map (times in Unix ms). */
export function alertForWire(a) {
  return {
    v: PROTOCOL_VERSION,
    type: a.type,
    eventId: a.eventId,
    version: a.version,
    issuedAt: Math.round(a.issuedAt * 1000),
    ...(a.type === 'alert'
      ? {
          lat: a.lat,
          lon: a.lon,
          depthKm: a.depthKm,
          t0: Math.round(a.t0 * 1000),
          mw: Math.round(a.mw * 10) / 10,
          mwAlert: Math.round(a.mwAlert * 100) / 100,
          mwAction: Math.round((a.mwAction ?? a.mwAlert) * 100) / 100,
          radiusAwareKm: Math.round(a.radiusAwareKm),
          radiusActionKm: Math.round(a.radiusActionKm),
          nPhones: a.nPhones,
        }
      : { reason: a.reason }),
  };
}

/** Convert a wire alert (ms) back to the seconds the shared helpers use. */
export function alertFromWire(w) {
  return { ...w, issuedAt: w.issuedAt / 1000, t0: w.t0 / 1000 };
}

/** A random pseudonymous id. Phones should make a new one every day. */
export function newDeviceId(random = Math.random) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = 'ph-';
  for (let i = 0; i < 16; i++) s += chars[Math.floor(random() * chars.length)];
  return s;
}

const r4 = (x) => Math.round(x * 1e4) / 1e4;

/** The brain's state as streamed to the live map (times in Unix ms). */
export function snapshotForWire(s, sinceS) {
  return {
    now: Math.round(s.now * 1000),
    devices: s.devices,
    armed: s.armed,
    cells: s.cells.map((c) => [r4(c.lat), r4(c.lon), c.n]),
    triggers: s.triggers.map((t) => [r4(t.lat), r4(t.lon), Math.round(t.t * 1000), t.event, t.phase]),
    events: s.events
      .filter((e) => e.state !== 'dropped' && e.t0 > sinceS)
      .map((e) => ({
        id: e.id,
        state: e.state,
        lat: e.lat,
        lon: e.lon,
        depthKm: e.depthKm,
        t0: Math.round(e.t0 * 1000),
        mw: e.mw,
        mwSigma: e.mwSigma,
        nTriggers: e.nTriggers,
        quality: e.quality,
        alert: e.alert ? alertForWire(e.alert) : null,
      })),
  };
}
