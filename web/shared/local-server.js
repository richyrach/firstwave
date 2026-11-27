// A Firstwave server that runs entirely inside this browser tab.
//
// The online demo has no backend, so this plays the server's part: the
// same brain, the same simulated phones (physics, sensors, noise, the real
// detector), the same stream of snapshots and alerts the real server sends.
// It looks like an EventSource to the map, so the map can't tell the
// difference.

import { Brain } from '../../src/network/brain.js';
import { SCENARIOS, DEFAULT_SCENARIO, getScenario, customScenario } from '../../src/sim/scenarios.js';
import { LiveSimulation } from '../../src/server/live-sim.js';
import { alertForWire, snapshotForWire } from '../../src/shared/protocol.js';
import { deliverAlerts } from '../../src/eval/run.js';
import { computeMetrics } from '../../src/eval/metrics.js';
import { Rng } from '../../src/core/rng.js';

export class LocalServer {
  constructor({ tickMs = 100 } = {}) {
    this.brain = new Brain({ idPrefix: `demo${Date.now().toString(36)}-` });
    this.listeners = new Map();
    this.sim = null;
    this.simOutputs = [];
    const nowS = () => Date.now() / 1000;
    setTimeout(() => {
      this.emit('hello', { serverTime: Date.now(), alerts: [], sim: null });
      this.snapshot();
    }, 0);
    setInterval(() => this.publish(this.brain.tick(nowS())), tickMs);
    setInterval(() => this.snapshot(), 1000);
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  emit(type, payload) {
    const event = { data: JSON.stringify(payload) };
    for (const fn of this.listeners.get(type) || []) fn(event);
  }

  snapshot() {
    const now = Date.now() / 1000;
    this.emit('snapshot', snapshotForWire(this.brain.snapshot(now), now - 600));
  }

  publish(outputs) {
    for (const o of outputs) {
      if (this.sim && this.sim.state === 'running') this.simOutputs.push(o);
      if (o.type === 'alert' || o.type === 'cancel') {
        const w = alertForWire(o);
        w.drill = true; // everything in the demo is simulated
        this.emit('alert', w);
      } else {
        this.emit('event', { ...o, at: Math.round(o.at * 1000), t0: o.t0 ? Math.round(o.t0 * 1000) : null });
      }
    }
  }

  scenarios() {
    return SCENARIOS;
  }

  /** Same contract as POST /api/sim on the real server. */
  async startSim(body) {
    if (this.sim && (this.sim.state === 'preparing' || this.sim.state === 'running')) return { ok: false, error: 'A simulation is already running.' };
    let scenario;
    try {
      scenario = body.scenario === 'custom' ? customScenario(body) : getScenario(String(body.scenario || DEFAULT_SCENARIO));
    } catch (e) {
      return { ok: false, error: e.message };
    }
    const nPhones = Math.max(20, Math.min(1000, Math.round(Number(body.phones) || 200)));
    this.brain.removeDevices((id) => id.startsWith('sim-'));
    const s = new LiveSimulation({ scenario, nPhones, seed: Math.round(Math.random() * 1e6) });
    this.sim = s;
    this.simOutputs = [];
    this.emit('sim', s.info());
    const progress = (done, total) => this.emit('sim-progress', { done, total });
    let ok;
    try {
      ok = await this.prepareInWorker(s, progress);
    } catch {
      ok = await s.prepare(progress); // no module workers: do it here
    }
    if (!ok) return { ok: false, error: 'Stopped.' };
    s.start(this.brain, Date.now() / 1000 + 8, () => this.finish(s));
    this.emit('sim', s.info());
    return { ok: true };
  }

  /** Run the heavy part (every phone's physics and detector) in a worker. */
  prepareInWorker(s, progress) {
    return new Promise((resolve, reject) => {
      const w = new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' });
      s.state = 'preparing';
      w.onmessage = (e) => {
        if (e.data.type === 'progress') progress(e.data.done, e.data.total);
        else if (e.data.type === 'done') {
          s.phones = e.data.phones;
          s.truths = new Map(e.data.truths);
          s.messages = e.data.messages;
          s.state = 'ready';
          w.terminate();
          resolve(true);
        }
      };
      w.onerror = (err) => {
        w.terminate();
        reject(err);
      };
      w.postMessage({ scenario: s.scenario, nPhones: s.nPhones, seed: s.seed });
    });
  }

  finish(s) {
    const origin = s.origin;
    const toSim = (o) => ({ ...o, issuedAt: o.issuedAt - origin, t0: o.t0 !== undefined ? o.t0 - origin : undefined });
    const alerts = this.simOutputs.filter((o) => o.type === 'alert').map(toSim);
    const cancels = this.simOutputs.filter((o) => o.type === 'cancel').map(toSim);
    const receipts = deliverAlerts(alerts, cancels, s.phones, s.o, new Rng(s.seed + 1));
    const metrics = computeMetrics({ scenario: s.scenario, phones: s.phones, truths: s.truths, alerts, cancels, receipts });
    this.emit('sim', { ...s.info(), state: 'finished', metrics });
  }
}
