// The server brain: from a stream of phone messages to earthquake alerts.
//
// Every phone sends heartbeats (where it is, whether it's armed), triggers
// (when its detector thinks a P-wave arrived) and amplitude updates. The
// brain keeps a live picture of which phones are listening, and on every
// tick:
//
//   1. NUCLEATE — looks for a cluster of new triggers that could come from
//      one earthquake: close together, and in a time order consistent with a
//      wave spreading out at seismic speed.
//   2. LOCATE   — grid-searches the epicentre, depth and origin time.
//   3. SIZE     — turns each phone's reported peak into a magnitude estimate
//      and takes a robust weighted median.
//   4. JUDGE    — declares an earthquake only if enough independent,
//      established phones agree, spread over several places, and a fair
//      share of the armed phones closest to the epicentre actually felt it.
//   5. ALERT    — predicts shaking everywhere and issues an alert covering
//      the area expected to feel it; updates it as the estimate improves.
//   6. RETRACT  — cancels the alert if the phones that should be shaking by
//      now stay quiet (a false alarm, or an attack).
//
// All times are seconds. In simulation they're relative to the origin time;
// on the live server they're Unix seconds.

import { distanceKm, gridCell, centroid } from '../core/geo.js';
import { getTable, DEFAULT_MODEL } from '../earth/traveltime.js';
import { median, quantile } from '../core/stats.js';
import { gridLocate } from './locate.js';
import { bayesianMagnitude } from './magnitude.js';
import { DEFAULT_GROUND_MOTION } from './gmpe.js';
import { ALERT_TIERS } from '../shared/intensity.js';

export const BRAIN_DEFAULTS = Object.freeze({
  cellKm: 2,
  deviceTimeoutS: 1800,
  deviceRetainS: 30 * 86400,
  establishedAfterS: 3600,
  newDeviceWeight: 0.3,
  minP: 0.5,
  maxTriggersPerHour: 6,
  nucleationWindowS: 15,
  nucleationRadiusKm: 70,
  minTriggers: 5,
  minWeight: 3.5,
  minCells: 3,
  minSpreadKm: 3,
  minInnerFraction: 0.25,
  innerMinArmed: 8,
  innerMinKm: 10,
  minEstablished: 3,
  reportLatencyS: 2.6,
  maxRmsS: 1.3,
  assocTolS: 2.0,
  minMw: 4.0,
  reevaluateEveryS: 0.5,
  alertMagnitudeMargin: 0.2,
  alertDeltaMw: 0.2,
  alertDeltaKm: 5,
  alertDeltaRadius: 0.1,
  cancelAfterS: 8,
  cancelMinExpected: 15,
  cancelMaxRatio: 0.1,
  expectedTriggerPeak: 0.05,
  eventLifetimeS: 300,
  triggerMemoryS: 240,
  candidateTimeoutS: 20,
  codaS: 90,
  closeRadiusKm: 400,
  detectThreshold: 0.04,
  maxLocateObs: 60,
  settleAfterS: 30,
});

let eventCounter = 0;

export class Brain {
  constructor(options = {}) {
    this.o = { ...BRAIN_DEFAULTS, ...options };
    this.model = options.velocityModel || DEFAULT_MODEL;
    this.ttP = getTable('P', this.model);
    this.ttS = getTable('S', this.model);
    this.gm = options.groundMotion || DEFAULT_GROUND_MOTION;
    this.devices = new Map();
    this.cells = new Map();
    this.triggers = [];
    this.byKey = new Map();
    this.events = new Map();
    this.idPrefix = options.idPrefix || 'ev';
    this.log = [];
  }

  // ---- input -------------------------------------------------------------

  handle(msg, now) {
    switch (msg.type) {
      case 'hb':
        this.heartbeat(msg, now);
        return [];
      case 'trigger':
        this.trigger(msg, now);
        return [];
      case 'amp':
        this.amp(msg, now);
        return [];
      default:
        return [];
    }
  }

