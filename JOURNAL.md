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

## 2026-11-26 — Day 1, continued: building the whole loop

**Built today:** the seismic simulator (travel times, stochastic ground
motion, sources, sites), the phone model (sensor noise, clocks, everyday
disturbances), ~150 cities and 21 earthquake scenarios worldwide, the
on-phone detector with a neural network trained from scratch, the server
brain, the end-to-end runner and scorer, adversarial tests, a zero-dependency
live server, the live map, the phone client, English/Spanish/Persian
interfaces, 76 tests, and the docs.

**What broke, and what it taught:**

1. *First calibration was off.* Simulated shaking came out ~2× below
   published ground-motion models, and P-waves were stronger than S-waves at
   100 km (physically wrong). Fixed with a realistic stress drop, body-wave
   spreading for P, and an empirical P/S scale. Now M7 at 20 km ≈ 0.18 g.
2. *Phantom earthquakes.* Late S-wave triggers far from the epicentre seeded
   fake second events. Fixed by associating "coda" triggers to the event
   whose waves are still passing, and keeping events open until their waves
   have crossed the network.
3. *Magnitude ran away to 8.1 for a 7.0.* For big earthquakes, early shaking
   barely grows with magnitude (saturation), so small amplitude errors became
   huge magnitude errors. Replaced the median of per-phone magnitudes with a
   proper posterior: a shared event term, a Gutenberg–Richter prior.
4. *Then it collapsed to 3.0.* Capping each phone's misfit made the
   likelihood flat far from the truth, so the prior won. Fixed by capping
   deviations from the common offset instead.
5. *Selection bias.* Relations fitted only on phones that triggered were
   biased: far away, only unusually strong shaking triggers a phone. Refitted
   on onset-anchored windows from every phone, with censored regression,
   separately for P and S triggers, and added silent phones to the
   magnitude likelihood through a measured detection curve.
6. *Every phone was "brand new".* Devices that went quiet for 30 minutes were
   forgotten, so simulated phones lost their trust. Going quiet now only
   disarms a phone.
7. *A fake-earthquake attack got through* early in the event, when too few
   armed phones were near the epicentre to judge. Now an event needs
   triggers from established devices and a trust-weighted inner fraction
   over at least 10 km.
8. *Interface bugs:* `display: flex` beat the `hidden` attribute (alert
   screen visible on load); the start button worked before the app loaded;
   the phone skipped connecting for alerts when it had no motion sensor.
9. *Simulated alerts looked real.* An event seen only by simulated phones is
   now sent as a drill, and `serve --no-sim` disables simulations.
10. *Too regional.* The first version centred on one country. It's now
    worldwide: cities and historical earthquakes on every continent with
    active faults, a neutral crust model, a world map by default.

**Known weaknesses (next):** large earthquakes are underestimated early
(alerts now use the 84th-percentile magnitude to compensate); point sources
understate long ruptures; real everyday noise will be harder than the
simulated catalogue; the Android app doesn't exist yet.

**Later the same day — the magnitude, properly.** Watching the live map, a
simulated M7.0 read 5.9 at 18 s and sagged to 6.2 a minute in, while the
individual phones mostly said 7.3–7.5. The shared-event-term model was the
culprit: it let a common offset be explained away cheaply, so with hundreds
of phones the *shape* of amplitude against distance decided the magnitude,
and the fitted relations' small shape errors steered it. Now the estimate
scores the weighted-median residual *level* with a variance that can never
fall below the event term, the prior is a softened Gutenberg–Richter law
(b = 0.5) so saturated big earthquakes aren't dragged down, and fitted
relations hold flat past their peak instead of decreasing with magnitude.
Los Angeles M7.0 now reads 6.1 → 6.6 → 7.0 at 6, 10 and 15 s and holds.

**Scale.** A load test with 50,000 phones (240,000 messages) first ran in
41 s for 100 s of network time with one-second stalls. After sampling the
magnitude observations, caching location subsets, refreshing quality checks
less often once an alert is out, and sweeping devices every 10 s: 16 s,
median tick 2.8 ms, worst 0.33 s, 183 MB, first alert at 4.0 s, final M7.0.
(All on a laptop shared with a running game and the benchmark suite.)
