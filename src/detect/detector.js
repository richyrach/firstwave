// The on-phone earthquake detector.
//
// Feeds on the raw accelerometer stream, one sample at a time, and:
//
//   1. tracks gravity, so it knows which way is up, however the phone lies;
//   2. arms only after the phone has been still for a while (a phone in a
//      pocket or a hand is useless as a seismometer);
//   3. disarms the moment the phone is picked up (gravity rotates);
//   4. watches for a sudden rise in energy (STA/LTA trigger);
//   5. finds the true onset (AIC picker), measures the first 1.5 s, and asks
//      a small neural network whether it looks like an earthquake;
//   6. if yes, reports a trigger, then sends peak-amplitude updates as the
//      shaking develops, which lets the server size the earthquake.
//
// The same class runs inside the simulator, in the browser phone client and
// (ported) in the Android app, so what is tested is what ships.

import { butterworthHighpass, butterworthLowpass, OnePoleLowpass, MovingAverage } from '../core/filters.js';
import { aicPick } from './picker.js';
import { extractFeatures } from './features.js';
import { FALLBACK_MODEL } from './classifier.js';

export const DETECTOR_DEFAULTS = Object.freeze({
  hpHz: 0.5,
  lpHz: 15,
  gravityTauS: 1.5,
  fastGravityTauS: 0.25,
  warmupS: 3,
  staS: 0.5,
  ltaS: 15,
  triggerRatio: 6,
  minTriggerAmp: 0.015,
  ltaFloor: 0.004,
  stillBlocks: 20,
  stillRms: 0.06,
  stillTiltDeg: 1.5,
  disarmTiltDeg: 4,
  pickBackS: 1.0,
  pickAheadS: 0.3,
  postS: 1.5,
  refractoryS: 30,
  rejectRefractoryS: 3,
  ampUpdatesS: [3, 6, 12, 20],
  bufferS: 6,
});

function angleDeg(a, b) {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return (Math.acos(Math.min(1, Math.max(-1, d))) * 180) / Math.PI;
}