  heartbeat({ id, lat, lon, armed }, now) {
    let d = this.devices.get(id);
    const cell = gridCell(lat, lon, this.o.cellKm);
    if (!d) {
      d = { id, firstSeen: now, rep: 1, trig: [], armed: false, cellKey: null, lastTrigger: null };
      this.devices.set(id, d);
    }
    if (d.cellKey && (d.cellKey !== cell.key || !armed)) this.cells.get(d.cellKey)?.armed.delete(id);
    d.lat = lat;
    d.lon = lon;
    d.cellKey = cell.key;
    d.armed = Boolean(armed);
    d.lastSeen = now;
    let c = this.cells.get(cell.key);
    if (!c) {
      c = { key: cell.key, lat: cell.lat, lon: cell.lon, armed: new Set() };
      this.cells.set(cell.key, c);
    }
    if (d.armed) c.armed.add(id);
  }

  weightOf(d, now) {
    const recent = d.trig.filter((t) => t > now - 3600).length;
    if (recent > this.o.maxTriggersPerHour) return 0;
    const established = now - d.firstSeen >= this.o.establishedAfterS;
    return (established ? 1 : this.o.newDeviceWeight) * d.rep;
  }

  trigger(msg, now) {
    if (!(msg.p >= this.o.minP) || !Number.isFinite(msg.t)) return null;
    let d = this.devices.get(msg.id);
    if (!d) {
      this.heartbeat({ id: msg.id, lat: msg.lat, lon: msg.lon, armed: true }, now);
      d = this.devices.get(msg.id);
    }
    d.trig.push(now);
    if (d.trig.length > 50) d.trig = d.trig.filter((t) => t > now - 3600);
    const cell = gridCell(msg.lat, msg.lon, this.o.cellKm);
    const tr = {
      key: `${msg.id}@${msg.t.toFixed(3)}`,
      id: msg.id,
      lat: msg.lat,
      lon: msg.lon,
      cellKey: cell.key,
      t: msg.t,
      recv: now,
      p: msg.p,
      pga: msg.pga ?? 0,
      w: this.weightOf(d, now) * Math.min(1, msg.p),
      event: null,
      phase: null,
      amps: {},
    };
    if (this.byKey.has(tr.key)) return null;
    this.triggers.push(tr);
    this.byKey.set(tr.key, tr);
    d.lastTrigger = tr;
    this.associate(tr);
    return tr;
  }

  amp({ id, t, at, peak }, now) {
    const d = this.devices.get(id);
    const tr = d?.lastTrigger;
    if (!tr || Math.abs(tr.t - t) > 0.05) return;
    tr.amps[at] = peak;
    if (!(tr.lastAt >= at)) tr.lastAt = at;
    if (tr.event) {
      const ev = this.events.get(tr.event);
      if (ev) ev.dirty = true;
    }
    d.lastSeen = now;
  }

  // ---- association -------------------------------------------------------

  activeEvents() {
    return [...this.events.values()].filter((e) => e.state === 'candidate' || e.state === 'alerting');
  }

  residuals(ev, tr) {
    const d = distanceKm(ev.lat, ev.lon, tr.lat, tr.lon);
    return {
      d,
      rP: tr.t - (ev.t0 + this.ttP.time(d, ev.depthKm)),
      rS: tr.t - (ev.t0 + this.ttS.time(d, ev.depthKm)),
    };
  }

  associate(tr) {
    let best = null;
    for (const ev of this.activeEvents()) {
      const r = this.fit(ev, tr);
      if (r && (!best || r.score < best.score)) best = { ...r, ev };
    }
    if (best) this.attach(best.ev, tr, best.phase);
    return Boolean(best);
  }

  fit(ev, tr) {
    const { rP, rS } = this.residuals(ev, tr);
    const tol = this.o.assocTolS;
    if (Math.abs(rP) <= tol) return { phase: 'P', score: Math.abs(rP) };
    if (rS >= -tol && rS <= tol + 2) return { phase: 'S', score: Math.abs(rS) + 0.5 };
    // Late triggers while this event's waves are still passing (S coda,
    // surface waves): they belong to this earthquake and must not be allowed
    // to nucleate a phantom second one.
    if (ev.state !== 'candidate' && rP > tol && rS <= this.o.codaS) return { phase: 'C', score: 10 + rS };
    return null;
  }

