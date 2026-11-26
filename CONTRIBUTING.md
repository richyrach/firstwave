# Contributing

Thank you for helping. Firstwave is meant to protect people one day, so the
bar is simple: **every claim must be backed by a test or a run anyone can
repeat.**

## Ground rules

- No runtime dependencies. If you need something, write it small and test it.
- Every change keeps `node --test` green. New behaviour comes with tests.
- If you change the detector, the brain or the simulator, run
  `node bin/firstwave.js eval` before and after, and say what moved in the
  pull request. Better numbers from a change that makes the simulator easier
  don't count.
- Retrain and refit after changing what phones measure:
  `node tools/train-detector.js` then `node tools/fit-models.js`.
- Plain, short code and comments that explain *why*.

## Good first contributions

- **A language.** Add a block to `web/shared/i18n.js` and an entry to
  `LANGS`. Use the official local wording for "Drop, Cover, Hold On".
  `test/i18n.test.js` checks nothing is missing.
- **A scenario.** Add a historical earthquake to `src/sim/scenarios.js` with
  catalogue parameters and a one-line note, and its nearby cities to
  `data/cities.js`.
- **Everyday noise.** Real phones feel things the simulator doesn't yet: a
  bus engine, a gym, a building swaying in wind. New disturbance types in
  `src/sim/noise.js` make the detector tougher.

## Bigger pieces (see ROADMAP.md)

The Android app, finite-fault ruptures for very large earthquakes,
calibration against real strong-motion recordings, and device attestation.
Open an issue first to agree on the approach.

## Security

Please report security problems privately to the maintainers before
publishing them. See [docs/SECURITY.md](docs/SECURITY.md).
