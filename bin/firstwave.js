#!/usr/bin/env node
// Firstwave command line.
//
//   firstwave scenarios                       list built-in earthquakes
//   firstwave run <scenario> [--phones 800]   simulate one earthquake end to end
//   firstwave noise [--minutes 10]            hours of everyday life, no earthquake
//   firstwave attack [--devices 60]           fake devices report a fake earthquake
//   firstwave eval [--phones 600 --seeds 1,2] run the benchmark suite, write docs/RESULTS.md
//   firstwave serve [--port 8080]             live server, map and phone client

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SCENARIOS, DEFAULT_SCENARIO, getScenario, customScenario } from '../src/sim/scenarios.js';
import { runScenario } from '../src/eval/run.js';
import { formatRun, formatSuiteMarkdown } from '../src/eval/report.js';
import { findCity } from '../data/cities.js';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[key] = true;
      else {
        flags[key] = next;
        i++;
      }
    } else pos.push(a);
  }
  return { pos, flags };
}

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0] || 'help';
const num = (v, d) => (v === undefined ? d : Number(v));

function scenarioFrom(id) {
  if (id === 'custom') {
    return customScenario({ lat: num(flags.lat), lon: num(flags.lon), depthKm: num(flags.depth, 10), mw: num(flags.mw) });
  }
  return getScenario(id);
}

function noiseCentre() {
  const city = findCity(flags.city || 'Los Angeles');
  if (!city) throw new Error(`Unknown city ${flags.city}`);
  return city;
}

