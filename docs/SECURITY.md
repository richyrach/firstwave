# Security

An early-warning system has one nightmare: a **false alarm that people
believe**, sent on purpose. This page lists what Firstwave does about it and
what it does not yet do.

## Threats

1. **Spoofing:** fake devices report a fake earthquake to trigger a public alert.
2. **Flooding:** someone overwhelms the server so a real alert goes out late.
3. **Misused drills:** a simulated earthquake reaches phones looking real.
4. **Privacy attacks:** using the network to track people (see [PRIVACY.md](PRIVACY.md)).

## Defences in v0.1

- **Validation:** every message is checked for type, range and size; bodies
  over 4 KB are refused; times must be within 5 minutes of the server clock.
- **Rate limits:** per IP address and per device.
- **Trust takes time:** a device counts at full weight only after an hour of
  history. New devices count at 0.3, and an event needs at least three
  triggers from established devices.
- **The silent majority:** an event is declared only if a fair share (by
  trust) of the armed phones near the epicentre that should already have
  reported actually triggered. Fake devices in a city full of real, quiet
  phones fail this check. The magnitude estimate also listens to silent phones.
- **Retraction:** if, 8 seconds after an alert, the phones that should be
  shaking by then stay quiet, the alert is cancelled.
- **Drills are labelled:** an event seen only by simulated phones goes out
  marked as a drill, and phones show it as one. `serve --no-sim` disables
  simulations completely; do that for any public deployment.
- **Tested:** `test/network.test.js` and `test/e2e.test.js` run coordinated
  fake-earthquake attacks and check they are blocked or retracted.

## Known gaps

- An attacker who registers devices **hours in advance** in a **sparsely
  covered area** can still trigger a false alert there. Device attestation
  (Android Play Integrity or an equivalent), limits per network, and
  operator review of the first alert in a new region are needed.
- The development server speaks plain HTTP. Put it behind a TLS reverse proxy.
- There is no authentication on the live map. That's fine for a public map;
  any operator controls must be added behind authentication.

Found something? Please report it privately to the maintainers before
publishing details.
