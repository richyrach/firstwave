// Firstwave live map.
//
// Everything here is drawn from what the server streams: armed phones (as
// 2 km cells, never individual positions), triggers, the brain's events and
// its alerts. Wavefronts and predicted shaking are computed in the browser
// with the very same modules the server uses.

import { getTable } from '../../src/earth/traveltime.js';
import { distanceKm, bearingDeg, destination, gridCell } from '../../src/core/geo.js';
import { MMI_LEVELS, mmiInfo, romanMmi } from '../../src/shared/intensity.js';
import { DEFAULT_GROUND_MOTION as gm } from '../../src/network/gmpe.js';
import { CITIES } from '../../data/cities.js';
import { t, n, lang, setLang, bindLanguageSelect } from '../shared/i18n.js';
import { countryName } from '../shared/strings-web.js';
import { openPicker } from '../shared/picker.js';

// On a static host (the online demo) there is no server: the whole system,
// simulated phones and brain included, runs inside this tab instead.
const DEMO = new URLSearchParams(location.search).has('demo') || location.hostname.endsWith('github.io');
const local = DEMO ? new (await import('../shared/local-server.js')).LocalServer() : null;

const KM_PER_DEG = 111.195;
const RAD = Math.PI / 180;
const ttP = getTable('P');
const ttS = getTable('S');

const $ = (id) => document.getElementById(id);
const canvas = $('map');
const ctx = canvas.getContext('2d');
const section = $('section');
const sctx = section.getContext('2d');

const st = {
  snap: null,
  alerts: new Map(),
  firstAlert: new Map(),
  cancelled: new Set(),
  sim: null,
  offset: 0,
  // Start on the whole world; zoom to an earthquake when one happens.
  view: { lat: 20, lon: 10, kmPerPx: 45 },
  userMoved: false,
  focusKey: null,
  colors: {},
  W: 0,
  H: 0,
  ringCache: new Map(),
};

const serverNow = () => Date.now() + st.offset;

// ---------------------------------------------------------------- theme

function readColors() {
  const cs = getComputedStyle(document.documentElement);
  for (const k of ['paper', 'map', 'ink', 'ink-2', 'ink-3', 'rule', 'grid', 'p', 's', 'coda', 'phone', 'alert-aware', 'alert-action']) {
    st.colors[k] = cs.getPropertyValue(`--${k}`).trim();
  }
}

function applyTheme(mode) {
  if (mode) document.documentElement.dataset.theme = mode;
  readColors();
}

try {
  const forced = new URLSearchParams(location.search).get('theme');
  const saved = forced || localStorage.getItem('firstwave.theme');
  if (saved === 'dark' || saved === 'light') applyTheme(saved);
} catch {
  /* storage blocked */
}
readColors();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readColors);

$('btn-theme').addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try {
    localStorage.setItem('firstwave.theme', next);
  } catch {
    /* storage blocked */
  }
});

bindLanguageSelect($('lang'), () => {
  buildLegend();
  fillScenarios();
  labelControls();
});

// ---------------------------------------------------------------- projection

function resize() {
  const r = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  st.W = r.width;
  st.H = r.height;
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sr = section.getBoundingClientRect();
  section.width = Math.round(sr.width * dpr);
  section.height = Math.round(sr.width * 0.58 * dpr);
  section.style.height = `${sr.width * 0.58}px`;
  sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Until something happens, show the whole world.
  if (!st.userMoved && !st.focusKey) st.view.kmPerPx = 36000 / Math.max(400, st.W);
}

function proj(lat, lon) {
  const v = st.view;
  return [((lon - v.lon) * Math.cos(v.lat * RAD) * KM_PER_DEG) / v.kmPerPx + st.W / 2, (-(lat - v.lat) * KM_PER_DEG) / v.kmPerPx + st.H / 2];
}

function unproj(x, y) {
  const v = st.view;
  return { lat: v.lat - ((y - st.H / 2) * v.kmPerPx) / KM_PER_DEG, lon: v.lon + ((x - st.W / 2) * v.kmPerPx) / (KM_PER_DEG * Math.cos(v.lat * RAD)) };
}

function focusOn(lat, lon, radiusKm) {
  st.view.lat = lat;
  st.view.lon = lon;
  st.view.kmPerPx = (2 * radiusKm) / Math.max(200, Math.min(st.W, st.H));
}

// ---------------------------------------------------------------- input

const clampLat = (v) => Math.max(-80, Math.min(80, v));
const wrapLon = (v) => ((((v + 180) % 360) + 360) % 360) - 180;
const clampZoom = (v) => Math.min(90, Math.max(0.05, v));