async function main() {
  switch (cmd) {
    case 'scenarios': {
      for (const s of SCENARIOS) {
        console.log(`${s.id.padEnd(18)} M${s.mw.toFixed(1)}  ${s.region.padEnd(12)} ${s.name}`);
      }
      console.log('\nAlso: custom --lat 34.05 --lon -118.25 --mw 6.5 [--depth 10]');
      break;
    }
    case 'run': {
      const sc = scenarioFrom(pos[1] || DEFAULT_SCENARIO);
      const seed = num(flags.seed, 1);
      const r = runScenario(sc, { nPhones: num(flags.phones, 800), seed, radiusKm: num(flags.radius, 250), profile: flags.profile || 'night' });
      if (flags.json) console.log(JSON.stringify(r.metrics, null, 2));
      else {
        console.log(formatRun(r.metrics, { seed }));
        console.log(`\n  (simulated in ${(r.metrics.timing.totalMs / 1000).toFixed(1)} s)`);
      }
      break;
    }
    case 'noise': {
      const minutes = num(flags.minutes, 10);
      const c = noiseCentre();
      const r = runScenario(null, {
        centre: c,
        nPhones: num(flags.phones, 500),
        seed: num(flags.seed, 1),
        radiusKm: num(flags.radius, 60),
        t0: -40,
        t1: minutes * 60,
        profile: flags.profile || 'busy',
        regionalNoise: flags.regional === false ? null : { count: num(flags.regional, 40), radiusKm: 0.5 },
      });
      console.log(formatRun(r.metrics, { title: `${minutes} minutes of everyday life around ${c.name}` }));
      break;
    }
    case 'attack': {
      const c = noiseCentre();
      const established = Boolean(flags.established);
      const r = runScenario(null, {
        centre: c,
        nPhones: num(flags.phones, 500),
        seed: num(flags.seed, 1),
        radiusKm: num(flags.radius, 60),
        t0: -40,
        t1: 90,
        attack: { devices: num(flags.devices, 60), lat: c.lat, lon: c.lon, radiusKm: 25, startS: 10, established },
      });
      const cancels = r.outputs.filter((o) => o.type === 'cancel');
      console.log(`Attack: ${num(flags.devices, 60)} fake ${established ? 'long-registered' : 'newly registered'} devices report a fake earthquake under ${c.name}, among ${r.phones.length} real phones.`);
      console.log(`  Alerts issued: ${r.alerts.length}${r.alerts.length ? ` (first at ${r.alerts[0].issuedAt.toFixed(1)} s)` : ' — attack blocked'}`);
      if (cancels.length) console.log(`  Cancelled at ${cancels[0].issuedAt.toFixed(1)} s: ${cancels[0].reason}`);
      break;
    }
    case 'eval': {
      const phones = num(flags.phones, 600);
      const seeds = String(flags.seeds || '1,2').split(',').map(Number);
      const ids = flags.scenarios ? String(flags.scenarios).split(',').filter((x) => x && x !== 'none') : SCENARIOS.map((s) => s.id);
      const jobs = Math.max(1, num(flags.jobs, 1));
      const minutes = num(flags.minutes, 10);
      let rows = [];
      if (jobs > 1) {
        // Split the work across child processes, one core each, then merge.
        const { spawn } = await import('node:child_process');
        const { tmpdir } = await import('node:os');
        const { readFileSync, rmSync } = await import('node:fs');
        const chunks = Array.from({ length: jobs }, () => []);
        ids.forEach((id, i) => chunks[i % jobs].push(id));
        const parts = chunks.map((c, i) => ({ ids: c, out: join(tmpdir(), `firstwave-eval-${process.pid}-${i}.json`), noise: false }));
        parts.push({ ids: [], out: join(tmpdir(), `firstwave-eval-${process.pid}-noise.json`), noise: true });
        await Promise.all(
          parts.map(
            (p) =>
              new Promise((resolve, reject) => {
                const args = [fileURLToPath(import.meta.url), 'eval', '--scenarios', p.ids.join(',') || 'none', '--seeds', seeds.join(','), '--phones', String(phones), '--minutes', String(minutes), '--json-out', p.out];
                if (!p.noise) args.push('--no-noise');
                const child = spawn(process.execPath, args, { stdio: ['ignore', 'inherit', 'inherit'] });
                child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`eval job failed (${code})`))));
              }),
          ),
        );
        const byId = new Map();
        const noise = [];
        for (const p of parts) {
          for (const r of JSON.parse(readFileSync(p.out, 'utf8'))) {
            if (r.metrics.scenario) byId.set(`${r.metrics.scenario.id}:${r.seed}`, r);
            else noise.push(r);
          }
          rmSync(p.out, { force: true });
        }
        for (const id of ids) for (const seed of seeds) if (byId.has(`${id}:${seed}`)) rows.push(byId.get(`${id}:${seed}`));
        rows.push(...noise);
      } else {
        for (const id of ids) {
          for (const seed of seeds) {
            const r = runScenario(getScenario(id), { nPhones: phones, seed });
            rows.push({ seed, metrics: r.metrics });
            console.log(formatRun(r.metrics, { seed }));
            console.log('');
          }
        }
        if (!flags['no-noise']) {
          for (const seed of seeds) {
            const r = runScenario(null, {
              centre: findCity('Los Angeles'),
              nPhones: phones,
              seed,
              radiusKm: 40,
              t0: -40,
              t1: minutes * 60,
              profile: 'busy',
              regionalNoise: { count: 40, radiusKm: 0.5 },
            });
            const title = `Los Angeles, busy daytime, regional noise (seed ${seed})`;
            rows.push({ seed, metrics: r.metrics, title, minutes });
            console.log(formatRun(r.metrics, { title }));
          }
        }
      }
      rows = rows.map((r) => ({ ...r, metrics: { ...r.metrics, timing: undefined } }));
      if (flags['json-out']) {
        writeFileSync(flags['json-out'], JSON.stringify(rows));
        break;
      }
      const meta = { date: new Date().toISOString().slice(0, 10), phones, seeds };
      const out = join(here, '..', 'docs', 'RESULTS.md');
      writeFileSync(out, formatSuiteMarkdown(rows, meta));
      writeFileSync(join(here, '..', 'docs', 'results.json'), JSON.stringify({ meta, rows }, null, 1));
      console.log(`\nWrote ${out} and docs/results.json`);
      break;
    }
    case 'serve': {
      const { startServer } = await import('../src/server/server.js');
      await startServer({ port: num(flags.port, 8080), host: flags.host || '127.0.0.1', allowSim: !flags['no-sim'], cert: flags.cert || null, key: flags.key || null });
      break;
    }
    default:
      console.log(`Firstwave — earthquake early warning from ordinary phones.

  firstwave scenarios                       list built-in earthquakes
  firstwave run <scenario> [--phones 800]   simulate one earthquake end to end
  firstwave noise [--minutes 10]            everyday life, no earthquake (false-alarm test)
  firstwave attack [--devices 60]           fake devices report a fake earthquake
  firstwave eval [--phones 600 --seeds 1,2 --jobs 4]  benchmark → docs/RESULTS.md
  firstwave serve [--port 8080] [--no-sim]  live server, map and phone client
                  [--host 0.0.0.0 --cert c.pem --key k.pem]  https, for real phones`);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
