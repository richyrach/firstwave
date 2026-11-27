import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS, LANGS, toFa } from '../web/shared/i18n.js';
import '../web/shared/strings-web.js';

test('every language has every string, of the same kind', () => {
  const keys = Object.keys(STRINGS.en).sort();
  for (const { code } of LANGS) {
    assert.ok(STRINGS[code], `missing language ${code}`);
    assert.deepEqual(Object.keys(STRINGS[code]).sort(), keys, `${code} has a different set of strings`);
    for (const k of keys) {
      assert.equal(typeof STRINGS[code][k], typeof STRINGS.en[k], `${code}.${k} has the wrong type`);
      if (typeof STRINGS[code][k] === 'function') assert.equal(typeof STRINGS[code][k](3, 4), 'string');
      else assert.ok(STRINGS[code][k].length > 0, `${code}.${k} is empty`);
    }
  }
});

test('Persian digits', () => {
  assert.equal(toFa('12.5'), '۱۲٫۵');
});