/** Zoom by a factor, keeping the map point under (x, y) where it is. */
function zoomAt(factor, x = st.W / 2, y = st.H / 2) {
  const before = unproj(x, y);
  st.view.kmPerPx = clampZoom(st.view.kmPerPx * factor);
  const after = unproj(x, y);
  st.view.lat = clampLat(st.view.lat + before.lat - after.lat);
  st.view.lon = wrapLon(st.view.lon + before.lon - after.lon);
  st.userMoved = true;
}

// One finger (or the mouse) drags; two fingers pinch to zoom and drag
// together. Every pointer is tracked by its id, so a second finger never
// makes the map jump, and lifting one finger carries on smoothly.
const pointers = new Map();
let gesture = null;

function localPoint(x, y) {
  const r = canvas.getBoundingClientRect();
  return { x: x - r.left, y: y - r.top };
}

function beginGesture() {
  const pts = [...pointers.values()];
  if (!pts.length) {
    gesture = null;
    canvas.classList.remove('dragging');
    return;
  }
  canvas.classList.add('dragging');
  if (pts.length === 1) {
    gesture = { kind: 'pan', x: pts[0].x, y: pts[0].y, lat: st.view.lat, lon: st.view.lon };
  } else {
    const [a, b] = pts;
    const mid = localPoint((a.x + b.x) / 2, (a.y + b.y) / 2);
    gesture = { kind: 'pinch', dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), kmPerPx: st.view.kmPerPx, anchor: unproj(mid.x, mid.y) };
  }
}

function moveGesture() {
  const pts = [...pointers.values()];
  if (!gesture) return;
  if (gesture.kind === 'pan' && pts.length === 1) {
    const dx = pts[0].x - gesture.x;
    const dy = pts[0].y - gesture.y;
    st.view.lat = clampLat(gesture.lat + (dy * st.view.kmPerPx) / KM_PER_DEG);
    st.view.lon = wrapLon(gesture.lon - (dx * st.view.kmPerPx) / (KM_PER_DEG * Math.cos(st.view.lat * RAD)));
    if (Math.hypot(dx, dy) > 3) st.userMoved = true;
  } else if (gesture.kind === 'pinch' && pts.length >= 2) {
    const [a, b] = pts;
    st.view.kmPerPx = clampZoom((gesture.kmPerPx * gesture.dist) / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)));
    // Keep the spot that was between the fingers between the fingers.
    const mid = localPoint((a.x + b.x) / 2, (a.y + b.y) / 2);
    const here = unproj(mid.x, mid.y);
    st.view.lat = clampLat(st.view.lat + gesture.anchor.lat - here.lat);
    st.view.lon = wrapLon(st.view.lon + gesture.anchor.lon - here.lon);
    st.userMoved = true;
  }
}

canvas.addEventListener('pointerdown', (e) => {
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {
    /* pointer already gone */
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  beginGesture();
});
canvas.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  moveGesture();
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(type, (e) => {
    if (pointers.delete(e.pointerId)) beginGesture();
  });
}
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const p = localPoint(e.clientX, e.clientY);
    zoomAt(Math.exp(e.deltaY * 0.0015), p.x, p.y);
  },
  { passive: false },
);
canvas.addEventListener('dblclick', (e) => {
  const p = localPoint(e.clientX, e.clientY);
  zoomAt(0.5, p.x, p.y);
});

$('zoom-in').addEventListener('click', () => zoomAt(1 / 1.8));
$('zoom-out').addEventListener('click', () => zoomAt(1.8));
$('zoom-fit').addEventListener('click', () => {
  st.userMoved = false;
  const ev = currentEvent();
  const sim = st.sim;
  if (ev) focusOn(ev.lat, ev.lon, 230);
  else if (sim?.scenario && sim.state !== 'finished' && sim.state !== 'stopped') focusOn(sim.scenario.lat, sim.scenario.lon, 230);
  else {
    st.focusKey = null;
    st.view = { lat: 20, lon: 10, kmPerPx: 36000 / Math.max(400, st.W) };
  }
});
$('legend-toggle').addEventListener('click', () => {
  const open = $('legend').classList.toggle('open');
  $('legend-toggle').setAttribute('aria-expanded', String(open));
});

/** Icon-only buttons get their accessible name in the current language. */
function labelControls() {
  for (const el of document.querySelectorAll('[data-label]')) {
    el.setAttribute('aria-label', t(el.dataset.label));
    el.title = t(el.dataset.label);
  }
}

// ---------------------------------------------------------------- data

function currentEvent() {
  const evs = st.snap?.events || [];
  const live = evs.filter((e) => e.state === 'alerting' || e.state === 'candidate');
  if (live.length) return live.sort((a, b) => b.t0 - a.t0)[0];
  const now = serverNow();
  return evs.filter((e) => now - e.t0 < 240000).sort((a, b) => b.t0 - a.t0)[0] || null;
}