  attach(ev, tr, phase) {
    tr.event = ev.id;
    tr.phase = phase;
    ev.triggers.add(tr.key);
    ev.devices.add(tr.id);
    ev.dirty = true;
  }

  detach(ev, tr) {
    ev.triggers.delete(tr.key);
    ev.devices.delete(tr.id);
    tr.event = null;
    tr.phase = null;
  }

  eventTriggers(ev, phase = null) {
    const out = [];
    for (const k of ev.triggers) {
      const tr = this.byKey.get(k);
      if (tr && (!phase || tr.phase === phase)) out.push(tr);
    }
    return out;
  }

  // ---- the tick ----------------------------------------------------------

  tick(now) {
    const out = [];
    this.expire(now);
    this.nucleate(now, out);
    for (const ev of this.activeEvents()) this.evaluate(ev, now, out);
    return out;
  }

  expire(now) {
    const keepEvents = new Set(this.activeEvents().map((e) => e.id));
    if (this.triggers.length && this.triggers[0].recv < now - this.o.triggerMemoryS) {
      this.triggers = this.triggers.filter((tr) => {
        const keep = tr.recv >= now - this.o.triggerMemoryS || (tr.event && keepEvents.has(tr.event));
        if (!keep) this.byKey.delete(tr.key);
        return keep;
      });
    }
    // A phone that goes quiet stops counting as armed, but keeps its history
    // (and the trust it has earned) for a long time: forgetting it would make
    // every returning phone look brand new. Checked every 10 s: with tens of
    // thousands of phones, every tick would be wasteful.
    if (this.lastDeviceSweep !== undefined && now - this.lastDeviceSweep < 10) return;
    this.lastDeviceSweep = now;
    for (const d of this.devices.values()) {
      const quiet = now - d.lastSeen;
      if (quiet > this.o.deviceTimeoutS && d.armed) {
        d.armed = false;
        if (d.cellKey) this.cells.get(d.cellKey)?.armed.delete(d.id);
      }
      if (quiet > this.o.deviceRetainS) this.devices.delete(d.id);
    }
  }

  nucleate(now, out) {
    const pool = this.triggers.filter((tr) => !tr.event && tr.w > 0 && tr.t >= now - this.o.nucleationWindowS && tr.t <= now + 1);
    if (pool.length < 3) return;
    pool.sort((a, b) => a.t - b.t);
    for (const seed of pool) {
      const members = pool.filter((tr) => {
        const d = distanceKm(seed.lat, seed.lon, tr.lat, tr.lon);
        return d <= this.o.nucleationRadiusKm && Math.abs(tr.t - seed.t) <= d / 5 + 2.5;
      });
      if (members.length < 3) continue;
      if (new Set(members.map((m) => m.cellKey)).size < 2) continue;
      const ev = this.createCandidate(members, now);
      if (ev) {
        out.push(this.summary(ev, 'event-new', now));
        return;
      }
    }
  }

  createCandidate(members, now) {
    members = [...members];
    const early = members.slice(0, Math.max(3, Math.ceil(members.length / 2)));
    const c = centroid(early);
    const subset = this.locationSubset(members);
    const loc = gridLocate(
      subset.map((m) => ({ lat: m.lat, lon: m.lon, t: m.t, w: Math.max(m.w, 0.05) })),
      { ttP: this.ttP, center: c, now, silent: this.silentCells(c, 160, now), radiusKm: 90, stepKm: 3 },
    );
    if (!loc || loc.nInliers < 3) return null;
    members = subset;
    const ev = {
      id: `${this.idPrefix}${++eventCounter}`,
      state: 'candidate',
      created: now,
      lat: loc.lat,
      lon: loc.lon,
      depthKm: loc.depthKm,
      t0: loc.t0,
      rmsS: loc.rmsS,
      mw: null,
      mwSigma: 1,
      triggers: new Set(),
      devices: new Set(),
      version: 0,
      alerts: [],
      lastEval: -Infinity,
      dirty: true,
      quality: null,
      history: [],
    };
    for (const i of loc.inliers) this.attach(ev, members[i], 'P');
    this.events.set(ev.id, ev);
    for (const tr of this.triggers) if (!tr.event && tr.t >= ev.t0 - 5) {
      const f = this.fit(ev, tr);
      if (f) this.attach(ev, tr, f.phase);
    }
    return ev;
  }

