// The detector must keep producing exactly the events recorded in the
// shared test vectors. If you change the detector on purpose, regenerate
// them with `node tools/export-vectors.js` and say why in the commit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PhoneDetector } from '../src/detect/detector.js';
import { DetectorModel } from '../src/detect/classifier.js';
import detectorJson from '../models/detector.js';

const vectors = JSON.parse(readFileSync(new URL('../models/vectors/detector.json', import.meta.url), 'utf8'));
const model = DetectorModel.fromJSON(detectorJson);

for (const c of vectors.cases) {
  test(`test vector: ${c.name}`, () => {
    const det = new PhoneDetector({ fs: c.fs, model });
    const got = [];
    for (const [t, x, y, z] of c.samples) got.push(...det.push(t, x, y, z));
    assert.equal(got.length, c.events.length, `events: ${got.map((e) => e.type).join(', ')}`);
    c.events.forEach((want, i) => {
      assert.equal(got[i].type, want.type);
      assert.ok(Math.abs(got[i].t - want.t) < 1e-9, `${want.type} time`);
      if (want.p !== undefined) assert.ok(Math.abs(got[i].p - want.p) < 1e-9, 'score');
      if (want.peak !== undefined) assert.ok(Math.abs(got[i].peak - want.peak) < 1e-9, 'peak');
    });
  });
}

test('the vectors cover the cases that matter', () => {
  const kinds = vectors.cases.map((c) => c.events.map((e) => e.type));
  assert.ok(kinds.some((k) => k.includes('trigger')), 'an earthquake trigger');
  assert.ok(kinds.some((k) => k.includes('disarmed')), 'a phone picked up');
  assert.ok(kinds.every((k) => k.includes('armed')), 'every phone arms first');
});