function alertFor(ev) {
  if (!ev) return null;
  return st.alerts.get(ev.id) || ev.alert || null;
}

function onAlert(a) {
  if (a.type === 'cancel') {
    st.cancelled.add(a.eventId);
    return;
  }
  const prev = st.alerts.get(a.eventId);
  if (!prev || a.version >= prev.version) st.alerts.set(a.eventId, a);
  if (!st.firstAlert.has(a.eventId) || a.version === 1) st.firstAlert.set(a.eventId, a.issuedAt);
}

const es = local || new EventSource('/api/stream');
es.addEventListener('hello', (e) => {
  const d = JSON.parse(e.data);
  st.offset = d.serverTime - Date.now();
  for (const a of d.alerts) onAlert(a);
  if (d.sim) onSim(d.sim);
});
es.addEventListener('snapshot', (e) => {
  st.snap = JSON.parse(e.data);
  st.offset = st.snap.now - Date.now();
  updateStats();
});
es.addEventListener('alert', (e) => onAlert(JSON.parse(e.data)));
es.addEventListener('sim', (e) => onSim(JSON.parse(e.data)));
es.addEventListener('sim-progress', (e) => {
  const d = JSON.parse(e.data);
  $('sim-progress').hidden = false;
  $('sim-progress').firstElementChild.style.width = `${(100 * d.done) / d.total}%`;
  $('sim-status').textContent = t('preparing', d.done, d.total);
});

// ---------------------------------------------------------------- drawing

function star(c, x, y, r, fill, stroke) {
  c.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.45 : r;
    c.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
  }
  c.closePath();
  if (fill) {
    c.fillStyle = fill;
    c.fill();
  }
  if (stroke) {
    c.strokeStyle = stroke;
    c.stroke();
  }
}

function circleKm(lat, lon, km) {
  const [x, y] = proj(lat, lon);
  return [x, y, km / st.view.kmPerPx];
}

function drawGraticule() {
  const span = Math.max(st.W, st.H) * st.view.kmPerPx;
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
  const step = steps.find((s) => (s * KM_PER_DEG) / st.view.kmPerPx >= 80) || 60;
  const tl = unproj(0, 0);
  const br = unproj(st.W, st.H);
  ctx.strokeStyle = st.colors.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = st.colors['ink-3'];
  ctx.font = '11px -apple-system, system-ui, sans-serif';
  ctx.beginPath();
  const latLo = Math.ceil(Math.max(-80, br.lat) / step) * step;
  const latHi = Math.min(80, tl.lat);
  for (let lat = latLo; lat <= latHi; lat += step) {
    const [, y] = proj(lat, st.view.lon);
    ctx.moveTo(0, y);
    ctx.lineTo(st.W, y);
  }
  for (let lon = Math.ceil(tl.lon / step) * step; lon <= br.lon; lon += step) {
    const [x] = proj(st.view.lat, lon);
    ctx.moveTo(x, 0);
    ctx.lineTo(x, st.H);
  }
  ctx.stroke();
  const fmt = (v, pos, neg) => `${n(Math.abs(v).toFixed(step < 1 ? 1 : 0))}°${v >= 0 ? pos : neg}`;
  for (let lat = latLo; lat <= latHi; lat += step) {
    const [, y] = proj(lat, st.view.lon);
    if (y > 24) ctx.fillText(fmt(lat, 'N', 'S'), 6, y - 4);
  }
  for (let lon = Math.ceil(tl.lon / step) * step; lon <= br.lon; lon += step) {
    const [x] = proj(st.view.lat, lon);
    ctx.fillText(fmt(lon, 'E', 'W'), x + 4, 14);
  }
  return span;
}

function ringsFor(alert) {
  const key = `${alert.eventId}:${alert.version}`;
  let r = st.ringCache.get(key);
  if (!r) {
    // Shade from "light" (IV) upward; weaker bands would wash over the map.
    r = [4, 5, 6, 7, 8, 9].map((level) => ({ level, km: gm.radiusForMmi(alert.mwAlert ?? alert.mw, alert.depthKm, level - 0.5) }));
    st.ringCache.set(key, r);
    if (st.ringCache.size > 30) st.ringCache.delete(st.ringCache.keys().next().value);
  }
  return r;
}

