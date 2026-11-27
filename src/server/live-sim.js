// A simulated earthquake played into the LIVE server, in real time.
//
// The phones are simulated exactly as in `firstwave run` (physics, sensors,
// noise, the real detector), then their messages are fed to the live brain
// at the moment they would really arrive. The map, the alerts and any real
// phones connected to the server see it exactly as they'd see a real
// earthquake — except that every simulated device id starts with "sim-".

import { Rng } from '../core/rng.js';
import { placePhones } from '../sim/population.js';
import { phoneSimContext, simulatePhone, RUN_DEFAULTS } from '../eval/run.js';

// Let the server (or the browser page) breathe between phones.
const yieldToEventLoop = () => new Promise((resolve) => (typeof setImmediate === 'function' ? setImmediate(resolve) : setTimeout(resolve, 0)));

export class LiveSimulation {
  constructor({ scenario, nPhones = 300, seed = 1, radiusKm = 250, t1 = 100 }) {
    this.scenario = scenario;
    this.nPhones = nPhones;
    this.seed = seed;
    this.radiusKm = radiusKm;
    this.o = { ...RUN_DEFAULTS, nPhones, radiusKm, t0: -40, t1 };
    this.phones = [];
    this.truths = new Map();
    this.messages = [];
    this.state = 'new';
    this.cancelled = false;
    this.timer = null;
  }

  info() {
    return {
      state: this.state,
      scenario: this.scenario,
      phones: this.nPhones,
      seed: this.seed,
      originMs: this.origin ? Math.round(this.origin * 1000) : null,
    };
  }

  /** Simulate every phone, yielding to the event loop so the server stays responsive. */
  async prepare(onProgress) {
    this.state = 'preparing';
    const rng = new Rng(this.seed);
    this.phones = placePhones({
      lat: this.scenario.lat,
      lon: this.scenario.lon,
      radiusKm: this.radiusKm,
      count: this.nPhones,
      rng: rng.fork('phones'),
      idPrefix: 'sim-',
    });
    const ctx = phoneSimContext(this.scenario, this.o, rng);
    const msgs = [];
    for (let i = 0; i < this.phones.length; i++) {
      if (this.cancelled) return false;
      const r = simulatePhone(ctx, this.phones[i]);
      if (r.truth) this.truths.set(this.phones[i].id, r.truth);
      for (const m of r.messages) msgs.push(m);
      if (i % 4 === 3 || i === this.phones.length - 1) {
        onProgress?.(i + 1, this.phones.length);
        await yieldToEventLoop();
      }
    }
    msgs.sort((a, b) => a.at - b.at);
    this.messages = msgs;
    this.state = 'ready';
    return true;
  }

  /** Feed messages to the brain in real time, with the earthquake at originS (Unix s). */
  start(brain, originS, onDone) {
    this.state = 'running';
    this.origin = originS;
    let i = 0;
    const toLive = (msg) => (msg.type === 'trigger' || msg.type === 'amp' ? { ...msg, t: msg.t + originS } : msg);
    const deliver = () => {
      const simNow = Date.now() / 1000 - originS;
      while (i < this.messages.length && this.messages[i].at <= simNow) {
        const m = this.messages[i++];
        brain.handle(toLive(m.msg), originS + m.at);
      }
      if (i >= this.messages.length && simNow > this.o.t1) {
        this.stop();
        onDone?.();
      }
    };
    deliver();
    this.timer = setInterval(deliver, 50);
  }

  stop() {
    this.cancelled = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.state === 'running') this.state = 'finished';
  }
}
