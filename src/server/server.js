// The Firstwave server.
//
// One process, zero dependencies:
//   - receives heartbeats, triggers and amplitude updates from phones;
//   - runs the brain every 100 ms;
//   - streams alerts to phones and a live view to the map (server-sent events);
//   - serves the map, the phone client and the shared modules they import;
//   - can play a simulated earthquake into itself, in real time, for demos
//     and drills.

import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { Brain } from '../network/brain.js';
import { SseHub } from './sse.js';
import { serveStatic } from './static.js';
import { RateLimiter } from './ratelimit.js';
import { validateHeartbeat, validateTrigger, validateAmp, alertForWire } from '../shared/protocol.js';
import { SCENARIOS, DEFAULT_SCENARIO, getScenario, customScenario } from '../sim/scenarios.js';
import { LiveSimulation } from './live-sim.js';
import { deliverAlerts } from '../eval/run.js';
import { computeMetrics } from '../eval/metrics.js';
import { Rng } from '../core/rng.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAX_BODY = 4096;

const r4 = (x) => Math.round(x * 1e4) / 1e4;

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

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      // Small overflows are drained so the client gets a clean 413;
      // absurd ones are cut off.
      if (size > 64 * MAX_BODY) req.destroy();
      else if (size <= MAX_BODY) chunks.push(c);
    });
    req.on('end', () => {
      if (size > MAX_BODY) reject(Object.assign(new Error('body too large'), { status: 413 }));
      else resolveBody(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function json(res, status, body) {
  const s = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
}

export async function startServer({ port = 8080, host = '127.0.0.1', root = ROOT, tickMs = 100, log = console.log, quiet = false, allowSim = true, cert = null, key = null } = {}) {
  const brain = new Brain({ idPrefix: `ev${Date.now().toString(36)}-` });
  const dashboards = new SseHub();
  const phones = new SseHub();
  const ipLimiter = new RateLimiter({ rate: 20, burst: 60 });
  const deviceLimiter = new RateLimiter({ rate: 2, burst: 10 });
  const recent = [];
  let sim = null;
  let simOutputs = [];
  const started = Date.now();
  const nowS = () => Date.now() / 1000;

  const publish = (outputs) => {
    for (const o of outputs) {
      if (sim && sim.state === 'running') simOutputs.push(o);
      if (o.type === 'alert' || o.type === 'cancel') {
        const w = alertForWire(o);
        // An event detected only by simulated phones is a drill, and every
        // phone must show it as one.
        const ev = brain.events.get(o.eventId);
        if (ev && ev.devices.size && [...ev.devices].every((id) => id.startsWith('sim-'))) w.drill = true;
        recent.push(w);
        while (recent.length > 50) recent.shift();
        phones.send('alert', w);
        dashboards.send('alert', w);
        if (!quiet) log(`[${new Date().toISOString()}] ${o.type} ${o.eventId} v${o.version}${o.mw ? ` M${o.mw.toFixed(1)}` : ''}`);
      } else {
        dashboards.send('event', { ...o, at: Math.round(o.at * 1000), t0: o.t0 ? Math.round(o.t0 * 1000) : null });
      }
    }
  };

  const ticker = setInterval(() => publish(brain.tick(nowS())), tickMs);
  const snapper = setInterval(() => {
    if (dashboards.size) dashboards.send('snapshot', snapshotForWire(brain.snapshot(nowS()), nowS() - 600));
  }, 1000);

  function finishSim(s) {
    const origin = s.origin;
    const toSim = (o) => ({ ...o, issuedAt: o.issuedAt - origin, t0: o.t0 !== undefined ? o.t0 - origin : undefined });
    const alerts = simOutputs.filter((o) => o.type === 'alert').map(toSim);
    const cancels = simOutputs.filter((o) => o.type === 'cancel').map(toSim);
    const receipts = deliverAlerts(alerts, cancels, s.phones, s.o, new Rng(s.seed + 1));
    const metrics = computeMetrics({ scenario: s.scenario, phones: s.phones, truths: s.truths, alerts, cancels, receipts });
    dashboards.send('sim', { ...s.info(), state: 'finished', metrics: { ...metrics, bins: metrics.bins } });
    setTimeout(() => brain.removeDevices((id) => id.startsWith('sim-')), 60_000).unref?.();
  }

  async function startSim(body) {
    if (sim && (sim.state === 'preparing' || sim.state === 'running')) return { status: 409, body: { error: 'a simulation is already running' } };
    let scenario;
    try {
      scenario = body.scenario === 'custom' ? customScenario(body) : getScenario(String(body.scenario || DEFAULT_SCENARIO));
    } catch (e) {
      return { status: 400, body: { error: e.message } };
    }
    const nPhones = Math.max(20, Math.min(2000, Math.round(Number(body.phones) || 300)));
    brain.removeDevices((id) => id.startsWith('sim-'));
    sim = new LiveSimulation({ scenario, nPhones, seed: Math.round(Number(body.seed) || Math.random() * 1e6) });
    simOutputs = [];
    const s = sim;
    dashboards.send('sim', s.info());
    (async () => {
      const ok = await s.prepare((done, total) => dashboards.send('sim-progress', { done, total }));
      if (!ok) return;
      // Everything before the last few seconds (phones registering an hour
      // ago, settling, arming) is delivered at once with its own timestamps;
      // the earthquake itself starts 8 seconds from now and plays in real time.
      const origin = nowS() + 8;
      s.start(brain, origin, () => finishSim(s));
      dashboards.send('sim', s.info());
    })().catch((e) => log(e));
    return { status: 202, body: s.info() };
  }

  async function api(req, res, url) {
    const ip = req.socket.remoteAddress || 'unknown';
    if (!ipLimiter.take(ip)) return json(res, 429, { error: 'too many requests' });
    const route = `${req.method} ${url.pathname}`;
    switch (route) {
      case 'GET /api/time':
        return json(res, 200, { now: Date.now() });
      case 'GET /api/status': {
        const snap = brain.snapshot(nowS());
        return json(res, 200, { devices: snap.devices, armed: snap.armed, listeners: { maps: dashboards.size, phones: phones.size }, uptimeS: Math.round((Date.now() - started) / 1000), sim: sim ? sim.info() : null });
      }
      case 'GET /api/scenarios':
        return json(res, 200, SCENARIOS);
      case 'GET /api/stream':
        return dashboards.add(req, res, (send) => {
          send('hello', { serverTime: Date.now(), alerts: recent, sim: sim ? sim.info() : null });
          send('snapshot', snapshotForWire(brain.snapshot(nowS()), nowS() - 600));
        });
      case 'GET /api/alerts':
        return phones.add(req, res, (send) => {
          const fresh = recent.filter((a) => Date.now() - a.issuedAt < 120_000);
          for (const a of fresh) send('alert', a);
        });
      case 'POST /api/hb':
      case 'POST /api/trigger':
      case 'POST /api/amp': {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          return json(res, e.status || 400, { error: e.status ? e.message : 'invalid JSON' });
        }
        const kind = url.pathname.slice(5);
        const v = kind === 'hb' ? validateHeartbeat(body) : kind === 'trigger' ? validateTrigger(body, Date.now()) : validateAmp(body, Date.now());
        if (!v.ok) return json(res, 400, { error: v.error });
        if (v.msg.id.startsWith('sim-')) return json(res, 400, { error: 'reserved id' });
        if (!deviceLimiter.take(v.msg.id)) return json(res, 429, { error: 'too many messages from this device' });
        brain.handle(v.msg, nowS());
        res.writeHead(204);
        return res.end();
      }
      case 'POST /api/sim': {
        if (!allowSim) return json(res, 403, { error: 'simulations are disabled on this server' });
        let body = {};
        try {
          body = JSON.parse((await readBody(req)) || '{}');
        } catch {
          return json(res, 400, { error: 'invalid JSON' });
        }
        const r = await startSim(body);
        return json(res, r.status, r.body);
      }
      case 'POST /api/sim/stop':
        if (!allowSim) return json(res, 403, { error: 'simulations are disabled on this server' });
        if (sim) sim.stop();
        brain.removeDevices((id) => id.startsWith('sim-'));
        dashboards.send('sim', sim ? { ...sim.info(), state: 'stopped' } : { state: 'none' });
        return json(res, 200, { ok: true });
      default:
        return json(res, 404, { error: 'not found' });
    }
  }

  // Phones only hand motion data to pages served over https (or localhost),
  // so pass a certificate to test with a real phone on your network.
  const tls = cert && key ? { cert: readFileSync(cert), key: readFileSync(key) } : null;
  const handler = async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'accelerometer=(self), geolocation=(self)');
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      return await serveStatic(req, res, url.pathname, root);
    } catch (e) {
      log(e);
      if (!res.headersSent) json(res, 500, { error: 'internal error' });
    }
  };
  const server = tls ? createTlsServer(tls, handler) : createServer(handler);

  await new Promise((r) => server.listen(port, host, r));
  const addr = server.address();
  if (!quiet) {
    const scheme = tls ? 'https' : 'http';
    log(`Firstwave is listening on ${scheme}://${host}:${addr.port}`);
    log(`  map:   ${scheme}://${host}:${addr.port}/`);
    log(`  phone: ${scheme}://${host}:${addr.port}/phone`);
    if (!allowSim) log('  simulations are disabled');
  }

  return {
    server,
    brain,
    port: addr.port,
    close: () =>
      new Promise((r) => {
        clearInterval(ticker);
        clearInterval(snapper);
        if (sim) sim.stop();
        dashboards.close();
        phones.close();
        server.close(r);
      }),
  };
}
