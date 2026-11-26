#!/usr/bin/env node
// Screenshot a page with a local headless Chrome, over the DevTools
// protocol, with no dependencies (Node's built-in WebSocket client).
//
//   node tools/screenshot.js <url> <out.png> [--width 1400] [--height 860]
//                            [--wait 4] [--dark] [--chrome /path/to/chrome]

import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = (name, d) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return d;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const [url, out] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && args[i - 1] !== '--dark'));
if (!url || !out) {
  console.error('usage: node tools/screenshot.js <url> <out.png> [--width 1400 --height 860 --wait 4 --dark]');
  process.exit(1);
}
const width = Number(flag('width', 1400));
const height = Number(flag('height', 860));
const waitS = Number(flag('wait', 4));
const dark = Boolean(flag('dark', false));
const chrome = flag('chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');

const profile = mkdtempSync(join(tmpdir(), 'fw-shot-'));
const proc = spawn(chrome, [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=${profile}`,
  `--window-size=${width},${height}`,
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  'about:blank',
]);

const wsUrl = await new Promise((resolve, reject) => {
  let buf = '';
  proc.stderr.on('data', (c) => {
    buf += c;
    const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
    if (m) resolve(m[1]);
  });
  proc.on('exit', () => reject(new Error(`Chrome exited: ${buf.slice(-400)}`)));
  setTimeout(() => reject(new Error('Chrome did not start')), 20000);
});

const port = new URL(wsUrl).port;
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: n, method, params }));
  });

try {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 600 });
  if (dark) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await send('Page.enable');
  await send('Page.navigate', { url });
  await new Promise((r) => setTimeout(r, waitS * 1000));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(`Saved ${out}`);
} finally {
  ws.close();
  proc.kill();
  setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
}