  /**
   * Armed cells near a point in which no phone has triggered since `since`
   * (default: the last 90 s). For an event, pass its origin time so phones
   * that triggered early in the event are never mistaken for silent ones.
   */
  silentCells(center, radiusKm, now, since = now - 90) {
    const triggered = new Set();
    for (const tr of this.triggers) if (tr.t >= since) triggered.add(tr.id);
    const out = [];
    for (const c of this.cells.values()) {
      if (!c.armed.size) continue;
      if (distanceKm(center.lat, center.lon, c.lat, c.lon) > radiusKm) continue;
      let any = false;
      for (const id of c.armed) if (triggered.has(id)) { any = true; break; }
      if (!any) out.push({ lat: c.lat, lon: c.lon, n: c.armed.size });
    }
    return out;
  }

  evaluate(ev, now, out) {
    // Keep the event open until its waves have crossed the whole area phones
    // could report from, so late triggers are absorbed instead of seeding
    // phantom events.
    const aware = Math.max(ev.lastAlert?.radiusAwareKm ?? 0, this.o.closeRadiusKm);
    const passed = ev.t0 + this.ttS.time(aware, ev.depthKm) + 30;
    if (now - ev.t0 > this.o.eventLifetimeS || (ev.state === 'alerting' && now > passed)) {
      if (ev.state === 'alerting') this.reward(ev);
      ev.state = 'closed';
      out.push(this.summary(ev, 'event-closed', now));
      return;
    }
    if (now - ev.lastEval < this.o.reevaluateEveryS) return;
    if (!ev.dirty && now - ev.lastEval < 2) return;
    ev.lastEval = now;
    ev.dirty = false;

    // Pick up triggers that fit now that the estimate has improved.
    for (const tr of this.triggers) {
      if (tr.event || tr.t < ev.t0 - 5) continue;
      const f = this.fit(ev, tr);
      if (f) this.attach(ev, tr, f.phase);
    }

    // Relocate with the P-wave triggers: the earliest ones (closest to the
    // source, most informative) plus an even spread of the rest.
    const ptr = this.cachedLocationSubset(ev);
    const settled = now - ev.t0 > this.o.settleAfterS && ev.relocations > 4;
    if (ptr.length >= 3 && !(settled && now - (ev.lastRelocation ?? -Infinity) < 5)) {
      ev.relocations = (ev.relocations || 0) + 1;
      ev.lastRelocation = now;
      const loc = gridLocate(
        ptr.map((m) => ({ lat: m.lat, lon: m.lon, t: m.t, w: Math.max(m.w, 0.05) })),
        {
          ttP: this.ttP,
          center: { lat: ev.lat, lon: ev.lon },
          now,
          silent: this.silentCells(ev, 160, now, ev.t0 - 10),
          radiusKm: ev.state === 'candidate' ? 60 : 30,
          stepKm: 2,
          depths: [Math.max(2, ev.depthKm - 6), ev.depthKm, Math.min(34, ev.depthKm + 6)],
        },
      );
      if (loc && loc.nInliers >= 3) {
        ev.lat = loc.lat;
        ev.lon = loc.lon;
        ev.depthKm = loc.depthKm;
        ev.t0 = loc.t0;
        ev.rmsS = loc.rmsS;
      }
    }
    // Re-check every associated trigger, but only if the estimate moved.
    const moved = !ev.checkedAt || distanceKm(ev.lat, ev.lon, ev.checkedAt.lat, ev.checkedAt.lon) > 1 || Math.abs(ev.t0 - ev.checkedAt.t0) > 0.2 || ev.depthKm !== ev.checkedAt.depthKm;
    if (moved) {
      for (const tr of this.eventTriggers(ev)) {
        const f = this.fit(ev, tr);
        if (!f) this.detach(ev, tr);
        else tr.phase = f.phase;
      }
      ev.checkedAt = { lat: ev.lat, lon: ev.lon, t0: ev.t0, depthKm: ev.depthKm };
    }

    const mag = this.estimateMagnitude(ev, now);
    if (mag.n) {
      ev.mw = mag.mw;
      ev.mwSigma = mag.sigma;
      ev.mwHigh = mag.high;
    }
    // The quality checks decide whether to declare; once an alert is out
    // they're only for display, so refresh them occasionally.
    if (ev.state === 'candidate' || !ev.qualityAt || now - ev.qualityAt > 5) {
      ev.quality = this.quality(ev, now);
      ev.qualityAt = now;
    }
    ev.history.push({ at: now, lat: ev.lat, lon: ev.lon, depthKm: ev.depthKm, t0: ev.t0, mw: ev.mw, n: ev.triggers.size });

    if (ev.state === 'candidate') {
      if (ev.quality.ok && ev.mw !== null && ev.mw >= this.o.minMw) {
        ev.state = 'alerting';
        ev.declaredAt = now;
        out.push(this.issueAlert(ev, now));
      } else if (now - ev.created > this.o.candidateTimeoutS) {
        ev.state = 'dropped';
        for (const tr of this.eventTriggers(ev)) tr.event = 'dropped';
        out.push(this.summary(ev, 'event-dropped', now));
      }
      return;
    }

    if (now - ev.declaredAt >= this.o.cancelAfterS) {
      const exp = this.expectedTriggers(ev, now);
      if (exp.expected >= this.o.cancelMinExpected && exp.observed / exp.expected < this.o.cancelMaxRatio) {
        ev.state = 'cancelled';
        this.penalize(ev);
        out.push({ type: 'cancel', eventId: ev.id, version: ev.version + 1, issuedAt: now, reason: 'expected shaking was not observed', expected: exp.expected, observed: exp.observed });
        return;
      }
    }

    const next = this.alertParams(ev);
    const last = ev.lastAlert;
    if (
      Math.abs(next.mw - last.mw) >= this.o.alertDeltaMw ||
      distanceKm(next.lat, next.lon, last.lat, last.lon) >= this.o.alertDeltaKm ||
      next.radiusAwareKm > last.radiusAwareKm * (1 + this.o.alertDeltaRadius)
    ) {
      out.push(this.issueAlert(ev, now));
    }
  }

