# Firstwave development journal

Newest entries at the bottom. Each entry says what was built, what broke,
and what's next, including the parts that didn't work.

---

## 2026-11-26 — Day 1: choosing the problem

**The brief:** build something for humanity, as big and as good as possible,
that belongs on GitHub. The bar: something like Xevia — a whole system with
its own engine, servers and app, not a single tool.

**First idea, dropped:** an open-source step-by-step math tutor that checks
a student's own work line by line (`~/jabr`, parked). Real gap, but too small
a problem for this brief.

**The pick:** earthquake early warning from ordinary phones.

- An earthquake sends out two kinds of waves. P-waves travel at about
  6 km/s and rarely do damage; S-waves travel at about 3.5 km/s and do most
  of it. Detect the P-wave, and the alert (moving at the speed of the
  internet) can arrive before the S-wave. At 50 km from the epicentre that
  is several seconds; at 100 km, more than ten. Enough to get under a table,
  stop a surgery, open fire-station doors, slow a train.
- Phones already contain accelerometers good enough to feel strong shaking.
  Google runs a phone-based warning system on Android, but it is closed.
  UC Berkeley's MyShake is phone-based too. OpenEEW (Grillo, IBM, Linux
  Foundation) is open source, but it needs dedicated sensor hardware.
  I found no open system that turns ordinary phones into a network a city,
  a university or an NGO can run themselves.
- Earthquakes are a global problem. Mexico, Chile, Peru, Ecuador, Haiti, the
  US West Coast, Japan, Taiwan, the Philippines, Indonesia, Nepal, Pakistan,
  Turkey, Italy, Greece and many more sit on active faults. Haiti (2010),
  Nepal (2015) and Turkey–Syria (2023) alone killed well over 150,000 people.

**What "done" means for v0.1:** the full loop runs in a physics simulator
and is measured honestly. Simulated earthquake → simulated phones (with
realistic sensors and everyday noise) → the real detector code → the real
server brain → alerts → measured warning times, errors, misses and false
alarms. The same detector and brain then run live with real phones.

**Technical choices:**

- JavaScript ES modules on Node 22+, zero dependencies. The same detector
  code runs in the simulator, in a browser phone client and on the server.
- Deterministic seeded randomness: every run is reproducible.
- Ground motion from the stochastic method (Boore 2003), the standard
  engineering-seismology approach, rather than made-up waveforms.
- The simulator is the test bench, so it gets tested against physics
  (travel times, spectra, amplitude falloff), not just against itself.
