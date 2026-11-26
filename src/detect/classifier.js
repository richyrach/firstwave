// A tiny neural network that decides "earthquake or not" on the phone.
//
// Two layers, a handful of hidden units, trained from scratch on simulated
// examples (tools/train-detector.js). Small enough to run on any phone in
// microseconds, and its weights are plain JSON anyone can inspect.

import { Rng } from '../core/rng.js';

export function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

/** Per-feature standardisation (z-scores). */
export class Standardizer {
  constructor(mean, std) {
    this.mean = mean;
    this.std = std.map((s) => (s > 1e-9 ? s : 1));
  }

  apply(x) {
    return x.map((v, i) => (v - this.mean[i]) / this.std[i]);
  }

  static fit(X) {
    const p = X[0].length;
    const mean = new Array(p).fill(0);
    const std = new Array(p).fill(0);
    for (const row of X) row.forEach((v, i) => (mean[i] += v));
    mean.forEach((_, i) => (mean[i] /= X.length));
    for (const row of X) row.forEach((v, i) => (std[i] += (v - mean[i]) ** 2));
    std.forEach((_, i) => (std[i] = Math.sqrt(std[i] / Math.max(1, X.length - 1))));
    return new Standardizer(mean, std);
  }

  toJSON() {
    return { mean: this.mean, std: this.std };
  }
}

/** Multi-layer perceptron: input → tanh hidden layer → sigmoid output. */
export class Mlp {
  constructor({ w1, b1, w2, b2 }) {
    this.w1 = w1; // hidden × input
    this.b1 = b1; // hidden
    this.w2 = w2; // hidden
    this.b2 = b2; // scalar
  }

  static random(nIn, nHidden, rng) {
    const s1 = Math.sqrt(1 / nIn);
    const s2 = Math.sqrt(1 / nHidden);
    return new Mlp({
      w1: Array.from({ length: nHidden }, () => Array.from({ length: nIn }, () => rng.normal(0, s1))),
      b1: new Array(nHidden).fill(0),
      w2: Array.from({ length: nHidden }, () => rng.normal(0, s2)),
      b2: 0,
    });
  }

  forward(x) {
    const h = this.w1.map((row, j) => {
      let s = this.b1[j];
      for (let i = 0; i < x.length; i++) s += row[i] * x[i];
      return Math.tanh(s);
    });
    let o = this.b2;
    for (let j = 0; j < h.length; j++) o += this.w2[j] * h[j];
    return { h, p: sigmoid(o) };
  }

  predict(x) {
    return this.forward(x).p;
  }

