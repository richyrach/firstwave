// Firstwave phone client.
//
// Runs the same detector as the simulator, on this phone's real
// accelerometer, and reports to the server. Listens for alerts and works out
// its own countdown from the earthquake parameters.
//
// A web page can only listen while it is open and on screen; the Android app
// (roadmap v0.2) does this properly in the background. This client is for
// testing, demos and drills.

import { PhoneDetector } from '../../src/detect/detector.js';
import { DetectorModel } from '../../src/detect/classifier.js';
import detectorJson from '../../models/detector.js';
import { localWarning } from '../../src/shared/alert.js';
import { alertFromWire, newDeviceId, COARSE_KM } from '../../src/shared/protocol.js';
import { gridCell, distanceKm, destination } from '../../src/core/geo.js';
import { CITIES } from '../../data/cities.js';
import { t, n, lang, setLang, bindLanguageSelect } from '../shared/i18n.js';
import { countryName } from '../shared/strings-web.js';
import { openPicker } from '../shared/picker.js';

const $ = (id) => document.getElementById(id);
const model = DetectorModel.fromJSON(detectorJson);

const st = {
  id: null,
  offsetMs: 0,
  pos: null,
  city: null,
  detector: null,
  fs: null,
  lastSample: null,
  armed: false,
  lastTrigger: null,
  audio: null,
  alert: null,
  seen: new Set(),
  online: false,
};

// ------------------------------------------------------------- identity

function deviceId() {
  // A fresh pseudonym every day: the server can't follow a phone over time.
  const today = new Date().toISOString().slice(0, 10);
  try {
    const saved = JSON.parse(localStorage.getItem('firstwave.id') || 'null');
    if (saved && saved.day === today) return saved.id;
    const id = newDeviceId();
    localStorage.setItem('firstwave.id', JSON.stringify({ id, day: today }));
    return id;
  } catch {
    return newDeviceId();
  }
}

// ------------------------------------------------------------- server

const serverNowMs = () => Date.now() + st.offsetMs;

async function syncClock() {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now();
    try {
      const r = await fetch('/api/time', { cache: 'no-store' });
      const { now } = await r.json();
      const t1 = Date.now();
      samples.push({ off: now - (t0 + t1) / 2, rtt: t1 - t0 });
    } catch {
      /* try again */
    }
  }
  if (!samples.length) return;
  samples.sort((a, b) => a.rtt - b.rtt);
  st.offsetMs = samples[0].off;
}