function drawShaking(alert) {
  const rings = ringsFor(alert);
  ctx.save();
  ctx.globalAlpha = document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches) ? 0.2 : 0.3;
  for (const ring of rings) {
    if (ring.km <= 0) continue;
    const [x, y, r] = circleKm(alert.lat, alert.lon, ring.km);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = mmiInfo(ring.level).color;
    ctx.fill();
  }
  ctx.restore();
  ctx.save();
  ctx.setLineDash([6, 5]);
  ctx.lineWidth = 1.4;
  for (const [km, color] of [
    [alert.radiusActionKm, st.colors['alert-action']],
    [alert.radiusAwareKm, st.colors['alert-aware']],
  ]) {
    if (!km) continue;
    const [x, y, r] = circleKm(alert.lat, alert.lon, km);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  ctx.restore();
}

function drawCities() {
  // Keep city names clear of the "You" marker and its label.
  const me = meBox();
  const placed = me ? [me] : [];
  ctx.font = '11.5px -apple-system, system-ui, "Noto Sans Arabic", Tahoma, sans-serif';
  const sorted = [...CITIES].sort((a, b) => b.pop - a.pop);
  for (const c of sorted) {
    const [x, y] = proj(c.lat, c.lon);
    if (x < -40 || y < -20 || x > st.W + 40 || y > st.H + 20) continue;
    ctx.fillStyle = st.colors['ink-2'];
    ctx.fillRect(x - 1.8, y - 1.8, 3.6, 3.6);
    const label = c.name;
    const w = ctx.measureText(label).width;
    const box = [x + 5, y - 13, x + 9 + w, y + 2];
    if (placed.some((b) => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) continue;
    if (c.pop < 300000 && st.view.kmPerPx > 2.2) continue;
    if (st.W < 600 && c.pop < 500000) continue;
    if (c.pop < 5000000 && st.view.kmPerPx > 8) continue;
    placed.push(box);
    ctx.fillStyle = st.colors.ink;
    ctx.fillText(label, x + 6, y - 2);
  }
}

function drawPhones() {
  const cells = st.snap?.cells || [];
  ctx.fillStyle = st.colors.phone;
  ctx.globalAlpha = 0.5;
  for (const [lat, lon, count] of cells) {
    const [x, y] = proj(lat, lon);
    if (x < -5 || y < -5 || x > st.W + 5 || y > st.H + 5) continue;
    const r = Math.min(3.2, 1 + Math.log2(1 + count) * 0.6);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function phaseColor(phase) {
  if (phase === 'P') return st.colors.p;
  if (phase === 'S') return st.colors.s;
  if (phase === 'C') return st.colors.coda;
  return st.colors['ink-3'];
}

function drawTriggers() {
  const now = serverNow();
  for (const [lat, lon, tMs, , phase] of st.snap?.triggers || []) {
    const age = (now - tMs) / 1000;
    if (age < 0 || age > 90) continue;
    const [x, y] = proj(lat, lon);
    ctx.globalAlpha = Math.max(0.25, 1 - age / 90);
    ctx.fillStyle = phaseColor(phase);
    ctx.beginPath();
    ctx.arc(x, y, 3.4, 0, 2 * Math.PI);
    ctx.fill();
    if (age < 3) {
      ctx.globalAlpha = 1 - age / 3;
      ctx.strokeStyle = phaseColor(phase);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(x, y, 3.4 + age * 6, 0, 2 * Math.PI);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

function drawFronts(lat, lon, depthKm, t0Ms, dashed) {
  const el = (serverNow() - t0Ms) / 1000;
  if (el < 0 || el > 240) return;
  ctx.save();
  if (dashed) ctx.setLineDash([3, 4]);
  for (const [table, color, width, label] of [
    [ttP, st.colors.p, dashed ? 1 : 1.6, 'P'],
    [ttS, st.colors.s, dashed ? 1.2 : 2.6, 'S'],
  ]) {
    const km = table.distanceAt(el, depthKm);
    if (km <= 0) continue;
    const [x, y, r] = circleKm(lat, lon, km);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = dashed ? 0.55 : 0.95;
    ctx.stroke();
    if (!dashed) {
      ctx.fillStyle = color;
      ctx.font = '600 11px -apple-system, system-ui, sans-serif';
      ctx.fillText(label, x + 4, y - r - 4);
    }
  }
  ctx.restore();
}

const ME_FONT = '650 12.5px -apple-system, system-ui, "Noto Sans Arabic", Tahoma, sans-serif';

/** Screen box covered by the "You" marker and label, or null. */
function meBox() {
  if (!st.me) return null;
  const [x, y] = proj(st.me.lat, st.me.lon);
  ctx.font = ME_FONT;
  const w = ctx.measureText(t('you')).width;
  return [x - 9, y - 10, x + 15 + w, y + 9];
}

function drawMe() {
  const [x, y] = proj(st.me.lat, st.me.lon);
  ctx.save();
  ctx.lineWidth = 2;
  ctx.fillStyle = st.colors.paper;
  ctx.strokeStyle = st.colors.ink;
  ctx.beginPath();
  ctx.arc(x, y, 6.5, 0, 2 * Math.PI);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = st.colors.ink;
  ctx.beginPath();
  ctx.arc(x, y, 2.6, 0, 2 * Math.PI);
  ctx.fill();
  ctx.font = ME_FONT;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = st.colors.paper;
  ctx.strokeText(t('you'), x + 10, y + 4);
  ctx.fillText(t('you'), x + 10, y + 4);
  ctx.restore();
}

function drawMap() {
  ctx.fillStyle = st.colors.map;
  ctx.fillRect(0, 0, st.W, st.H);
  drawGraticule();
  const ev = currentEvent();
  const alert = alertFor(ev);
  if (alert && !st.cancelled.has(ev.id)) drawShaking(alert);
  drawCities();
  drawPhones();
  drawTriggers();
  if (st.me) drawMe();
  const sim = st.sim;
  const simRecent = sim?.originMs && serverNow() - sim.originMs < 300000;
  if (sim?.scenario && simRecent && (sim.state === 'running' || sim.state === 'finished')) {
    drawFronts(sim.scenario.lat, sim.scenario.lon, sim.scenario.depthKm, sim.originMs, true);
    const [x, y] = proj(sim.scenario.lat, sim.scenario.lon);
    ctx.lineWidth = 1.4;
    star(ctx, x, y, 9, null, st.colors['ink-2']);
  }
  if (ev && !st.cancelled.has(ev.id)) {
    drawFronts(ev.lat, ev.lon, ev.depthKm, ev.t0, false);
    const [x, y] = proj(ev.lat, ev.lon);
    ctx.lineWidth = 1.5;
    star(ctx, x, y, 8, st.colors.ink, st.colors.paper);
  }
  updateScale();
}

function updateScale() {
  const target = 110 * st.view.kmPerPx;
  const pow = 10 ** Math.floor(Math.log10(target));
  const nice = [1, 2, 5, 10].map((m) => m * pow).filter((v) => v <= target).pop() || pow;
  const px = nice / st.view.kmPerPx;
  $('scale').innerHTML = `${n(nice >= 1 ? nice : nice.toFixed(1))} ${t('km')}<div class="bar-line" style="width:${px.toFixed(0)}px"></div>`;
}

// ---------------------------------------------------------------- record section

function drawSection() {
  const W = section.getBoundingClientRect().width;
  const H = W * 0.58;
  const pad = { l: 34, r: 8, t: 8, b: 22 };
  sctx.clearRect(0, 0, W, H);
  const ev = currentEvent();
  const now = serverNow();
  const tMax = ev ? Math.min(150, Math.max(60, (now - ev.t0) / 1000 + 10)) : 60;
  const dMax = 300;
  const X = (s) => pad.l + (s / tMax) * (W - pad.l - pad.r);
  const Y = (km) => pad.t + (km / dMax) * (H - pad.t - pad.b);
  sctx.strokeStyle = st.colors.rule;
  sctx.fillStyle = st.colors['ink-3'];
  sctx.font = '10.5px -apple-system, system-ui, sans-serif';
  sctx.lineWidth = 1;
  sctx.beginPath();
  for (let s = 0; s <= tMax; s += tMax > 90 ? 20 : 10) {
    sctx.moveTo(X(s), pad.t);
    sctx.lineTo(X(s), H - pad.b);
    sctx.fillText(`${n(s)}s`, X(s) - 6, H - 7);
  }
  for (let km = 0; km <= dMax; km += 50) {
    sctx.moveTo(pad.l, Y(km));
    sctx.lineTo(W - pad.r, Y(km));
    sctx.fillText(n(km), 4, Y(km) + 3);
  }
  sctx.stroke();
  if (!ev) return;
  for (const [table, color] of [
    [ttP, st.colors.p],
    [ttS, st.colors.s],
  ]) {
    sctx.beginPath();
    for (let km = 0; km <= dMax; km += 3) {
      const x = X(table.time(km, ev.depthKm));
      if (km === 0) sctx.moveTo(x, Y(km));
      else sctx.lineTo(x, Y(km));
    }
    sctx.strokeStyle = color;
    sctx.lineWidth = 1.3;
    sctx.globalAlpha = 0.8;
    sctx.stroke();
    sctx.globalAlpha = 1;
  }
  for (const [lat, lon, tMs, evId, phase] of st.snap?.triggers || []) {
    if (evId !== ev.id) continue;
    const s = (tMs - ev.t0) / 1000;
    const km = distanceKm(ev.lat, ev.lon, lat, lon);
    if (s < 0 || s > tMax || km > dMax) continue;
    sctx.fillStyle = phaseColor(phase);
    sctx.beginPath();
    sctx.arc(X(s), Y(km), 2.2, 0, 2 * Math.PI);
    sctx.fill();
  }
  const el = (now - ev.t0) / 1000;
  if (el >= 0 && el <= tMax) {
    sctx.strokeStyle = st.colors.ink;
    sctx.lineWidth = 1;
    sctx.beginPath();
    sctx.moveTo(X(el), pad.t);
    sctx.lineTo(X(el), H - pad.b);
    sctx.stroke();
  }
}

// ---------------------------------------------------------------- panels

function utc(ms, tenths = true) {
  const d = new Date(ms);
  const s = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
  return n(tenths ? `${s}.${Math.floor(d.getUTCMilliseconds() / 100)}` : s);
}

function nearestCity(lat, lon) {
  let best = null;
  for (const c of CITIES) {
    const d = distanceKm(lat, lon, c.lat, c.lon);
    if (c.pop >= 100000 && (!best || d < best.d)) best = { c, d };
  }
  return best;
}

const COMPASS = {
  en: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'],
  es: ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'],
  fa: ['شمال', 'شمال‌شرق', 'شرق', 'جنوب‌شرق', 'جنوب', 'جنوب‌غرب', 'غرب', 'شمال‌غرب'],
};

function where(lat, lon) {
  const near = nearestCity(lat, lon);
  if (!near) return `${n(lat.toFixed(2))}°, ${n(lon.toFixed(2))}°`;
  const k = Math.round(bearingDeg(near.c.lat, near.c.lon, lat, lon) / 45) % 8;
  if (near.d < 3) return near.c.name;
  const dir = (COMPASS[lang()] || COMPASS.en)[k];
  const km = n(Math.round(near.d));
  if (lang() === 'fa') return `${km} کیلومتری ${dir} ${near.c.name}`;
  if (lang() === 'es') return `a ${km} km al ${dir} de ${near.c.name}`;
  return `${km} km ${dir} of ${near.c.name}`;
}

function updateEvent() {
  const ev = currentEvent();
  $('event-empty').hidden = Boolean(ev);
  $('event-body').hidden = !ev;
  if (!ev) return;
  const alert = alertFor(ev);
  const mw = alert?.mw ?? ev.mw;
  $('ev-mw').textContent = mw ? n(mw.toFixed(1)) : '…';
  $('ev-sigma').textContent = ev.mwSigma && mw ? `±${n(ev.mwSigma.toFixed(1))}` : '';
  const state = st.cancelled.has(ev.id) ? 'cancelled' : ev.state;
  const el = $('ev-state');
  el.className = `state ${state}`;
  el.textContent = t({ candidate: 'stateCandidate', alerting: 'stateAlerting', cancelled: 'stateCancelled', closed: 'stateClosed' }[state] || 'stateClosed');
  $('ev-where').textContent = where(ev.lat, ev.lon);
  $('ev-depth').textContent = `${n(Math.round(ev.depthKm))} ${t('km')}`;
  $('ev-origin').textContent = utc(ev.t0);
  const first = st.firstAlert.get(ev.id) ?? (alert ? alert.issuedAt : null);
  $('ev-first').textContent = first ? `+${n(((first - ev.t0) / 1000).toFixed(1))} s` : '–';
  $('ev-n').textContent = n(ev.nTriggers);
}

function cityRow(name, d, mmi, left, cls = '') {
  const info = mmiInfo(mmi);
  const when = left > 0.5 ? t('inSeconds', Math.round(left)) : left > -15 ? t('now') : t('passed');
  const wcls = left > 0.5 ? '' : left > -15 ? 'now' : 'past';
  return `<tr class="${cls}"><td class="name">${name}</td><td class="dist">${n(Math.round(d))} ${t('km')}</td><td><span class="chip" style="background:${info.color}">${romanMmi(mmi)}</span></td><td class="when ${wcls}">${when}</td></tr>`;
}

function updateCities() {
  const body = $('cities').tBodies[0];
  const ev = currentEvent();
  const alert = alertFor(ev);
  if (!alert || st.cancelled.has(ev.id)) {
    body.innerHTML = `<tr><td class="empty">${t('noCities')}</td></tr>`;
    return;
  }
  const now = serverNow();
  const at = (lat, lon) => {
    const d = distanceKm(alert.lat, alert.lon, lat, lon);
    return { d, mmi: gm.mmi(alert.mwAlert ?? alert.mw, Math.hypot(d, alert.depthKm)), left: (alert.t0 + ttS.time(d, alert.depthKm) * 1000 - now) / 1000 };
  };
  const rows = [];
  for (const c of CITIES) {
    const r = at(c.lat, c.lon);
    if (r.d > alert.radiusAwareKm + 20 || r.mmi < 3) continue;
    rows.push({ c, ...r });
  }
  rows.sort((a, b) => a.d - b.d);
  // You first, if you shared where you are.
  const me = st.me ? at(st.me.lat, st.me.lon) : null;
  if (!rows.length && !me) {
    body.innerHTML = `<tr><td class="empty">${t('noCities')}</td></tr>`;
    return;
  }
  body.innerHTML =
    (me ? cityRow(t('you'), me.d, me.mmi, me.left, 'me') : '') +
    rows
      .slice(0, 9)
      .map((r) => cityRow(r.c.name, r.d, r.mmi, r.left))
      .join('');
}

function updateStats() {
  const s = st.snap;
  if (!s) return;
  $('st-devices').textContent = n(s.devices);
  $('st-armed').textContent = n(s.armed);
  $('st-triggers').textContent = n(s.triggers.length);
}

function buildLegend() {
  const mmi = MMI_LEVELS.slice(1).map((m) => `<span style="background:${m.color}">${romanMmi(m.level)}</span>`).join('');
  $('legend').innerHTML = `
    <div class="row"><svg width="22" height="10"><line x1="1" y1="5" x2="21" y2="5" stroke="${st.colors.p}" stroke-width="1.6"/></svg>${t('legendP')}</div>
    <div class="row"><svg width="22" height="10"><line x1="1" y1="5" x2="21" y2="5" stroke="${st.colors.s}" stroke-width="2.6"/></svg>${t('legendS')}</div>
    <div class="row"><svg width="22" height="10"><circle cx="11" cy="5" r="2.2" fill="${st.colors.phone}" opacity="0.6"/></svg>${t('legendPhone')}</div>
    <div class="row"><svg width="22" height="10"><circle cx="11" cy="5" r="3.4" fill="${st.colors.p}"/></svg>${t('legendTrig')}</div>
    <div>${t('legendMmi')}</div><div class="mmi">${mmi}</div>`;
}

// ---------------------------------------------------------------- simulation

let scenarios = [];
const DEFAULT_SCENARIO_ID = 'la-m7';

function scenarioLabel(id) {
  if (id === 'custom' && st.custom) return st.custom.name;
  return scenarios.find((x) => x.id === id)?.name ?? id;
}

async function fillScenarios() {
  if (!scenarios.length) {
    try {
      scenarios = local ? local.scenarios() : await (await fetch('/api/scenarios')).json();
    } catch {
      return;
    }
  }
  const input = $('sim-scenario');
  if (!input.value) input.value = scenarios.some((x) => x.id === DEFAULT_SCENARIO_ID) ? DEFAULT_SCENARIO_ID : scenarios[0]?.id || '';
  if (st.custom && input.value === 'custom') st.custom.name = t('nearMe');
  $('sim-scenario-name').textContent = scenarioLabel(input.value);
}

$('sim-scenario-btn').addEventListener('click', () => {
  const regions = [...new Set(scenarios.map((x) => x.region))];
  openPicker({
    title: t('chooseScenario'),
    placeholder: t('searchScenarios'),
    closeLabel: t('close'),
    emptyLabel: t('noMatches'),
    selected: $('sim-scenario').value,
    action: navigator.geolocation ? { label: t('nearMe'), sub: t('nearMeSub'), onClick: nearMe } : null,
    groups: regions.map((r) => ({
      label: r,
      items: scenarios
        .filter((x) => x.region === r)
        .map((x) => ({ id: x.id, label: x.name.replace(/ \(hypothetical[^)]*\)$/, ''), sub: x.historical ? '' : t('hypothetical'), keywords: scenarioKeywords(x) })),
    })),
    onPick: (id) => {
      st.custom = null;
      $('sim-scenario').value = id;
      $('sim-scenario-name').textContent = scenarioLabel(id);
    },
  });
});

/** Search words for a scenario: its note and the country it is in (local and English names). */
function scenarioKeywords(x) {
  let best = null;
  for (const c of CITIES) {
    const d = distanceKm(x.lat, x.lon, c.lat, c.lon);
    if (!best || d < best.d) best = { d, cc: c.country };
  }
  const where = best && best.d < 500 ? `${countryName(best.cc, lang())} ${countryName(best.cc, 'en')}` : '';
  return `${x.note || ''} ${where}`;
}

/**
 * "An earthquake near me": ask the browser where we are (rounded to ~1 km),
 * put a magnitude 7.0 about 60 km away, and run it. The map then shows how
 * many seconds of warning *you* would get.
 */
function nearMe() {
  $('sim-status').textContent = t('locating');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const me = gridCell(pos.coords.latitude, pos.coords.longitude, 1);
      st.me = { lat: me.lat, lon: me.lon };
      // ~60 km away: far enough that a warning can arrive before the shaking
      // (closer than ~20 km there's no time at all), close enough to be strong.
      const epi = destination(me.lat, me.lon, Math.random() * 360, 60);
      st.custom = { scenario: 'custom', lat: epi.lat, lon: epi.lon, depthKm: 12, mw: 7.0, name: t('nearMe') };
      $('sim-scenario').value = 'custom';
      $('sim-scenario-name').textContent = st.custom.name;
      $('sim-status').textContent = '';
      $('sim-form').requestSubmit();
    },
    () => {
      $('sim-status').textContent = t('noLocation');
    },
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 },
  );
}

function simBody() {
  const phones = Number($('sim-phones').value);
  const id = $('sim-scenario').value;
  return id === 'custom' && st.custom ? { ...st.custom, phones } : { scenario: id, phones };
}

$('sim-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('sim-run').disabled = true;
  $('sim-result').hidden = true;
  st.userMoved = false;
  if (local) {
    local.startSim(simBody()).then((r) => {
      if (!r.ok) {
        $('sim-status').textContent = r.error;
        $('sim-run').disabled = false;
      }
    });
    return;
  }
  try {
    const res = await fetch('/api/sim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(simBody()),
    });
    const body = await res.json();
    if (!res.ok) {
      $('sim-status').textContent = body.error;
      $('sim-run').disabled = false;
    }
  } catch (err) {
    $('sim-status').textContent = String(err);
    $('sim-run').disabled = false;
  }
});