  cachedLocationSubset(ev) {
    let n = 0;
    for (const k of ev.triggers) if (this.byKey.get(k)?.phase === 'P') n++;
    const c = ev.locCache;
    if (c && n < c.n * 1.1 && n - c.n < 20) return c.subset.filter((tr) => tr.event === ev.id && tr.phase === 'P');
    const subset = this.locationSubset(this.eventTriggers(ev, 'P'));
    ev.locCache = { n, subset };
    return subset;
  }

  locationSubset(trs) {
    const max = this.o.maxLocateObs;
    if (trs.length <= max) return trs;
    const sorted = [...trs].sort((a, b) => a.t - b.t);
    const head = sorted.slice(0, Math.floor(max * 0.6));
    const rest = sorted.slice(head.length);
    const k = max - head.length;
    const picked = [];
    for (let i = 0; i < k; i++) picked.push(rest[Math.floor((i * rest.length) / k)]);
    return head.concat(picked);
  }

  estimateMagnitude(ev, now) {
    // One measurement per phone, matched to the wave it triggered on: its
    // latest amplitude update, or its trigger-window peak. Late "coda"
    // triggers measure the middle of the shaking, which no relation
    // describes, so they're left out.
    // A few hundred phones pin the level down; beyond that, an even sample
    // keeps a city-sized network fast.
    const all = this.eventTriggers(ev).filter((tr) => tr.phase === 'P' || tr.phase === 'S');
    const cap = 2 * (this.o.magnitude?.maxObservations ?? 300);
    const stride = all.length > cap ? all.length / cap : 1;
    const obs = [];
    for (let k = 0; k < all.length && obs.length < cap; k = stride === 1 ? k + 1 : Math.floor((obs.length + 1) * stride)) {
      const tr = all[k];
      const hypoKm = Math.hypot(distanceKm(ev.lat, ev.lon, tr.lat, tr.lon), ev.depthKm);
      if (tr.lastAt && this.gm.has(`${tr.phase}${tr.lastAt}`)) obs.push({ key: `${tr.phase}${tr.lastAt}`, value: tr.amps[tr.lastAt], hypoKm, w: tr.w });
      else if (this.gm.has(`${tr.phase}1.5`)) obs.push({ key: `${tr.phase}1.5`, value: Math.max(tr.pga, 1e-4), hypoKm, w: tr.w });
    }
    // Armed phones the wave has already passed that stayed quiet.
    const silent = [];
    for (const c of this.silentCells(ev, 300, now, ev.t0 - 10)) {
      const d = distanceKm(ev.lat, ev.lon, c.lat, c.lon);
      const sinceP = now - (ev.t0 + this.ttP.time(d, ev.depthKm));
      if (sinceP < 4) continue;
      const sinceS = now - (ev.t0 + this.ttS.time(d, ev.depthKm));
      silent.push({ key: sinceS >= 4 ? 'S1.5' : 'P1.5', threshold: this.o.detectThreshold, hypoKm: Math.hypot(d, ev.depthKm), n: Math.min(c.n, 3), d });
    }
    silent.sort((a, b) => a.d - b.d);
    const est = bayesianMagnitude(obs, this.gm, { ...this.o.magnitude, silent });
    if (!est) return { n: 0 };
    return { mw: est.mw, sigma: est.sigma, low: est.low, high: est.high, n: est.n };
  }

