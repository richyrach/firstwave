# Firstwave roadmap

**North star:** any city on Earth can turn the phones its people already
carry into an earthquake early-warning network. Free, open, private, and
honest about what it can and can't do.

## Rules we don't break

1. **Never claim more warning than the physics allows.** Every number we
   publish comes from a test or a run anyone can repeat.
2. **A false alarm has a real cost.** People stop trusting the alerts. We
   tune for trust, not for a dramatic demo.
3. **Privacy first.** Phones send a coarse location and a rotating
   pseudonym. No accounts, no contacts, no tracking.
4. **Zero runtime dependencies in the core.** It runs on a laptop, a
   Raspberry Pi or a rented server, and nothing gets blocked at a firewall.
5. **Not for life-safety use until it has been validated** against real
   recorded earthquakes and reviewed by seismologists. See
   [docs/SAFETY.md](docs/SAFETY.md).

---

## v0.1 — The whole loop, in simulation *(Nov 2026, done in simulation)*

- [x] Physics: travel times in a two-layer crust (Pg, Pn, Sg, Sn)
- [x] Physics: stochastic ground-motion synthesis (Boore 2003): Brune
      source, geometric spreading, anelastic Q, kappa, site amplification
- [x] Phones: accelerometer model (noise floor, sample-rate jitter,
      quantisation, clipping, orientation, clock error, network delay)
- [x] Phones: everyday noise (footsteps, doors, taps, traffic, machines,
      being picked up)
- [x] Population: phones placed around ~150 earthquake-exposed cities worldwide
- [x] Scenario library: historical earthquakes from every continent with active
      faults (approximate parameters) and hypothetical ones
- [x] On-phone detector: stillness gate, STA/LTA trigger, features, classifier
- [x] Network brain: association, grid-search location, magnitude,
      intensity prediction, alert regions, updates and cancellations
- [x] Defences: device reputation, density checks, simulated spoofing attacks
- [x] Evaluation: warning time vs distance, location and magnitude error,
      missed and false alerts, false-alarm rate in noise-only runs
- [x] Live server (zero-dependency HTTP + server-sent events)
- [x] Live map of the network
- [x] Browser phone client (accelerometer → detector → server → alert)
- [x] Interface in English, Spanish and Persian
- [x] CLI

## v0.2 — Real phones

- [ ] Android app: listens only while the phone is still (and ideally
      charging), native detector port cross-tested on shared test vectors,
      full-screen alert with countdown and sound
- [ ] Alert delivery that doesn't depend on Google services (unavailable
      in some countries): persistent connection, long-poll fallback
- [ ] Field tests: phones on tables in real buildings; a catalogue of real
      everyday noise
- [ ] Retrain the classifier on real noise

## v0.3 — Real earthquakes

- [ ] Replay public strong-motion recordings through the detector
- [ ] Calibrate ground-motion and magnitude relations per region from
      recorded data
- [ ] Finite-fault ruptures for M7+ (magnitude saturation, directivity)
- [ ] Site amplification from Vs30 maps

## v0.4 — Scale and resilience

- [ ] Sharded brain for millions of phones; alert fan-out under one second
- [ ] Several servers with failover
- [ ] Cell broadcast and SMS gateways (with authorities), sirens
- [ ] Cheap ESP32 desk sensors as anchor stations (compatible with OpenEEW)
- [ ] Researcher API (aggregated and privacy-preserving)

## v1.0 — Deployable

- [ ] Independent review by seismologists
- [ ] Documented performance on real events
- [ ] Operations handbook for a city or NGO
- [ ] Japanese, Turkish, Indonesian, Portuguese, Hindi, Arabic, Nepali, Italian,
      Greek and more

---

## Size, honestly

Lines of code are not the goal; a system that works is. But the full
vision has a real size:

| Piece | Rough size when done |
|---|---|
| Physics simulator (sources, waves, sites, sensors, noise, cities) | 15–30k lines |
| Detector + training tools + shared test vectors | 5–10k lines |
| Network brain, defences, evaluation | 15–25k lines |
| Server, storage, operations tooling | 10–20k lines |
| Live map and dashboards | 10–20k lines |
| Android app (and later iOS) | 20–40k lines |
| Tests, at roughly one line of test per line of code | as much again |

That puts the whole thing in the 150k–300k range. `npm run loc` counts what
actually exists, split into code, tests and docs, without blank lines or
comments, and the journal records the count after each session.