function onSim(s) {
  st.sim = s;
  const busy = s.state === 'new' || s.state === 'preparing' || s.state === 'running' || s.state === 'ready';
  $('sim-run').disabled = busy;
  if (s.scenario && busy && !st.userMoved) {
    const key = `sim:${s.scenario.id}:${s.seed}`;
    if (st.focusKey !== key) {
      st.focusKey = key;
      focusOn(s.scenario.lat, s.scenario.lon, 230);
    }
  }
  if (s.state !== 'preparing') $('sim-progress').hidden = true;
  if (s.state === 'finished' && s.metrics) showResult(s.metrics);
  if (s.state === 'stopped') $('sim-status').textContent = t('stopped');
}

function showResult(m) {
  $('sim-status').textContent = t('finished');
  const pct = (a) => (m.needAction ? `${n(Math.round((100 * a) / m.needAction))}%` : '–');
  const rows = [
    [t('resFirst'), m.first ? `+${n(m.first.issuedAtS.toFixed(1))} s` : '–'],
    [t('resLoc'), m.first ? `${n(m.first.locationErrorKm.toFixed(1))} ${t('km')}` : '–'],
    [t('resMag'), m.first ? `${n(m.first.mw.toFixed(1))} → ${n(m.final.mw.toFixed(1))} (${n(m.scenario.mw.toFixed(1))})` : '–'],
    [t('resNeed'), n(m.needAction)],
    [t('resTimely'), pct(m.timely)],
    [t('resLate'), pct(m.late)],
    [t('resMissed'), pct(m.missed)],
    [t('resWarn'), m.warningMedianS !== null ? `${n(m.warningMedianS.toFixed(1))} s` : '–'],
    [t('resOver'), n(m.overAlerted)],
  ];
  $('sim-result').innerHTML = `<table>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`;
  $('sim-result').hidden = false;
}