  quality(ev, now) {
    const ptr = this.eventTriggers(ev, 'P');
    const all = this.eventTriggers(ev);
    const weight = ptr.reduce((a, t) => a + t.w, 0);
    const cells = new Set(ptr.map((t) => t.cellKey)).size;
    let spread = 0;
    if (ptr.length > 1) {
      const c = centroid(ptr);
      for (const t of ptr) spread = Math.max(spread, 2 * distanceKm(c.lat, c.lon, t.lat, t.lon));
    }
    const dists = ptr.map((t) => distanceKm(ev.lat, ev.lon, t.lat, t.lon));
    const dInner = Math.max(this.o.innerMinKm, dists.length ? quantile(dists, 0.7) : 0);
    // Count only armed phones whose report should already have arrived —
    // phones the wave hasn't reached yet (or whose message is still in
    // flight) say nothing either way.
    let armed = 0;
    for (const c of this.cells.values()) {
      if (!c.armed.size) continue;
      const d = distanceKm(ev.lat, ev.lon, c.lat, c.lon);
      if (d > dInner) continue;
      if (ev.t0 + this.ttP.time(d, ev.depthKm) + this.o.reportLatencyS > now) continue;
      armed += c.armed.size;
    }
    // Weighted, so that a crowd of brand-new (possibly fake) devices counts
    // for much less than the established phones around it.
    let triggered = 0;
    for (const t of all) {
      const d = distanceKm(ev.lat, ev.lon, t.lat, t.lon);
      if (d <= dInner && ev.t0 + this.ttP.time(d, ev.depthKm) + this.o.reportLatencyS <= now) triggered += t.w;
    }
    const innerFraction = armed >= this.o.innerMinArmed ? Math.min(1, triggered / armed) : 1;
    let established = 0;
    for (const t of ptr) {
      const d = this.devices.get(t.id);
      if (d && t.recv - d.firstSeen >= this.o.establishedAfterS) established++;
    }
    const checks = {
      triggers: ptr.length >= this.o.minTriggers,
      established: established >= this.o.minEstablished,
      weight: weight >= this.o.minWeight,
      cells: cells >= this.o.minCells,
      spread: spread >= this.o.minSpreadKm,
      rms: ev.rmsS <= this.o.maxRmsS,
      inner: innerFraction >= this.o.minInnerFraction,
    };
    return { ok: Object.values(checks).every(Boolean), checks, established, nP: ptr.length, n: all.length, weight, cells, spreadKm: spread, innerFraction, armedInner: armed };
  }

