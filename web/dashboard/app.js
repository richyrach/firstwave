// Firstwave live map.
//
// Everything here is drawn from what the server streams: armed phones (as
// 2 km cells, never individual positions), triggers, the brain's events and
// its alerts. Wavefronts and predicted shaking are computed in the browser
// with the very same modules the server uses.

import { getTable } from '../../src/earth/traveltime.js';
import { distanceKm, bearingDeg } from '../../src/core/geo.js';
import { MMI_LEVELS, mmiInfo, romanMmi } from '../../src/shared/intensity.js';
import { DEFAULT_GROUND_MOTION as gm } from '../../src/network/gmpe.js';
import { CITIES } from '../../data/cities.js';
import { t, n, lang, setLang, bindLanguageSelect } from '../shared/i18n.js';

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

let drag = null;
canvas.addEventListener('pointerdown', (e) => {
  drag = { x: e.clientX, y: e.clientY, lat: st.view.lat, lon: st.view.lon };
  canvas.setPointerCapture(e.pointerId);
  canvas.classList.add('dragging');
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  st.view.lat = drag.lat + (dy * st.view.kmPerPx) / KM_PER_DEG;
  st.view.lon = drag.lon - (dx * st.view.kmPerPx) / (KM_PER_DEG * Math.cos(st.view.lat * RAD));
  if (Math.hypot(dx, dy) > 3) st.userMoved = true;
});
canvas.addEventListener('pointerup', () => {
  drag = null;
  canvas.classList.remove('dragging');
});
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const before = unproj(x, y);
    st.view.kmPerPx = Math.min(90, Math.max(0.05, st.view.kmPerPx * Math.exp(e.deltaY * 0.0015)));
    const after = unproj(x, y);
    st.view.lat += before.lat - after.lat;
    st.view.lon += before.lon - after.lon;
    st.userMoved = true;
  },
  { passive: false },
);
canvas.addEventListener('dblclick', (e) => {
  const r = canvas.getBoundingClientRect();
  const p = unproj(e.clientX - r.left, e.clientY - r.top);
  st.view.lat = p.lat;
  st.view.lon = p.lon;
  st.view.kmPerPx /= 2;
  st.userMoved = true;
});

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
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30];
  const step = steps.find((s) => (s * KM_PER_DEG) / st.view.kmPerPx >= 80) || 30;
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
  const placed = [];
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

function updateCities() {
  const body = $('cities').tBodies[0];
  const ev = currentEvent();
  const alert = alertFor(ev);
  if (!alert || st.cancelled.has(ev.id)) {
    body.innerHTML = `<tr><td class="empty">${t('noCities')}</td></tr>`;
    return;
  }
  const now = serverNow();
  const rows = [];
  for (const c of CITIES) {
    const d = distanceKm(alert.lat, alert.lon, c.lat, c.lon);
    if (d > alert.radiusAwareKm + 20) continue;
    const mmi = gm.mmi(alert.mwAlert ?? alert.mw, Math.hypot(d, alert.depthKm));
    if (mmi < 3) continue;
    const sAt = alert.t0 + ttS.time(d, alert.depthKm) * 1000;
    rows.push({ c, d, mmi, left: (sAt - now) / 1000 });
  }
  rows.sort((a, b) => a.d - b.d);
  if (!rows.length) {
    body.innerHTML = `<tr><td class="empty">${t('noCities')}</td></tr>`;
    return;
  }
  body.innerHTML = rows
    .slice(0, 9)
    .map((r) => {
      const info = mmiInfo(r.mmi);
      const when = r.left > 0.5 ? t('inSeconds', Math.round(r.left)) : r.left > -15 ? t('now') : t('passed');
      const cls = r.left > 0.5 ? '' : r.left > -15 ? 'now' : 'past';
      return `<tr><td class="name">${r.c.name}</td><td class="dist">${n(Math.round(r.d))} ${t('km')}</td><td><span class="chip" style="background:${info.color}">${romanMmi(r.mmi)}</span></td><td class="when ${cls}">${when}</td></tr>`;
    })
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

async function fillScenarios() {
  if (!scenarios.length) {
    try {
      scenarios = local ? local.scenarios() : await (await fetch('/api/scenarios')).json();
    } catch {
      return;
    }
  }
  const sel = $('sim-scenario');
  const keep = sel.value;
  const regions = [...new Set(scenarios.map((s) => s.region))];
  sel.innerHTML = regions
    .map((r) => `<optgroup label="${r}">${scenarios.filter((s) => s.region === r).map((s) => `<option value="${s.id}">${s.name}</option>`).join('')}</optgroup>`)
    .join('');
  if (keep) sel.value = keep;
}

$('sim-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('sim-run').disabled = true;
  $('sim-result').hidden = true;
  st.userMoved = false;
  if (local) {
    const body = { scenario: $('sim-scenario').value, phones: Number($('sim-phones').value) };
    local.startSim(body).then((r) => {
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
      body: JSON.stringify({ scenario: $('sim-scenario').value, phones: Number($('sim-phones').value) }),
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
  $('sim-phones').value = 200;
  document.querySelector('.phone-link').href = '../phone/#drill';
}
setLang(lang());
resize();
buildLegend();
fillScenarios();
requestAnimationFrame(frame);