function updateSimStatus() {
  const s = st.sim;
  if (!s || s.state !== 'running' || !s.originMs) return;
  const left = (s.originMs - serverNow()) / 1000;
  $('sim-status').textContent = left > 0 ? t('startsIn', Math.ceil(left)) : t('running');
}

// ---------------------------------------------------------------- loop

function autoFocus() {
  const ev = currentEvent();
  if (!ev || st.userMoved) return;
  const key = `ev:${ev.id}`;
  if (st.focusKey === key || st.focusKey?.startsWith('sim:')) return;
  st.focusKey = key;
  focusOn(ev.lat, ev.lon, 230);
}

let lastPanel = 0;
function frame(ts) {
  drawMap();
  drawSection();
  $('st-clock').textContent = utc(serverNow());
  if (ts - lastPanel > 200) {
    lastPanel = ts;
    autoFocus();
    updateEvent();
    updateCities();
    updateSimStatus();
  }
  requestAnimationFrame(frame);
}

window.addEventListener('resize', resize);
if (DEMO) {
  $('event-empty').dataset.t = 'demoEmpty';
  // Phones simulate fewer phones, so the demo starts quickly.
  $('sim-phones').value = matchMedia('(max-width: 600px)').matches ? 120 : 200;
  document.querySelector('.phone-link').href = '../phone/#drill';
}
setLang(lang());
labelControls();
resize();
buildLegend();
fillScenarios();
requestAnimationFrame(frame);
