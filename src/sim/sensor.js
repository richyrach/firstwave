// What a phone's accelerometer actually reports.
//
// A phone is not a seismometer. Its MEMS accelerometer has a noise floor
// around 100–300 µg/√Hz, samples at an uneven ~50 Hz, rounds to a coarse
// step, saturates at a few g, lies at a random angle on a table, and its
// clock is off by tens of milliseconds. All of that is modelled here,
// because the detector has to work with exactly this kind of data.

export const G = 9.80665;

/** Representative accelerometer classes (approximate datasheet figures). */
export const SENSOR_CLASSES = Object.freeze([
  { name: 'budget', weight: 0.35, noiseUgRtHz: 300, rangeG: 4, bits: 12, rates: [50] },
  { name: 'mid', weight: 0.45, noiseUgRtHz: 180, rangeG: 8, bits: 16, rates: [50] },
  { name: 'flagship', weight: 0.2, noiseUgRtHz: 120, rangeG: 16, bits: 16, rates: [50, 100] },
]);

/** Rotate vector v about unit axis u by angle a (radians), Rodrigues' formula. */
export function rotateVector(v, u, a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const d = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  return [
    v[0] * c + (u[1] * v[2] - u[2] * v[1]) * s + u[0] * d * (1 - c),
    v[1] * c + (u[2] * v[0] - u[0] * v[2]) * s + u[1] * d * (1 - c),
    v[2] * c + (u[0] * v[1] - u[1] * v[0]) * s + u[2] * d * (1 - c),
  ];
}

/**
 * Rows are the phone's x, y, z axes written in world (east, north, up)
 * coordinates, so device = R · world.
 */
export function orientationMatrix({ yawDeg = 0, tiltDeg = 0, tiltDirDeg = 0, faceDown = false } = {}) {
  const rad = Math.PI / 180;
  let axes = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  if (faceDown) axes = axes.map((v) => rotateVector(v, [1, 0, 0], Math.PI));
  axes = axes.map((v) => rotateVector(v, [0, 0, 1], yawDeg * rad));
  const td = tiltDirDeg * rad;
  const tiltAxis = [Math.cos(td), Math.sin(td), 0];
  axes = axes.map((v) => rotateVector(v, tiltAxis, tiltDeg * rad));
  return axes;
}

function apply(R, v) {
  return [
    R[0][0] * v[0] + R[0][1] * v[1] + R[0][2] * v[2],
    R[1][0] * v[0] + R[1][1] * v[1] + R[1][2] * v[2],
    R[2][0] * v[0] + R[2][1] * v[1] + R[2][2] * v[2],
  ];
}

/** Draw a random phone: sensor quality, orientation, coupling, clock error. */
export function samplePhoneSpec(rng) {
  const cls = SENSOR_CLASSES[rng.weightedIndex(SENSOR_CLASSES.map((c) => c.weight))];
  const fs = rng.pick(cls.rates);
  const noiseRms = cls.noiseUgRtHz * 1e-6 * G * Math.sqrt(fs / 2);
  const range = cls.rangeG * G;
  const lsb = (2 * range) / 2 ** cls.bits;
  const flat = rng.bool(0.85);
  const orientation = {
    yawDeg: rng.uniform(0, 360),
    tiltDeg: flat ? Math.abs(rng.normal(0, 3)) : rng.uniform(50, 85),
    tiltDirDeg: rng.uniform(0, 360),
    faceDown: flat && rng.bool(0.25),
  };
  // Clock error after the phone has synced with the server: most are good,
  // some are noticeably off, a few are badly off.
  const u = rng.next();
  const clockSigma = u < 0.85 ? 25 : u < 0.97 ? 150 : 800;
  return {
    sensorClass: cls.name,
    fs,
    noiseRms,
    range,
    lsb,
    orientation,
    rotation: orientationMatrix(orientation),
    bias: [rng.normal(0, 0.05), rng.normal(0, 0.05), rng.normal(0, 0.08)],
    scale: [1 + rng.normal(0, 0.01), 1 + rng.normal(0, 0.01), 1 + rng.normal(0, 0.01)],
    // How much the table, floor and building amplify ground motion.
    coupling: rng.lognormal(1.1, 0.25),
    jitterMs: fs >= 100 ? 0.5 : 2,
    clockErrorMs: rng.normal(0, clockSigma),
  };
}

function interp(arr, x) {
  if (!arr) return 0;
  if (x <= 0) return arr.length ? arr[0] * Math.max(0, 1 + x) : 0;
  const i = Math.floor(x);
  if (i >= arr.length - 1) return i === arr.length - 1 ? arr[i] : 0;
  const w = x - i;
  return arr[i] * (1 - w) + arr[i + 1] * w;
}

/**
 * Render the phone's raw readings between t0 and t1 (seconds, true time).
 *
 * ground: { e, n, z, dt, t0 } world-frame ground acceleration (no gravity).
 * disturbance: same shape, everyday motion of the phone itself (optional).
 * rotations: [{ start, end, axis, angle }] times the phone was picked up.
 *
 * Returns true sample times and device-axis readings in m/s², including
 * gravity, exactly like Android's TYPE_ACCELEROMETER.
 */
export function renderPhone(spec, { ground = null, disturbance = null, rotations = [], t0, t1, rng }) {
  const fs = spec.fs;
  const count = Math.max(0, Math.floor((t1 - t0) * fs));
  const t = new Float64Array(count);
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const z = new Float64Array(count);
  const jitter = spec.jitterMs / 1000;
  let last = -Infinity;
  for (let k = 0; k < count; k++) {
    let tk = t0 + k / fs + (jitter > 0 ? rng.normal(0, jitter) : 0);
    if (tk <= last) tk = last + 1e-4;
    last = tk;
    t[k] = tk;

    let ae = 0;
    let an = 0;
    let az = 0;
    if (ground) {
      const gx = (tk - ground.t0) / ground.dt;
      ae += interp(ground.e, gx) * spec.coupling;
      an += interp(ground.n, gx) * spec.coupling;
      az += interp(ground.z, gx) * spec.coupling;
    }
    if (disturbance) {
      const dx = (tk - disturbance.t0) / disturbance.dt;
      ae += interp(disturbance.e, dx);
      an += interp(disturbance.n, dx);
      az += interp(disturbance.z, dx);
    }
    // Specific force: at rest the sensor reads +g along the world's up axis.
    let world = [ae, an, az + G];
    for (const r of rotations) {
      if (tk > r.start && tk < r.end) {
        const phase = (tk - r.start) / (r.end - r.start);
        world = rotateVector(world, r.axis, r.angle * Math.sin(Math.PI * phase) ** 2);
      }
    }
    const dev = apply(spec.rotation, world);
    const out = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      let v = dev[a] * spec.scale[a] + spec.bias[a] + rng.normal(0, spec.noiseRms);
      v = Math.round(v / spec.lsb) * spec.lsb;
      if (v > spec.range) v = spec.range;
      if (v < -spec.range) v = -spec.range;
      out[a] = v;
    }
    x[k] = out[0];
    y[k] = out[1];
    z[k] = out[2];
  }
  return { t, x, y, z, fs };
}
