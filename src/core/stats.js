// Small statistics toolkit: robust summaries and signal features.

export function sum(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
}

export function mean(a) {
  return a.length ? sum(a) / a.length : NaN;
}

export function variance(a) {
  if (a.length < 2) return 0;
  const m = mean(a);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - m) ** 2;
  return s / (a.length - 1);
}

export function std(a) {
  return Math.sqrt(variance(a));
}

export function rms(a) {
  if (!a.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * a[i];
  return Math.sqrt(s / a.length);
}

export function peakAbs(a) {
  let p = 0;
  for (let i = 0; i < a.length; i++) {
    const v = Math.abs(a[i]);
    if (v > p) p = v;
  }
  return p;
}

function sorted(a) {
  return Float64Array.from(a).sort();
}

/** Quantile with linear interpolation (q in [0, 1]). */
export function quantile(a, q) {
  if (!a.length) return NaN;
  const s = sorted(a);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export function median(a) {
  return quantile(a, 0.5);
}

export function iqr(a) {
  if (!a.length) return 0;
  const s = sorted(a);
  const at = (q) => {
    const pos = (s.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  };
  return at(0.75) - at(0.25);
}

/** Median absolute deviation (unscaled). */
export function mad(a) {
  const m = median(a);
  return median(Array.from(a, (v) => Math.abs(v - m)));
}

/** Zero crossings per second. */
export function zeroCrossingRate(a, dt) {
  let z = 0;
  for (let i = 1; i < a.length; i++) {
    if ((a[i - 1] < 0 && a[i] >= 0) || (a[i - 1] >= 0 && a[i] < 0)) z++;
  }
  const dur = (a.length - 1) * dt;
  return dur > 0 ? z / dur : 0;
}

/** Cumulative absolute velocity: integral of |a| dt. */
export function cumulativeAbsoluteVelocity(a, dt) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i]);
  return s * dt;
}

/** Excess kurtosis (0 for a Gaussian; large for spiky signals). */
export function kurtosis(a) {
  const n = a.length;
  if (n < 4) return 0;
  const m = mean(a);
  let m2 = 0;
  let m4 = 0;
  for (let i = 0; i < n; i++) {
    const d = a[i] - m;
    m2 += d * d;
    m4 += d * d * d * d;
  }
  m2 /= n;
  m4 /= n;
  return m2 > 0 ? m4 / (m2 * m2) - 3 : 0;
}

/** Ordinary least squares y = a + b x. */
export function linearFit(x, y) {
  const n = x.length;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sx += x[i];
    sy += y[i];
    sxx += x[i] * x[i];
    sxy += x[i] * y[i];
    syy += y[i] * y[i];
  }
  const den = n * sxx - sx * sx;
  const slope = den !== 0 ? (n * sxy - sx * sy) / den : 0;
  const intercept = (sy - slope * sx) / n;
  const ssTot = syy - (sy * sy) / n;
  let ssRes = 0;
  for (let i = 0; i < n; i++) ssRes += (y[i] - intercept - slope * x[i]) ** 2;
  return { slope, intercept, r2: ssTot > 0 ? 1 - ssRes / ssTot : 1, residualStd: n > 2 ? Math.sqrt(ssRes / (n - 2)) : 0 };
}

/**
 * Least squares for y = X·beta with a few columns, via normal equations and
 * Gaussian elimination. rows: array of feature arrays.
 */
export function leastSquares(rows, y, ridge = 0) {
  const p = rows[0].length;
  const ata = Array.from({ length: p }, () => new Float64Array(p));
  const aty = new Float64Array(p);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let i = 0; i < p; i++) {
      aty[i] += row[i] * y[r];
      for (let j = 0; j < p; j++) ata[i][j] += row[i] * row[j];
    }
  }
  for (let i = 0; i < p; i++) ata[i][i] += ridge;
  return solveLinearSystem(ata, aty);
}

/** Solve A x = b by Gaussian elimination with partial pivoting (A is p x p). */
export function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-14) throw new Error('Singular matrix');
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Weighted median. */
export function weightedMedian(values, weights) {
  const idx = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  let total = 0;
  for (const w of weights) total += w;
  let acc = 0;
  for (const i of idx) {
    acc += weights[i];
    if (acc >= total / 2) return values[i];
  }
  return values[idx[idx.length - 1]];
}

/** Histogram counts over [lo, hi) with n bins. */
export function histogram(a, lo, hi, n) {
  const counts = new Array(n).fill(0);
  const w = (hi - lo) / n;
  for (const v of a) {
    const k = Math.floor((v - lo) / w);
    if (k >= 0 && k < n) counts[k]++;
  }
  return counts;
}