async function post(kind, body) {
  try {
    const r = await fetch(`/api/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true });
    setOnline(r.ok || r.status === 429);
  } catch {
    setOnline(false);
  }
}

function setOnline(on) {
  st.online = on;
  $('conn').classList.toggle('on', on);
  $('conn-text').dataset.t = on ? 'connected' : 'offline';
  $('conn-text').textContent = t(on ? 'connected' : 'offline');
}

function heartbeat() {
  if (!st.pos) return;
  post('hb', { id: st.id, lat: st.pos.lat, lon: st.pos.lon, armed: st.armed });
}

// ------------------------------------------------------------- location

function setPosition(lat, lon, label) {
  const c = gridCell(lat, lon, COARSE_KM);
  st.pos = { lat: c.lat, lon: c.lon };
  let nearest = null;
  for (const city of CITIES) {
    const d = distanceKm(lat, lon, city.lat, city.lon);
    if (!nearest || d < nearest.d) nearest = { city, d };
  }
  st.city = label || (nearest && nearest.d < 40 ? nearest.city : null);
  $('where').textContent = st.city ? st.city.name : `${n(c.lat.toFixed(2))}°, ${n(c.lon.toFixed(2))}°`;
  $('btn-city').dataset.t = 'change';
  $('btn-city').textContent = t('change');
  heartbeat();
}

/** Ask the phone where it is (to ~1 km); fall back to the picker. */
function locate() {
  if (!navigator.geolocation) return showCityPicker();
  $('where').textContent = t('locating');
  navigator.geolocation.getCurrentPosition(
    (p) => setPosition(p.coords.latitude, p.coords.longitude),
    () => {
      $('where').textContent = t('locationFailed');
      showCityPicker();
    },
    { enableHighAccuracy: false, maximumAge: 3600000, timeout: 15000 },
  );
}

/** Searchable list of cities, grouped by country, with "use my location" on top. */
function showCityPicker() {
  const byCountry = new Map();
  for (const c of CITIES) {
    if (!byCountry.has(c.country)) byCountry.set(c.country, []);
    byCountry.get(c.country).push(c);
  }
  const groups = [...byCountry.entries()]
    .map(([code, cities]) => ({
      label: countryName(code, lang()),
      items: cities.sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({ id: c.name, label: c.name, keywords: `${countryName(code, 'en')} ${code}` })),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, lang()));
  openPicker({
    title: t('chooseCity'),
    placeholder: t('searchCities'),
    closeLabel: t('close'),
    emptyLabel: t('noMatches'),
    selected: st.city?.name ?? null,
    action: navigator.geolocation ? { label: t('useMyLocation'), sub: '', onClick: locate } : null,
    groups,
    onPick: (name) => {
      const c = CITIES.find((x) => x.name === name);
      if (c) setPosition(c.lat, c.lon, c);
    },
  });
}

$('btn-city').addEventListener('click', showCityPicker);

// ------------------------------------------------------------- sensor

function onMotion(e) {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x === null) return;
  const nowS = serverNowMs() / 1000;
  if (!st.detector) {
    // DeviceMotionEvent.interval is in ms (older Safari reported seconds).
    let interval = e.interval;
    if (!(interval > 0)) interval = 16.7;
    else if (interval < 1) interval *= 1000;
    st.fs = Math.max(20, Math.min(200, Math.round(1000 / interval)));
    st.detector = new PhoneDetector({ fs: st.fs, model });
    $('rate').textContent = `${n(st.fs)} Hz`;
  }
  st.lastSample = nowS;
  for (const ev of st.detector.push(nowS, a.x, a.y, a.z)) handleDetector(ev);
}

function handleDetector(ev) {
  if (ev.type === 'armed' || ev.type === 'disarmed') {
    st.armed = ev.type === 'armed';
    setStatus(st.armed ? 'armed' : 'paused');
    heartbeat();
  } else if (ev.type === 'trigger' && st.pos) {
    st.lastTrigger = ev.t;
    $('last').textContent = new Date(ev.t * 1000).toLocaleTimeString(lang() === 'fa' ? 'fa-IR' : 'en-GB');
    post('trigger', { id: st.id, lat: st.pos.lat, lon: st.pos.lon, t: Math.round(ev.t * 1000), p: ev.p, pga: ev.pga });
  } else if (ev.type === 'amp') {
    post('amp', { id: st.id, t: Math.round(ev.t * 1000), at: ev.at, peak: ev.peak });
  }
}

function setStatus(kind) {
  const word = $('status-word');
  const hint = $('status-hint');
  const map = { armed: ['listening', 'listeningHint'], settling: ['settling', 'settlingHint'], paused: ['moved', 'movedHint'], none: ['noSensor', 'noSensorHint'] };
  const [w, h] = map[kind];
  word.dataset.t = w;
  hint.dataset.t = h;
  word.textContent = t(w);
  hint.textContent = t(h);
  word.className = `word ${kind === 'armed' ? 'armed' : kind === 'paused' ? 'paused' : ''}`;
}

async function motionAllowed() {
  if (typeof DeviceMotionEvent === 'undefined') return false;
  if (typeof DeviceMotionEvent.requestPermission !== 'function') return true;
  try {
    return (await DeviceMotionEvent.requestPermission()) === 'granted';
  } catch {
    return false;
  }
}

async function start() {
  $('btn-start').disabled = true;
  // Ask for the sensor first: on iPhones the permission prompt only works
  // straight from the tap.
  const motion = await motionAllowed();
  try {
    st.audio = new (window.AudioContext || window.webkitAudioContext)();
  } catch {
    st.audio = null;
  }
  try {
    await navigator.wakeLock?.request('screen');
  } catch {
    /* not supported */
  }
  $('intro').hidden = true;
  $('live').hidden = false;
  st.id = deviceId();
  // Alerts work even on a phone that can't be a sensor.
  listen();
  await syncClock();
  locate();
  setInterval(heartbeat, 60000);
  drawTrace();
  if (!motion) {
    setStatus('none');
    return;
  }
  setStatus('settling');
  window.addEventListener('devicemotion', onMotion);
  setTimeout(() => {
    if (!st.lastSample) setStatus('none');
  }, 3000);
}

$('btn-start').addEventListener('click', start);

// ------------------------------------------------------------- the trace

function drawTrace() {
  const c = $('trace');
  const ctx = c.getContext('2d');
  const r = c.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (c.width !== Math.round(r.width * dpr)) {
    c.width = Math.round(r.width * dpr);
    c.height = Math.round(r.height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = r.width;
  const H = r.height;
  const cs = getComputedStyle(document.documentElement);
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = cs.getPropertyValue('--tick');
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= 10; i++) {
    const x = (i / 10) * W;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
  }
  ctx.moveTo(0, H / 2);
  ctx.lineTo(W, H / 2);
  ctx.stroke();
  const det = st.detector;
  if (det && det.n > 10) {
    const len = Math.min(det.cap, Math.round(det.fs * 6));
    const w = det.recent(len);
    let peak = 0.05;
    for (let i = 0; i < w.v.length; i++) peak = Math.max(peak, Math.abs(w.v[i]));
    ctx.strokeStyle = cs.getPropertyValue('--trace');
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < w.v.length; i++) {
      const x = (i / (len - 1)) * W;
      const y = H / 2 - (w.v[i] / peak) * (H / 2 - 4);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    const mg = (det.noiseLevel / 9.80665) * 1000;
    $('noise').textContent = `${n(mg.toFixed(2))} mg`;
  }
  requestAnimationFrame(drawTrace);
}

// ------------------------------------------------------------- alerts

function listen() {
  const es = new EventSource('/api/alerts');
  es.onopen = () => setOnline(true);
  es.onerror = () => setOnline(false);
  es.addEventListener('alert', (e) => onAlert(JSON.parse(e.data)));
}

function onAlert(w) {
  const key = `${w.eventId}:${w.version}`;
  if (st.seen.has(key)) return;
  st.seen.add(key);
  if (w.type === 'cancel') {
    if (st.alert && st.alert.eventId === w.eventId) showCancelled();
    return;
  }
  if (!st.pos) return;
  if (serverNowMs() - w.issuedAt > 120000) return;
  const a = alertFromWire(w);
  const lw = localWarning(a, st.pos, serverNowMs() / 1000);
  if (!lw.tier) return;
  const upgrade = st.alert && st.alert.eventId === w.eventId;
  st.alert = { ...a, lw, drill: Boolean(w.drill) };
  showAlert(upgrade);
}

function showAlert(upgrade = false) {
  const a = st.alert;
  const el = $('alert');
  el.hidden = false;
  el.className = `alert ${a.lw.tier === 'action' ? '' : 'aware'}`;
  $('alert-title').textContent = t(a.lw.tier === 'action' ? 'alertAction' : 'alertAware');
  $('alert-line').textContent = t(a.lw.tier === 'action' ? 'alertActionLine' : 'alertAwareLine');
  $('alert-drill').hidden = !a.drill;
  $('alert-meta').textContent = t('magnitudeNear', a.mw.toFixed(1), Math.round(a.lw.epiKm));
  if (!upgrade) alarm(a.lw.tier);
  tickAlert();
}

function tickAlert() {
  const a = st.alert;
  if (!a || $('alert').hidden || $('alert').classList.contains('cancelled')) return;
  const left = a.lw.sArrival - serverNowMs() / 1000;
  if (left > 0) {
    $('alert-lead').textContent = t('shakingIn');
    $('alert-num').textContent = n(Math.ceil(left));
    $('alert-unit').textContent = t('seconds');
  } else {
    $('alert-lead').textContent = '';
    $('alert-num').textContent = '';
    $('alert-unit').textContent = t('shakingNow');
  }
  setTimeout(tickAlert, 100);
}

function showCancelled() {
  const el = $('alert');
  el.hidden = false;
  el.className = 'alert cancelled';
  $('alert-title').textContent = t('cancelledTitle');
  $('alert-line').textContent = t('cancelledLine');
}

function alarm(tier) {
  try {
    // Browsers only allow vibration after the user has touched the page.
    if (!navigator.userActivation || navigator.userActivation.hasBeenActive) {
      navigator.vibrate?.(tier === 'action' ? [500, 200, 500, 200, 500, 200, 500] : [300, 200, 300]);
    }
  } catch {
    /* no vibration */
  }
  const ctx = st.audio;
  if (!ctx) return;
  ctx.resume?.();
  const start = ctx.currentTime + 0.05;
  const beeps = tier === 'action' ? 10 : 3;
  for (let i = 0; i < beeps; i++) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'square';
    o.frequency.value = i % 2 ? 740 : 988;
    g.gain.setValueAtTime(0.0001, start + i * 0.42);
    g.gain.exponentialRampToValueAtTime(0.25, start + i * 0.42 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, start + i * 0.42 + 0.32);
    o.connect(g).connect(ctx.destination);
    o.start(start + i * 0.42);
    o.stop(start + i * 0.42 + 0.34);
  }
}

$('btn-dismiss').addEventListener('click', () => {
  $('alert').hidden = true;
  st.alert = null;
  // After a drill opened from a link, go back to the start screen.
  if (st.drillOnly) {
    st.drillOnly = false;
    $('live').hidden = true;
    $('intro').hidden = false;
  }
});

$('btn-drill').addEventListener('click', () => {
  const here = st.pos || { lat: 34.05, lon: -118.24 };
  const epi = destination(here.lat, here.lon, 300, 45);
  const nowS = serverNowMs() / 1000;
  const a = { eventId: 'drill', version: 1, issuedAt: nowS, lat: epi.lat, lon: epi.lon, depthKm: 10, t0: nowS - 3, mw: 6.6, mwAlert: 6.8, radiusAwareKm: 300, radiusActionKm: 150 };
  st.alert = { ...a, lw: localWarning(a, here, nowS), drill: true };
  showAlert();
});

// ------------------------------------------------------------- language

bindLanguageSelect($('lang'));
setLang(lang());

// Ready: only now can the button do anything.
$('btn-start').disabled = false;

// /phone#drill opens straight into a practice alert (for demos and docs).
if (location.hash === '#drill') {
  st.drillOnly = true;
  $('intro').hidden = true;
  $('live').hidden = false;
  $('btn-drill').click();
}