  /** How many armed phones should have triggered by now, and how many did. */
  expectedTriggers(ev, now) {
    let expected = 0;
    let observed = 0;
    if (ev.mw === null) return { expected, observed };
    for (const c of this.cells.values()) {
      if (!c.armed.size) continue;
      const d = distanceKm(ev.lat, ev.lon, c.lat, c.lon);
      const R = Math.hypot(d, ev.depthKm);
      if (ev.t0 + this.ttP.time(d, ev.depthKm) > now - 3) continue;
      if (this.gm.median('P1.5', ev.mw, R) < this.o.expectedTriggerPeak) continue;
      expected += c.armed.size;
      // Weighted by trust, so fake devices can't keep a fake event alive.
      for (const id of c.armed) {
        if (!ev.devices.has(id)) continue;
        const d = this.devices.get(id);
        observed += d ? this.weightOf(d, now) : 0;
      }
    }
    return { expected, observed };
  }

  alertParams(ev) {
    // The estimate (median) stays honest; the alert covers the upper end of
    // its uncertainty, because warning too few people about a big earthquake
    // costs far more than warning a few too many. Early on the uncertainty
    // is wide and so is the alert; it tightens as phones report.
    //
    // Two tiers, two magnitudes: "be aware" uses the generous upper end, so
    // nobody who might feel it is left out; "take action" uses the confident
    // estimate, so people aren't sent under tables for weak shaking.
    const mwAction = ev.mw + this.o.alertMagnitudeMargin;
    const mwAlert = Math.max(mwAction, ev.mwHigh ?? ev.mw);
    return {
      lat: ev.lat,
      lon: ev.lon,
      depthKm: ev.depthKm,
      t0: ev.t0,
      mw: ev.mw,
      mwAlert,
      mwAction,
      radiusAwareKm: this.gm.radiusForMmi(mwAlert, ev.depthKm, ALERT_TIERS.aware),
      radiusActionKm: this.gm.radiusForMmi(mwAction, ev.depthKm, ALERT_TIERS.action),
    };
  }

  issueAlert(ev, now) {
    ev.version++;
    const msg = {
      type: 'alert',
      eventId: ev.id,
      version: ev.version,
      issuedAt: now,
      ...this.alertParams(ev),
      mwSigma: ev.mwSigma,
      nPhones: ev.devices.size,
      velocityModel: this.model.id,
    };
    ev.lastAlert = msg;
    ev.alerts.push(msg);
    return msg;
  }

  reward(ev) {
    for (const id of ev.devices) {
      const d = this.devices.get(id);
      if (d) d.rep = Math.min(1, d.rep + 0.05);
    }
  }

  penalize(ev) {
    for (const id of ev.devices) {
      const d = this.devices.get(id);
      if (d) d.rep = Math.max(0.2, d.rep - 0.3);
    }
  }

  /** Forget devices matching a predicate (e.g. the phones of a finished simulation). */
  removeDevices(predicate) {
    for (const d of [...this.devices.values()]) {
      if (!predicate(d.id)) continue;
      if (d.cellKey) this.cells.get(d.cellKey)?.armed.delete(d.id);
      this.devices.delete(d.id);
    }
  }

  // ---- views -------------------------------------------------------------

  summary(ev, type, now) {
    return {
      type,
      at: now,
      eventId: ev.id,
      state: ev.state,
      lat: ev.lat,
      lon: ev.lon,
      depthKm: ev.depthKm,
      t0: ev.t0,
      mw: ev.mw,
      nTriggers: ev.triggers.size,
    };
  }

  snapshot(now) {
    let armed = 0;
    for (const d of this.devices.values()) if (d.armed) armed++;
    return {
      now,
      devices: this.devices.size,
      armed,
      cells: [...this.cells.values()].filter((c) => c.armed.size).map((c) => ({ lat: c.lat, lon: c.lon, n: c.armed.size })),
      triggers: this.triggers.filter((t) => t.recv >= now - 120).map((t) => ({ lat: t.lat, lon: t.lon, t: t.t, event: t.event, phase: t.phase })),
      events: [...this.events.values()].map((e) => ({
        id: e.id,
        state: e.state,
        lat: e.lat,
        lon: e.lon,
        depthKm: e.depthKm,
        t0: e.t0,
        mw: e.mw,
        mwSigma: e.mwSigma,
        nTriggers: e.triggers.size,
        quality: e.quality,
        alert: e.lastAlert || null,
      })),
    };
  }
}