function unit(v) {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

export class PhoneDetector {
  constructor({ fs, model = FALLBACK_MODEL, params = {}, trace = false } = {}) {
    if (!(fs > 0)) throw new RangeError('PhoneDetector needs a sample rate');
    // With trace on, the processed signals are kept for analysis tools.
    this.trace = trace ? { t: [], v: [], h: [], m: [] } : null;
    this.fs = fs;
    this.dt = 1 / fs;
    this.p = { ...DETECTOR_DEFAULTS, ...params };
    this.model = model;
    const lp = Math.min(this.p.lpHz, 0.4 * fs);
    this.hp = [0, 1, 2].map(() => butterworthHighpass(2, this.p.hpHz, fs));
    this.lp = [0, 1, 2].map(() => butterworthLowpass(2, lp, fs));
    this.grav = [0, 1, 2].map(() => new OnePoleLowpass(this.p.gravityTauS, fs));
    this.fastGrav = [0, 1, 2].map(() => new OnePoleLowpass(this.p.fastGravityTauS, fs));
    this.sta = new MovingAverage(this.p.staS * fs);
    this.lta = new MovingAverage(this.p.ltaS * fs);
    this.cap = Math.ceil(this.p.bufferS * fs);
    this.bt = new Float64Array(this.cap);
    this.bv = new Float64Array(this.cap);
    this.bh = new Float64Array(this.cap);
    this.bm = new Float64Array(this.cap);
    this.head = 0;
    this.n = 0;
    this.baseline = null;
    this.blockN = 0;
    this.blockSum2 = 0;
    this.blocks = [];
    this.armed = false;
    this.armRef = null;
    this.state = 'idle';
    this.trigN = -1;
    this.trigTime = null;
    this.noiseRms = 0;
    this.ltaFrozen = false;
    this.refractoryUntil = -Infinity;
    this.tracking = null;
    this.stats = { triggers: 0, rejected: 0, armedSamples: 0 };
  }

  /** Background noise level (m/s² rms) the detector currently sees. */
  get noiseLevel() {
    return Math.sqrt(this.lta.value);
  }

  /** Feed one sample. Returns the events it produced (usually none). */
  push(t, ax, ay, az) {
    const events = [];
    const raw = [ax, ay, az];
    if (!this.baseline) this.baseline = raw.slice();
    const g = raw.map((v, i) => this.grav[i].process(v));
    const gf = raw.map((v, i) => this.fastGrav[i].process(v));
    const u = unit(g);
    const d = raw.map((v, i) => this.lp[i].process(this.hp[i].process(v - this.baseline[i])));
    const vert = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
    const hmag = Math.hypot(d[0] - vert * u[0], d[1] - vert * u[1], d[2] - vert * u[2]);
    const mag = Math.hypot(d[0], d[1], d[2]);

    if (this.trace) {
      this.trace.t.push(t);
      this.trace.v.push(vert);
      this.trace.h.push(hmag);
      this.trace.m.push(mag);
    }
    const k = this.head;
    this.bt[k] = t;
    this.bv[k] = vert;
    this.bh[k] = hmag;
    this.bm[k] = mag;
    this.head = (k + 1) % this.cap;
    this.n++;

    const cf = mag * mag;
    const sta = this.sta.push(cf);
    const warm = this.n >= this.p.warmupS * this.fs;
    if (!this.ltaFrozen && warm) this.lta.push(cf);
    if (!warm) return events;

    // Stillness, measured in one-second blocks.
    this.blockSum2 += cf;
    this.blockN++;
    if (this.blockN >= this.fs) {
      this.blocks.push({ rms: Math.sqrt(this.blockSum2 / this.blockN), g: u });
      if (this.blocks.length > this.p.stillBlocks) this.blocks.shift();
      this.blockSum2 = 0;
      this.blockN = 0;
      if (
        !this.armed &&
        this.blocks.length === this.p.stillBlocks &&
        this.blocks.every((b) => b.rms < this.p.stillRms) &&
        angleDeg(this.blocks[0].g, u) < this.p.stillTiltDeg
      ) {
        this.armed = true;
        this.armRef = u;
        events.push({ type: 'armed', t });
      }
    }

    // Picked up or knocked over: gravity has rotated. Stop listening.
    if (this.armed && angleDeg(unit(gf), this.armRef) > this.p.disarmTiltDeg) {
      this.armed = false;
      this.blocks = [];
      events.push({ type: 'disarmed', t, reason: 'moved' });
      if (this.state === 'collecting') this.resetTrigger(t, 0);
    }
    if (this.armed) this.stats.armedSamples++;

    const lta = Math.max(this.lta.value, this.p.ltaFloor ** 2);
    const ratio = sta / lta;

    if (this.state === 'idle') {
      if (
        this.armed &&
        t >= this.refractoryUntil &&
        this.lta.full &&
        ratio >= this.p.triggerRatio &&
        Math.sqrt(sta) >= this.p.minTriggerAmp
      ) {
        this.state = 'collecting';
        this.trigN = this.n;
        this.trigTime = t;
        this.noiseRms = Math.sqrt(lta);
        this.ltaFrozen = true;
      }
    } else if (this.state === 'collecting') {
      if (this.n - this.trigN >= Math.ceil((this.p.pickAheadS + this.p.postS) * this.fs)) {
        const ev = this.evaluate();
        events.push(ev);
        if (ev.type === 'trigger') {
          this.stats.triggers++;
          this.state = 'tracking';
          this.tracking = { onset: ev.t, peak: ev.pga, peakV: ev.pgaV, peakH: ev.pgaH, next: 0 };
          this.refractoryUntil = ev.t + this.p.refractoryS;
        } else {
          this.stats.rejected++;
          this.resetTrigger(t, this.p.rejectRefractoryS);
        }
      }
    } else if (this.state === 'tracking') {
      const tr = this.tracking;
      if (mag > tr.peak) tr.peak = mag;
      if (Math.abs(vert) > tr.peakV) tr.peakV = Math.abs(vert);
      if (hmag > tr.peakH) tr.peakH = hmag;
      const due = this.p.ampUpdatesS[tr.next];
      if (due !== undefined && t - tr.onset >= due) {
        events.push({ type: 'amp', t: tr.onset, at: due, peak: tr.peak, peakV: tr.peakV, peakH: tr.peakH });
        tr.next++;
      }
      if (tr.next >= this.p.ampUpdatesS.length) {
        this.state = 'idle';
        this.ltaFrozen = false;
        this.tracking = null;
      }
    }
    return events;
  }

  resetTrigger(t, refractoryS) {
    this.state = 'idle';
    this.ltaFrozen = false;
    this.refractoryUntil = t + refractoryS;
  }

  /** The last `len` buffered samples, oldest first. */
  recent(len) {
    len = Math.min(len, this.n, this.cap);
    const out = { t: new Float64Array(len), v: new Float64Array(len), h: new Float64Array(len), m: new Float64Array(len) };
    for (let i = 0; i < len; i++) {
      const k = (this.head - len + i + this.cap) % this.cap;
      out.t[i] = this.bt[k];
      out.v[i] = this.bv[k];
      out.h[i] = this.bh[k];
      out.m[i] = this.bm[k];
    }
    return out;
  }

  evaluate() {
    const fs = this.fs;
    const since = this.n - this.trigN;
    const back = Math.ceil(this.p.pickBackS * fs);
    const len = Math.min(this.cap, since + back + 1);
    const w = this.recent(len);
    const iTrig = len - 1 - since;
    const onset = aicPick(w.v, Math.max(0, iTrig - back), Math.min(len, iTrig + Math.ceil(this.p.pickAheadS * fs)));
    const post = Math.ceil(this.p.postS * fs);
    const end = Math.min(len, onset + post);
    const win = { v: w.v.subarray(onset, end), h: w.h.subarray(onset, end), m: w.m.subarray(onset, end) };
    const features = extractFeatures(win, this.dt, this.noiseRms);
    const p = this.model.score(features);
    let pga = 0;
    let pgaV = 0;
    let pgaH = 0;
    for (let i = 0; i < win.m.length; i++) {
      if (win.m[i] > pga) pga = win.m[i];
      if (Math.abs(win.v[i]) > pgaV) pgaV = Math.abs(win.v[i]);
      if (win.h[i] > pgaH) pgaH = win.h[i];
    }
    return {
      type: p >= this.model.threshold ? 'trigger' : 'rejected',
      t: w.t[onset],
      triggeredAt: this.trigTime,
      p,
      pga,
      pgaV,
      pgaH,
      noise: this.noiseRms,
      features,
    };
  }
}

/** Run a detector over a whole recorded stream (used by the simulator and tests). */
export function runDetector(record, { model, params, trace = false } = {}) {
  const det = new PhoneDetector({ fs: record.fs, model, params, trace });
  const events = [];
  for (let i = 0; i < record.t.length; i++) {
    const ev = det.push(record.t[i], record.x[i], record.y[i], record.z[i]);
    for (const e of ev) {
      e.emittedAt = record.t[i];
      events.push(e);
    }
  }
  return { events, detector: det };
}
