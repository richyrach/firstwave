// Deterministic random numbers.
//
// Every simulation in Firstwave is reproducible from a seed: same seed, same
// earthquake, same phones, same noise, same result. Streams can be forked by
// label so that adding a phone doesn't change the noise of every other phone.

/** FNV-1a 32-bit hash of a string. */
export function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function splitmix32(seed) {
  let a = seed | 0;
  return function next() {
    a = (a + 0x9e3779b9) | 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97);
    t ^= t >>> 15;
    return t >>> 0;
  };
}

function rotl(x, k) {
  return (x << k) | (x >>> (32 - k));
}

/** xoshiro128** generator, seeded through splitmix32. */
export class Rng {
  constructor(seed = 1) {
    const s = typeof seed === 'string' ? hashString(seed) : seed >>> 0;
    this.seed = s;
    const sm = splitmix32(s);
    this.state = new Uint32Array([sm(), sm(), sm(), sm()]);
    if (this.state.every((v) => v === 0)) this.state[0] = 1;
    this._spare = null;
  }

  /** Uniform 32-bit unsigned integer. */
  nextU32() {
    const s = this.state;
    const result = Math.imul(rotl(Math.imul(s[1], 5), 7), 9) >>> 0;
    const t = s[1] << 9;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 11);
    return result;
  }

  /** Uniform in [0, 1). */
  next() {
    return this.nextU32() / 4294967296;
  }

  uniform(a = 0, b = 1) {
    return a + (b - a) * this.next();
  }

  /** Integer in [a, b] inclusive. */
  int(a, b) {
    return a + Math.floor(this.next() * (b - a + 1));
  }

  bool(p = 0.5) {
    return this.next() < p;
  }

  /** Standard normal via the polar Box–Muller method. */
  normal(mu = 0, sigma = 1) {
    if (this._spare !== null) {
      const v = this._spare;
      this._spare = null;
      return mu + sigma * v;
    }
    let u;
    let v;
    let s;
    do {
      u = this.next() * 2 - 1;
      v = this.next() * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const m = Math.sqrt((-2 * Math.log(s)) / s);
    this._spare = v * m;
    return mu + sigma * u * m;
  }

  /** Log-normal with the given median and natural-log standard deviation. */
  lognormal(median, sigmaLn) {
    return median * Math.exp(sigmaLn * this.normal());
  }

  exponential(rate) {
    return -Math.log(1 - this.next()) / rate;
  }

  /** Poisson-distributed count. */
  poisson(lambda) {
    if (lambda <= 0) return 0;
    if (lambda < 30) {
      const L = Math.exp(-lambda);
      let k = 0;
      let p = 1;
      do {
        k++;
        p *= this.next();
      } while (p > L);
      return k - 1;
    }
    return Math.max(0, Math.round(this.normal(lambda, Math.sqrt(lambda))));
  }

  pick(arr) {
    return arr[Math.floor(this.next() * arr.length)];
  }

  /** Index chosen with probability proportional to weights[i]. */
  weightedIndex(weights) {
    let total = 0;
    for (const w of weights) total += w;
    let r = this.next() * total;
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i];
      if (r < 0) return i;
    }
    return weights.length - 1;
  }

  /** Fisher–Yates shuffle, in place. */
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /**
   * An independent stream derived from this generator's seed and a label.
   * Forks don't consume the parent's state, so they are stable no matter
   * how much the parent has been used.
   */
  fork(label) {
    return new Rng(hashString(`${this.seed}:${label}`));
  }
}
