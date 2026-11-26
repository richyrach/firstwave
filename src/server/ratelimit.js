// Token-bucket rate limiting, per key (an IP address, a device id).
//
// A real phone sends a heartbeat every minute and a handful of messages per
// earthquake. Anything far above that is a bug or an attack.

export class RateLimiter {
  constructor({ rate = 10, burst = 20, idleMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
    this.rate = rate;
    this.burst = burst;
    this.idleMs = idleMs;
    this.now = now;
    this.buckets = new Map();
    this.lastSweep = now();
  }

  /** True if the request is allowed (and consumes a token). */
  take(key, cost = 1) {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: this.burst, at: t };
      this.buckets.set(key, b);
    }
    b.tokens = Math.min(this.burst, b.tokens + ((t - b.at) / 1000) * this.rate);
    b.at = t;
    if (t - this.lastSweep > this.idleMs) this.sweep(t);
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  }

  sweep(t = this.now()) {
    for (const [k, b] of this.buckets) if (t - b.at > this.idleMs) this.buckets.delete(k);
    this.lastSweep = t;
  }
}
