#!/usr/bin/env node
// Count lines honestly.
//
//   node tools/loc.js [--json]
//
// Splits the project into code, tests, generated models and docs, and for
// code counts only lines that do something: no blank lines, no comment-only
// lines. Generated files (trained models) are reported separately because
// nobody wrote them by hand.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['.git', 'node_modules', 'dist', '.claude', 'coverage', 'build', '.gradle']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function category(rel) {
  // Data files outside the engine are generated (trained models, benchmark
  // output, resources exported for the apps): nobody wrote them by hand.
  if (extname(rel) === '.json' && !rel.startsWith('src/')) return 'generated';
  if (rel.startsWith('android/')) return 'android';
  if (rel.startsWith('test/')) return 'tests';
  if (rel.startsWith('models/')) return 'generated';
  if (extname(rel) === '.md') return 'docs';
  if (rel.startsWith('web/')) return 'interface';
  if (rel.startsWith('src/') || rel.startsWith('bin/') || rel.startsWith('tools/') || rel.startsWith('data/')) return 'engine';
  return 'other';
}

/** { total, blank, comment, code } for one file. */
export function countLines(text, ext) {
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  let blank = 0;
  let comment = 0;
  let code = 0;
  let inBlock = false;
  const block = ext === '.html' ? ['<!--', '-->'] : ['/*', '*/'];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      blank++;
      continue;
    }
    if (ext === '.md' || ext === '.json' || ext === '.svg') {
      code++;
      continue;
    }
    if (inBlock) {
      comment++;
      if (line.includes(block[1])) inBlock = false;
      continue;
    }
    if (line.startsWith(block[0])) {
      comment++;
      if (!line.includes(block[1], block[0].length)) inBlock = true;
      continue;
    }
    if (['.js', '.mjs', '.kt', '.kts'].includes(ext) && line.startsWith('//')) {
      comment++;
      continue;
    }
    code++;
  }
  return { total: lines.length, blank, comment, code };
}

const files = walk(root).filter((p) => ['.js', '.mjs', '.kt', '.kts', '.css', '.html', '.md', '.json', '.svg'].includes(extname(p)));
const rows = {};
for (const p of files) {
  const rel = relative(root, p).replace(/\\/g, '/');
  const cat = category(rel);
  const c = countLines(readFileSync(p, 'utf8'), extname(p));
  const r = (rows[cat] ||= { files: 0, total: 0, blank: 0, comment: 0, code: 0 });
  r.files++;
  r.total += c.total;
  r.blank += c.blank;
  r.comment += c.comment;
  r.code += c.code;
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  const order = ['engine', 'interface', 'android', 'tests', 'docs', 'other', 'generated'];
  const label = { engine: 'Engine (src, bin, tools, data)', interface: 'Interface (web)', android: 'Android app (Kotlin)', tests: 'Tests', docs: 'Docs (markdown)', generated: 'Generated (not counted)', other: 'Other' };
  console.log('                                  files    lines   blank  comment   code');
  let sum = { files: 0, total: 0, blank: 0, comment: 0, code: 0 };
  for (const k of order) {
    const r = rows[k];
    if (!r) continue;
    console.log(`${label[k].padEnd(32)} ${String(r.files).padStart(6)} ${String(r.total).padStart(8)} ${String(r.blank).padStart(7)} ${String(r.comment).padStart(8)} ${String(r.code).padStart(6)}`);
    if (k !== 'generated') for (const f of Object.keys(sum)) sum[f] += r[f];
  }
  console.log(`${'Hand-written total'.padEnd(32)} ${String(sum.files).padStart(6)} ${String(sum.total).padStart(8)} ${String(sum.blank).padStart(7)} ${String(sum.comment).padStart(8)} ${String(sum.code).padStart(6)}`);
}
