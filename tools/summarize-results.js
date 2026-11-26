#!/usr/bin/env node
// Turn docs/RESULTS.md (one row per run) into the per-earthquake summary
// table used in the README: seeds pooled, nothing cherry-picked.

import { readFileSync } from 'node:fs';

const md = readFileSync(new URL('../docs/RESULTS.md', import.meta.url), 'utf8');
const rows = md
  .split('\n')
  .filter((l) => l.startsWith('| ') && /\(seed \d+\)/.test(l))
  .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()))
  .filter((c) => c.length >= 13);

const num = (s) => {
  const m = /−?-?[\d.]+/.exec(s.replace('−', '-'));
  return m ? Number(m[0].replace('−', '-')) : NaN;
};
const groups = new Map();
for (const c of rows) {
  const name = c[0].replace(/ \(seed \d+\)$/, '');
  if (!groups.has(name)) groups.set(name, []);
  groups.get(name).push(c);
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const perRun = Number((/(\d+) phones per run/.exec(md) || [])[1] || NaN);
console.log('| Earthquake | First alert | Epicentre error | People who needed cover: warned in time · late · missed | Median warning | Told to take cover for weak shaking | False alerts |');
console.log('|---|---|---|---|---|---|---|');
for (const [name, rs] of groups) {
  const detected = rs.filter((c) => !c[2].startsWith('not'));
  const first = detected.length ? `${mean(detected.map((c) => num(c[2]))).toFixed(1)} s` : 'not detected';
  const loc = detected.length ? `${mean(detected.map((c) => num(c[3]))).toFixed(1)} km` : '—';
  const need = rs.reduce((a, c) => a + num(c[6]), 0);
  const pooled = (col) => (need ? Math.round(rs.reduce((a, c) => a + (num(c[col]) / 100) * num(c[6]), 0) / need * 100) : NaN);
  const warn = rs.map((c) => num(c[10])).filter(Number.isFinite);
  const over = rs.reduce((a, c) => a + num(c[11]), 0);
  const phones = rs.length;
  const fe = rs.reduce((a, c) => a + num(c[12]), 0);
  const overPct = Number.isFinite(perRun) ? `${((100 * over) / (perRun * phones)).toFixed(1)}% of phones` : `${over} phones`;
  console.log(`| ${name} | ${first} | ${loc} | ${need ? `${pooled(7)}% · ${pooled(8)}% · ${pooled(9)}%` : 'nobody'} | ${warn.length ? `${mean(warn).toFixed(1)} s` : '—'} | ${overPct} | ${fe} in ${phones} runs |`);
}
