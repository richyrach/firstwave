# Architecture

```
                    ┌──────────────────────── simulator (src/sim) ───────────────────────┐
                    │ scenario → travel times → stochastic ground motion → phone sensor  │
                    │ model + everyday noise → raw accelerometer stream for each phone   │
                    └───────────────────────────────┬────────────────────────────────────┘
                                                    │  same interface as a real phone
   real phone (web/phone) ──────────┐               ▼
     DeviceMotion → PhoneDetector   │     PhoneDetector (src/detect)
                                    │     stillness gate → STA/LTA → AIC → features → MLP
                                    ▼               │
                         hb / trigger / amp  (src/shared/protocol.js, validated, coarsened)
                                    │
                                    ▼
                          Brain (src/network/brain.js), ticks every 100 ms
                 nucleate → locate (grid search) → magnitude (posterior) → judge
                                    │
                         alert / cancel (tiny broadcast: epicentre, t0, M, radii)
                                    │
             ┌──────────────────────┼─────────────────────────┐
             ▼                      ▼                         ▼
   phones work out their     live map (web/dashboard)    scorer (src/eval)
   own countdown & level     wavefronts, record section   warning times, misses,
   (src/shared/alert.js)     per-city countdowns          false alerts vs truth
```

## Folders

| Path | What lives there |
|---|---|
| `src/core` | seeded RNG, geodesy, FFT, filters, statistics |
| `src/earth` | travel times through a layered crust |
| `src/sim` | earthquake sources, ground motion, phone sensors, everyday noise, cities, scenarios |
| `src/detect` | the on-phone detector, features, picker, neural network |
| `src/network` | the server brain: location, magnitude, ground-motion model |
| `src/shared` | code both sides use: protocol, intensity, local warning |
| `src/eval` | end-to-end runs, adversarial tests, metrics, reports |
| `src/server` | HTTP server, server-sent events, static files, live simulations |
| `web/` | the live map, the phone client, shared interface text |
| `models/` | generated: trained detector, fitted relations |
| `tools/` | training, fitting, line counting |
| `test/` | unit, property and end-to-end tests |

## Principles

- **One detector, everywhere.** The detector the simulator tests is the
  detector the phone runs. The browser imports it straight from `src/`.
- **The brain never sees the truth.** It only gets what phones would send.
  Its relations are fitted to observations, not copied from the simulator.
- **Deterministic.** Every random draw comes from a seeded stream, forked by
  label, so a run can be replayed exactly and adding a phone doesn't change
  every other phone's noise.
- **Times.** Seconds everywhere inside; Unix milliseconds on the wire. In
  simulation, time zero is the earthquake's origin.
- **Small alerts.** An alert carries only the earthquake's parameters. Each
  phone computes its own expected shaking and countdown, so one message can
  go to millions of phones at once.

## Running it

```bash
node bin/firstwave.js run la-m7 --phones 800    # one earthquake, end to end
node bin/firstwave.js eval                      # benchmark → docs/RESULTS.md
node bin/firstwave.js serve                     # live map + phone client
node --test                                     # everything is tested
```
