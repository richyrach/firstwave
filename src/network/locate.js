// Locating an earthquake from phone triggers.
//
// Each triggered phone says "the P-wave reached me at time t". For a guess
// of the epicentre and depth, every phone implies an origin time
// t − traveltime(distance). At the right location those implied origin times
// agree; anywhere else they scatter. We search a grid for the place where
// they agree best, using a robust (capped L1) misfit so a few bad clocks or
// false triggers can't drag the answer.
//
// Phones that stayed silent count too: if the P-wave should already have
// reached a group of armed phones near a candidate epicentre and none of them
// triggered, that candidate is probably wrong. Dense phone networks make this
// a powerful constraint (Google's Android system uses the same idea).

import { LocalProjection } from '../core/geo.js';
import { weightedMedian, quantile } from '../core/stats.js';

export const LOCATE_DEFAULTS = Object.freeze({
  radiusKm: 120,
  stepKm: 4,
  depths: [8, 16],
  tolS: 1.5,
  capS: 3,
  silentWeight: 0.4,
  silentMarginS: 3,
  maxSilent: 150,
});

function evaluate(px, py, depth, o, w, ox, oy, sx, sy, sn, opts, ttP, now, out) {
  const n = o.length;
  const est = out.est;
  const dist = out.dist;
  for (let i = 0; i < n; i++) {
    const d = Math.hypot(ox[i] - px, oy[i] - py);
    dist[i] = d;
    est[i] = o[i] - ttP.time(d, depth);
  }
  const t0 = weightedMedian(Array.from(est.subarray(0, n)), w);
  let cost = 0;
  let inlierCount = 0;
  const inlierDists = [];
  for (let i = 0; i < n; i++) {
    const r = Math.abs(est[i] - t0);
    cost += w[i] * Math.min(r, opts.capS);
    if (r < opts.tolS) {
      inlierCount++;
      inlierDists.push(dist[i]);
    }
  }
  if (sx.length && inlierDists.length) {
    const dRef = quantile(inlierDists, 0.6);
    for (let j = 0; j < sx.length; j++) {
      const d = Math.hypot(sx[j] - px, sy[j] - py);
      if (d < dRef && t0 + ttP.time(d, depth) < now - opts.silentMarginS) cost += opts.silentWeight * Math.min(sn[j], 4);
    }
  }
  return { x: px, y: py, depth, t0, cost, inlierCount };
}

/**
 * obs:    [{ lat, lon, t, w }] P onset times (s) and weights
 * silent: [{ lat, lon, n }] armed cells that did not trigger
 * Returns { lat, lon, depthKm, t0, cost, rmsS, inliers, nInliers }.
 */
export function gridLocate(obs, { ttP, center, now = Infinity, silent = [], ...rest } = {}) {
  const opts = { ...LOCATE_DEFAULTS, ...rest };
  if (!obs.length) return null;
  const proj = new LocalProjection(center.lat, center.lon);
  const n = obs.length;
  const ox = new Float64Array(n);
  const oy = new Float64Array(n);
  const o = new Float64Array(n);
  const w = new Array(n);
  obs.forEach((ob, i) => {
    const p = proj.toXY(ob.lat, ob.lon);
    ox[i] = p.x;
    oy[i] = p.y;
    o[i] = ob.t;
    w[i] = ob.w ?? 1;
  });
  // The silent phones nearest the search centre carry almost all the
  // information; far ones only cost time.
  const sil =
    silent.length > opts.maxSilent
      ? silent
          .map((c) => ({ c, d: (c.lat - center.lat) ** 2 + ((c.lon - center.lon) * Math.cos((center.lat * Math.PI) / 180)) ** 2 }))
          .sort((a, b) => a.d - b.d)
          .slice(0, opts.maxSilent)
          .map((x) => x.c)
      : silent;
  const sx = new Float64Array(sil.length);
  const sy = new Float64Array(sil.length);
  const sn = new Float64Array(sil.length);
  sil.forEach((c, j) => {
    const p = proj.toXY(c.lat, c.lon);
    sx[j] = p.x;
    sy[j] = p.y;
    sn[j] = c.n;
  });
  const scratch = { est: new Float64Array(n), dist: new Float64Array(n) };

  let best = null;
  const tryAt = (x, y, depth) => {
    const r = evaluate(x, y, depth, o, w, ox, oy, sx, sy, sn, opts, ttP, now, scratch);
    if (!best || r.cost < best.cost - 1e-12) best = r;
  };

  const R = opts.radiusKm;
  for (const depth of opts.depths) {
    for (let x = -R; x <= R + 1e-9; x += opts.stepKm) {
      for (let y = -R; y <= R + 1e-9; y += opts.stepKm) {
        if (x * x + y * y <= R * R) tryAt(x, y, depth);
      }
    }
  }
  // Two refinement passes around the best point.
  for (const [span, step] of [
    [opts.stepKm * 1.5, Math.max(0.5, opts.stepKm / 4)],
    [opts.stepKm / 3, Math.max(0.25, opts.stepKm / 12)],
  ]) {
    const c = best;
    const depths = [c.depth - 4, c.depth - 2, c.depth, c.depth + 2, c.depth + 4].filter((d) => d >= 2 && d <= 35);
    for (const depth of depths) {
      for (let x = c.x - span; x <= c.x + span + 1e-9; x += step) {
        for (let y = c.y - span; y <= c.y + span + 1e-9; y += step) tryAt(x, y, depth);
      }
    }
  }

  // Final residuals.
  const res = evaluate(best.x, best.y, best.depth, o, w, ox, oy, sx, sy, sn, opts, ttP, now, scratch);
  const inliers = [];
  let ss = 0;
  for (let i = 0; i < n; i++) {
    const r = scratch.est[i] - res.t0;
    if (Math.abs(r) < opts.tolS) {
      inliers.push(i);
      ss += r * r;
    }
  }
  const ll = proj.toLatLon(best.x, best.y);
  return {
    lat: ll.lat,
    lon: ll.lon,
    depthKm: best.depth,
    t0: res.t0,
    cost: res.cost,
    rmsS: inliers.length ? Math.sqrt(ss / inliers.length) : Infinity,
    inliers,
    nInliers: inliers.length,
  };
}