  /**
   * Train with binary cross-entropy and Adam. X must already be standardised.
   * Returns the per-epoch loss history.
   */
  train(X, y, { epochs = 400, lr = 0.01, l2 = 1e-4, batch = 64, rng = new Rng(7), classWeight = null } = {}) {
    const nH = this.w1.length;
    const nIn = this.w1[0].length;
    const params = [this.w1.flat(), this.b1.slice(), this.w2.slice(), [this.b2]];
    const shapes = params.map((p) => p.length);
    const flat = new Float64Array(shapes.reduce((a, b) => a + b, 0));
    let off = 0;
    for (const p of params) {
      flat.set(p, off);
      off += p.length;
    }
    const m = new Float64Array(flat.length);
    const v = new Float64Array(flat.length);
    const b1Off = nH * nIn;
    const w2Off = b1Off + nH;
    const b2Off = w2Off + nH;
    const pos = y.reduce((a, b) => a + b, 0);
    const wPos = classWeight ? classWeight[1] : y.length / (2 * Math.max(1, pos));
    const wNeg = classWeight ? classWeight[0] : y.length / (2 * Math.max(1, y.length - pos));
    const order = X.map((_, i) => i);
    const history = [];
    let step = 0;
    const beta1 = 0.9;
    const beta2 = 0.999;

    for (let epoch = 0; epoch < epochs; epoch++) {
      rng.shuffle(order);
      let loss = 0;
      for (let start = 0; start < order.length; start += batch) {
        const grad = new Float64Array(flat.length);
        const idx = order.slice(start, start + batch);
        for (const i of idx) {
          const x = X[i];
          const hid = new Float64Array(nH);
          for (let j = 0; j < nH; j++) {
            let s = flat[b1Off + j];
            for (let k = 0; k < nIn; k++) s += flat[j * nIn + k] * x[k];
            hid[j] = Math.tanh(s);
          }
          let o = flat[b2Off];
          for (let j = 0; j < nH; j++) o += flat[w2Off + j] * hid[j];
          const p = sigmoid(o);
          const w = y[i] ? wPos : wNeg;
          loss += -w * (y[i] ? Math.log(p + 1e-12) : Math.log(1 - p + 1e-12));
          const dO = w * (p - y[i]);
          grad[b2Off] += dO;
          for (let j = 0; j < nH; j++) {
            grad[w2Off + j] += dO * hid[j];
            const dH = dO * flat[w2Off + j] * (1 - hid[j] * hid[j]);
            grad[b1Off + j] += dH;
            for (let k = 0; k < nIn; k++) grad[j * nIn + k] += dH * x[k];
          }
        }
        step++;
        const scale = 1 / idx.length;
        for (let q = 0; q < flat.length; q++) {
          const g = grad[q] * scale + l2 * flat[q];
          m[q] = beta1 * m[q] + (1 - beta1) * g;
          v[q] = beta2 * v[q] + (1 - beta2) * g * g;
          const mh = m[q] / (1 - beta1 ** step);
          const vh = v[q] / (1 - beta2 ** step);
          flat[q] -= (lr * mh) / (Math.sqrt(vh) + 1e-8);
        }
      }
      history.push(loss / X.length);
    }

    for (let j = 0; j < nH; j++) {
      for (let k = 0; k < nIn; k++) this.w1[j][k] = flat[j * nIn + k];
      this.b1[j] = flat[b1Off + j];
      this.w2[j] = flat[w2Off + j];
    }
    this.b2 = flat[b2Off];
    return history;
  }

  toJSON() {
    return { w1: this.w1, b1: this.b1, w2: this.w2, b2: this.b2 };
  }
}

/** A trained detector model: standardiser + network + decision threshold. */
export class DetectorModel {
  constructor({ standardizer, net, threshold = 0.5, meta = {} }) {
    this.standardizer = standardizer;
    this.net = net;
    this.threshold = threshold;
    this.meta = meta;
  }

  score(features) {
    return this.net.predict(this.standardizer.apply(features));
  }

  static fromJSON(json) {
    return new DetectorModel({
      standardizer: new Standardizer(json.standardizer.mean, json.standardizer.std),
      net: new Mlp(json.net),
      threshold: json.threshold ?? 0.5,
      meta: json.meta || {},
    });
  }

  toJSON() {
    return { standardizer: this.standardizer.toJSON(), net: this.net.toJSON(), threshold: this.threshold, meta: this.meta };
  }
}

/**
 * Hand-set fallback used before any training: a single "hidden unit"
 * network that prefers sustained, non-spiky, well-above-noise motion.
 */
export const FALLBACK_MODEL = DetectorModel.fromJSON({
  standardizer: {
    mean: [-1.5, 0.6, 0, 12, 0.6, 0.45, -2, -2, 0, 0.35],
    std: [0.5, 0.4, 0.5, 6, 0.3, 0.15, 0.5, 0.5, 0.4, 0.2],
  },
  net: {
    w1: [[0.3, 0.8, 0.2, -0.3, -1.2, -0.9, 0.3, 0.4, 0.6, 1.2]],
    b1: [0],
    w2: [3],
    b2: -0.3,
  },
  threshold: 0.5,
  meta: { name: 'fallback (untrained)' },
});
