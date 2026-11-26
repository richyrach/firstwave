import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { startServer } from '../src/server/server.js';
import { resolvePath } from '../src/server/static.js';
import { RateLimiter } from '../src/server/ratelimit.js';
import { validateHeartbeat, validateTrigger, validateAmp, alertForWire, alertFromWire, newDeviceId } from '../src/shared/protocol.js';

let srv;
let base;

before(async () => {
  srv = await startServer({ port: 0, quiet: true });
  base = `http://127.0.0.1:${srv.port}`;
});

after(async () => {
  await srv.close();
});

function post(path, body, raw = false) {
  return fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw ? body : JSON.stringify(body) });
}

test('simulations can be switched off for real deployments', async () => {
  const locked = await startServer({ port: 0, quiet: true, allowSim: false });
  const r = await fetch(`http://127.0.0.1:${locked.port}/api/sim`, { method: 'POST', body: '{}' });
  assert.equal(r.status, 403);
  await locked.close();
});

test('clock, status and scenarios', async () => {
  const t = await (await fetch(`${base}/api/time`)).json();
  assert.ok(Math.abs(t.now - Date.now()) < 2000);
  const s = await (await fetch(`${base}/api/status`)).json();
  assert.equal(typeof s.devices, 'number');
  const sc = await (await fetch(`${base}/api/scenarios`)).json();
  assert.ok(sc.length > 5 && sc.every((x) => x.id && x.mw));
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});

test('serves the map, the phone client and shared modules, and nothing else', async () => {
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<title>Firstwave<\/title>/);
  assert.equal((await fetch(`${base}/phone`)).status, 200);
  const mod = await fetch(`${base}/src/core/geo.js`);
  assert.equal(mod.status, 200);
  assert.match(mod.headers.get('content-type'), /javascript/);
  for (const bad of ['/package.json', '/src/../package.json', '/%2e%2e/package.json', '/web/../../etc/passwd', '/.git/config', '/src/core/geo.js%00.png']) {
    assert.equal((await fetch(`${base}${bad}`)).status, 404, bad);
  }
});

test('path resolution refuses traversal outside the allowed folders', () => {
  assert.equal(resolvePath('/r', '/../secret.js'), null);
  assert.equal(resolvePath('/r', '/src/%2e%2e/%2e%2e/x.js'), null);
  assert.equal(resolvePath('/r', '/bin/firstwave.js'), null);
  assert.equal(resolvePath('/r', '/src/x.exe'), null);
  assert.equal(resolvePath('/r', '/src/core/geo.js'), '/r/src/core/geo.js');
});

test('accepts valid phone messages and rejects bad ones', async () => {
  const id = 'test-device-001';
  assert.equal((await post('/api/hb', { id, lat: 35.7, lon: 51.4, armed: true })).status, 204);
  assert.equal((await post('/api/hb', { id, lat: 135.7, lon: 51.4, armed: true })).status, 400);
  assert.equal((await post('/api/hb', { id: 'x', lat: 35.7, lon: 51.4, armed: true })).status, 400);
  assert.equal((await post('/api/hb', '{not json', true)).status, 400);
  assert.equal((await post('/api/trigger', { id, lat: 35.7, lon: 51.4, t: Date.now(), p: 0.9, pga: 0.2 })).status, 204);
  assert.equal((await post('/api/trigger', { id, lat: 35.7, lon: 51.4, t: Date.now() - 3600_000, p: 0.9, pga: 0.2 })).status, 400);
  assert.equal((await post('/api/amp', { id, t: Date.now(), at: 7, peak: 0.3 })).status, 400);
  assert.equal((await post('/api/trigger', { id: 'sim-impostor', lat: 35.7, lon: 51.4, t: Date.now(), p: 0.9, pga: 0.2 })).status, 400);
  const big = await post('/api/hb', JSON.stringify({ id, lat: 1, lon: 1, armed: true, pad: 'x'.repeat(10000) }), true);
  assert.equal(big.status, 413);
  const status = await (await fetch(`${base}/api/status`)).json();
  assert.ok(status.devices >= 1);
});

test('a chatty device gets rate limited', async () => {
  const id = 'chatty-device-01';
  const codes = [];
  for (let i = 0; i < 25; i++) codes.push((await post('/api/hb', { id, lat: 35, lon: 51, armed: true })).status);
  assert.ok(codes.includes(429));
  assert.equal(codes[0], 204);
});

test('the live stream says hello first', async () => {
  const text = await new Promise((resolve, reject) => {
    const req = request(`${base}/api/stream`, (res) => {
      assert.match(res.headers['content-type'], /event-stream/);
      let buf = '';
      res.on('data', (c) => {
        buf += c;
        if (buf.includes('event: snapshot')) {
          req.destroy();
          resolve(buf);
        }
      });
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    req.end();
  });
  assert.match(text, /event: hello/);
  assert.match(text, /"serverTime"/);
});

test('protocol validation coarsens locations and checks ranges', () => {
  const hb = validateHeartbeat({ id: 'abcdef', lat: 35.71234, lon: 51.40987, armed: false });
  assert.ok(hb.ok);
  assert.notEqual(hb.msg.lat, 35.71234, 'location is coarsened');
  assert.ok(Math.abs(hb.msg.lat - 35.71234) < 0.01);
  const now = Date.now();
  assert.ok(validateTrigger({ id: 'abcdef', lat: 1, lon: 1, t: now, p: 0.5, pga: 1 }, now).ok);
  assert.equal(validateTrigger({ id: 'abcdef', lat: 1, lon: 1, t: now, p: 1.5, pga: 1 }, now).ok, false);
  assert.equal(validateTrigger({ id: 'abcdef', lat: 1, lon: 1, t: now, p: 0.5, pga: -1 }, now).ok, false);
  assert.equal(validateTrigger(null, now).ok, false);
  assert.ok(validateAmp({ id: 'abcdef', t: now, at: 6, peak: 0.5 }, now).ok);
  assert.equal(validateAmp({ id: 'abcdef', t: now, at: 6, peak: 900 }, now).ok, false);
  assert.match(newDeviceId(), /^ph-[a-z0-9]{16}$/);
  const wire = alertForWire({ type: 'alert', eventId: 'e', version: 2, issuedAt: 10, lat: 1, lon: 2, depthKm: 9, t0: 5, mw: 6.04, mwAlert: 6.24, radiusAwareKm: 100.4, radiusActionKm: 50.6, nPhones: 9 });
  assert.equal(wire.issuedAt, 10000);
  assert.equal(wire.mw, 6);
  assert.equal(alertFromWire(wire).t0, 5);
  assert.equal(alertForWire({ type: 'cancel', eventId: 'e', version: 3, issuedAt: 1, reason: 'r' }).reason, 'r');
});

test('rate limiter refills over time', () => {
  let t = 0;
  const rl = new RateLimiter({ rate: 1, burst: 2, now: () => t });
  assert.ok(rl.take('a'));
  assert.ok(rl.take('a'));
  assert.ok(!rl.take('a'));
  t += 1000;
  assert.ok(rl.take('a'));
  assert.ok(rl.take('b'));
  t += 20 * 60 * 1000;
  rl.sweep(t);
  assert.equal(rl.buckets.size, 0);
});
