// Digital filters that run sample by sample, the way a phone processes its
// accelerometer stream: biquads (RBJ cookbook), Butterworth cascades, and
// simple running statistics.

/** Direct-form-I biquad section. */
export class Biquad {
  constructor(b0, b1, b2, a1, a2) {
    this.b0 = b0;
    this.b1 = b1;
    this.b2 = b2;
    this.a1 = a1;
    this.a2 = a2;
    this.reset();
  }

  reset() {
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }

  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }

  static lowpass(fc, fs, q = Math.SQRT1_2) {
    const w = (2 * Math.PI * fc) / fs;
    const cw = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    const a0 = 1 + alpha;
    return new Biquad((1 - cw) / 2 / a0, (1 - cw) / a0, (1 - cw) / 2 / a0, (-2 * cw) / a0, (1 - alpha) / a0);
  }

  static highpass(fc, fs, q = Math.SQRT1_2) {
    const w = (2 * Math.PI * fc) / fs;
    const cw = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    const a0 = 1 + alpha;
    return new Biquad((1 + cw) / 2 / a0, -(1 + cw) / a0, (1 + cw) / 2 / a0, (-2 * cw) / a0, (1 - alpha) / a0);
  }

  /** Band-pass with constant 0 dB peak gain. */
  static bandpass(fc, fs, q = 1) {
    const w = (2 * Math.PI * fc) / fs;
    const cw = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    const a0 = 1 + alpha;
    return new Biquad(alpha / a0, 0, -alpha / a0, (-2 * cw) / a0, (1 - alpha) / a0);
  }
}

/** A chain of filters applied in series. */
export class Cascade {
  constructor(stages) {
    this.stages = stages;
  }

  reset() {
    for (const s of this.stages) s.reset();
  }

  process(x) {
    for (const s of this.stages) x = s.process(x);
    return x;
  }
}

function butterworthQs(order) {
  if (order % 2 !== 0 || order < 2) throw new RangeError('Butterworth order must be even and >= 2');
  const qs = [];
  for (let k = 1; k <= order / 2; k++) {
    qs.push(1 / (2 * Math.cos(((2 * k - 1) * Math.PI) / (2 * order))));
  }
  return qs;
}

export function butterworthLowpass(order, fc, fs) {
  return new Cascade(butterworthQs(order).map((q) => Biquad.lowpass(fc, fs, q)));
}

export function butterworthHighpass(order, fc, fs) {
  return new Cascade(butterworthQs(order).map((q) => Biquad.highpass(fc, fs, q)));
}

/** Band-pass as a high-pass followed by a low-pass. */
export function butterworthBandpass(order, fLow, fHigh, fs) {
  return new Cascade([...butterworthHighpass(order, fLow, fs).stages, ...butterworthLowpass(order, fHigh, fs).stages]);
}

/** First-order low-pass with time constant tau (s), for tracking gravity. */
export class OnePoleLowpass {
  constructor(tau, fs, initial = 0) {
    this.alpha = 1 - Math.exp(-1 / (tau * fs));
    this.y = initial;
    this.primed = false;
  }

  reset(value = 0) {
    this.y = value;
    this.primed = false;
  }

  process(x) {
    if (!this.primed) {
      this.y = x;
      this.primed = true;
      return x;
    }
    this.y += this.alpha * (x - this.y);
    return this.y;
  }
}

/** Run a filter over a whole array (causal). */
export function filterArray(filter, data) {
  const out = new Float64Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = filter.process(data[i]);
  return out;
}

/** Zero-phase filtering: forward, then backward. makeFilter() returns a fresh filter. */
export function filtfilt(makeFilter, data) {
  const fwd = filterArray(makeFilter(), data);
  fwd.reverse();
  const back = filterArray(makeFilter(), fwd);
  back.reverse();
  return back;
}

/** Trapezoidal integration. */
export function integrate(data, dt) {
  const out = new Float64Array(data.length);
  for (let i = 1; i < data.length; i++) out[i] = out[i - 1] + 0.5 * dt * (data[i] + data[i - 1]);
  return out;
}

/** Remove the mean. */
export function demean(data) {
  let s = 0;
  for (const v of data) s += v;
  const m = data.length ? s / data.length : 0;
  const out = new Float64Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] - m;
  return out;
}

/** Remove the least-squares straight line. */
export function detrend(data) {
  const n = data.length;
  if (n < 2) return demean(data);
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sx += i;
    sy += data[i];
    sxx += i * i;
    sxy += i * data[i];
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const icpt = (sy - slope * sx) / n;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = data[i] - (icpt + slope * i);
  return out;
}

/** Ring-buffer moving average over the last `size` samples. */
export class MovingAverage {
  constructor(size) {
    this.size = Math.max(1, Math.round(size));
    this.buf = new Float64Array(this.size);
    this.i = 0;
    this.count = 0;
    this.sum = 0;
  }

  reset() {
    this.buf.fill(0);
    this.i = 0;
    this.count = 0;
    this.sum = 0;
  }

  push(x) {
    if (this.count === this.size) this.sum -= this.buf[this.i];
    else this.count++;
    this.buf[this.i] = x;
    this.sum += x;
    this.i = (this.i + 1) % this.size;
    return this.sum / this.count;
  }

  get value() {
    return this.count ? this.sum / this.count : 0;
  }

  get full() {
    return this.count === this.size;
  }
}

/** Welford running mean and variance. */
export class RunningStats {
  constructor() {
    this.reset();
  }

  reset() {
    this.n = 0;
    this.mean = 0;
    this.m2 = 0;
    this.min = Infinity;
    this.max = -Infinity;
  }

  push(x) {
    this.n++;
    const d = x - this.mean;
    this.mean += d / this.n;
    this.m2 += d * (x - this.mean);
    if (x < this.min) this.min = x;
    if (x > this.max) this.max = x;
  }

  get variance() {
    return this.n > 1 ? this.m2 / (this.n - 1) : 0;
  }

  get std() {
    return Math.sqrt(this.variance);
  }
}
