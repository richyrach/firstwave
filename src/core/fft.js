// Radix-2 fast Fourier transform, in place on separate real/imag arrays.
//
// Used to synthesise ground motion (shaping noise to a seismic spectrum) and
// to measure spectra in tests and features.

export function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

export function isPow2(n) {
  return n > 0 && (n & (n - 1)) === 0;
}

const twiddleCache = new Map();

function twiddles(n) {
  let t = twiddleCache.get(n);
  if (!t) {
    const cos = new Float64Array(n / 2);
    const sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / n);
      sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    t = { cos, sin };
    if (twiddleCache.size > 32) twiddleCache.clear();
    twiddleCache.set(n, t);
  }
  return t;
}

/**
 * In-place FFT. Forward uses e^{-2πi kn/N}. The inverse divides by N, so
 * fft(fft(x), inverse) returns x.
 */
export function fft(re, im, inverse = false) {
  const n = re.length;
  if (!isPow2(n)) throw new RangeError(`FFT length must be a power of two, got ${n}`);
  if (im.length !== n) throw new RangeError('Real and imaginary parts must have the same length');

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }

  const { cos, sin } = twiddles(n);
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step];
        const wi = sign * sin[k * step];
        const a = start + k;
        const b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/**
 * One-sided amplitude spectrum of a real signal, zero-padded to a power of
 * two. Returns { freq, amp } where amp approximates the continuous Fourier
 * amplitude |X(f)| = dt * |DFT| (same units as the signal times seconds).
 */
export function amplitudeSpectrum(signal, dt) {
  const n = nextPow2(signal.length);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(signal);
  fft(re, im);
  const half = n / 2 + 1;
  const freq = new Float64Array(half);
  const amp = new Float64Array(half);
  const df = 1 / (n * dt);
  for (let k = 0; k < half; k++) {
    freq[k] = k * df;
    amp[k] = dt * Math.hypot(re[k], im[k]);
  }
  return { freq, amp, df };
}

/** Frequency (Hz) of the largest spectral peak above fMin. */
export function dominantFrequency(signal, dt, fMin = 0.2) {
  const { freq, amp } = amplitudeSpectrum(signal, dt);
  let best = 0;
  let bestF = 0;
  for (let k = 1; k < freq.length; k++) {
    if (freq[k] < fMin) continue;
    if (amp[k] > best) {
      best = amp[k];
      bestF = freq[k];
    }
  }
  return bestF;
}
