// Onset picking.
//
// An STA/LTA trigger fires a little after the wave really arrives, once
// enough energy has built up. The Akaike Information Criterion picker
// (Maeda 1985) finds the sample that best splits a window into "noise
// before" and "signal after", which is usually within a few hundredths of
// a second of the true onset. Better onset times mean better locations.

/**
 * Index in [i0, i1) where AIC(k) = k·ln(var(x[i0..k])) + (n−k)·ln(var(x[k..i1]))
 * is smallest.
 */
export function aicPick(x, i0 = 0, i1 = x.length) {
  i0 = Math.max(0, i0);
  i1 = Math.min(x.length, i1);
  const n = i1 - i0;
  if (n < 6) return i0;
  const s1 = new Float64Array(n + 1);
  const s2 = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const v = x[i0 + i];
    s1[i + 1] = s1[i] + v;
    s2[i + 1] = s2[i] + v * v;
  }
  const varOf = (a, b) => {
    const m = b - a;
    const mean = (s1[b] - s1[a]) / m;
    return Math.max((s2[b] - s2[a]) / m - mean * mean, 1e-20);
  };
  let best = Infinity;
  let bestK = i0;
  for (let k = 2; k < n - 2; k++) {
    const aic = k * Math.log(varOf(0, k)) + (n - k) * Math.log(varOf(k, n));
    if (aic < best) {
      best = aic;
      bestK = i0 + k;
    }
  }
  return bestK;
}
