# Firstwave

**Earthquake early warning from the phones people already carry.**
Open source, private by design, and tested end to end in a physics simulator.

![The live map during a simulated M7.0 under Los Angeles, 18 seconds in: phones that felt the P-wave in red, the P and S wavefronts, predicted shaking, and a countdown for each city](docs/img/live-map.png)

An earthquake sends out two kinds of waves. The first, the **P-wave**, is fast
and rarely does damage. The second, the **S-wave**, is slower and does most of
the destruction. A phone lying still on a table can feel the first wave. When
enough phones feel it at once, a server can work out where the earthquake is
and how big it is, and warn everyone farther away before the second wave
reaches them: seconds to tens of seconds. Enough to get under a table, step
away from a window, stop a surgery or slow a train.

Phone-based warning already exists inside Android, but it is closed. Firstwave
is an open version that a city, a university or an NGO can run, inspect and
improve.

> **Status: simulation only. Not ready to protect lives.**
> Everything below has been measured in simulation. Read [docs/SAFETY.md](docs/SAFETY.md).

<img src="docs/img/phone-alert.png" alt="The phone alert: Earthquake! Strong shaking expected. Shaking in 8 seconds. Drop, cover, hold on." width="260" align="right">

## What's inside

- **A physics simulator.** Earthquakes from magnitude 4 to 8 with the
  stochastic ground-motion method used to build seismic hazard maps; travel
  times through a layered crust; rock and soil sites; 156 cities in
  earthquake country across 47 countries; 21 historical and hypothetical
  earthquakes from California to Christchurch.
- **Simulated phones that behave like real ones.** Noisy, coarse,
  saturating accelerometers at random angles, wrong clocks, flaky networks,
  and everyday life: footsteps, doors, taps, passing trucks, washing
  machines, being picked up.
- **The on-phone detector.** It listens only while the phone is still,
  triggers on a sudden rise in energy, finds the exact onset, and asks a small
  neural network, trained from scratch, whether it looks like an earthquake.
- **The server brain.** It finds clusters of triggers that move like a
  seismic wave, locates the epicentre by grid search, estimates magnitude with
  a robust Bayesian method that resists saturation and fake phones, decides
  who to alert, updates and retracts.
- **A live server, map and phone client** with zero dependencies, in English,
  Spanish and Persian. A real phone in a browser runs the same detector code
  the simulator tests.
- **An honest scorer.** For every simulated person: how many seconds of
  warning, or none, and how often people are told to take cover for shaking
  that turns out weak.

## Results in simulation

Measured end to end: a simulated earthquake, 400 simulated phones, the real
detector, the real server brain, alerts, scored against ground truth. "Needed
cover" means the phone's location shook at intensity V or more.

| Earthquake | First alert | Epicentre error | Final magnitude (true) | Needed cover: warned in time · late · missed | Median warning |
|---|---|---|---|---|---|
| Northridge 1994 | 7.0 s | 1.1 km | 6.7 (6.7) | 83% · 17% · 0% | 3.4 s |
| Loma Prieta 1989 | 8.8 s | 2.6 km | 7.2 (6.9) | 91% · 9% · 0% | 16.8 s |
| Haiti 2010 | 7.1 s | 0.5 km | 7.1 (7.0) | 79% · 21% · 0% | 1.7 s |
| Los Angeles M7.0 (hypothetical) | 6.7 s | 0.2 km | 7.1 (7.0) | 73% · 27% · 0% | 2.4 s |
| Seattle M7.0 (hypothetical) | 4.7 s | 0.4 km | 7.1 (7.0) | 48% · 52% · 0% | −0.2 s |

"Late" is mostly the blind zone: people so close to the fault that strong
shaking arrives before any alert can. The Seattle fault runs under the city,
so half the people who needed cover were inside it. Nobody who needed a
warning was missed in these runs. Fake-earthquake attacks from new devices
were blocked in every test.

These are the first runs of the full benchmark (21 earthquakes, two seeds
each, plus false-alarm tests); the complete table is in
[docs/RESULTS.md](docs/RESULTS.md).

**Scale:** with 50,000 phones and an M7 under Los Angeles (240,000 messages),
the brain issues its first alert 4.0 s after the earthquake begins, settles
on M7.0 from 37,852 phones, and runs six times faster than real time on a
laptop (`node tools/bench-brain.js`).

How every number is produced: [docs/SCIENCE.md](docs/SCIENCE.md).

## Try it

Needs [Node.js](https://nodejs.org) 22 or newer. Nothing to install.

```bash
node bin/firstwave.js scenarios               # the earthquake library
node bin/firstwave.js run la-m7 --phones 800  # one earthquake, end to end
node bin/firstwave.js attack                  # fake phones try to fake a quake
node bin/firstwave.js serve                   # live map at http://127.0.0.1:8080
node --test                                   # the test suite
```

With the server running, open the map, pick a scenario and press **Run**.
Open `/phone#drill` to see what an alert looks like.

**On a real phone.** Phones only give motion data to https pages. Make a
throwaway certificate and serve on your local network:

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=firstwave.local" -keyout key.pem -out cert.pem
node bin/firstwave.js serve --host 0.0.0.0 --cert cert.pem --key key.pem
```

Then open `https://<your computer's address>:8080/phone` on the phone, accept
the certificate warning, tap **Start listening** and lay the phone flat.

## How it works

1. **Listen.** Each phone tracks gravity, arms after 20 seconds of stillness
   and disarms the moment it's picked up.
2. **Trigger.** A short-term/long-term energy ratio fires on a sudden onset;
   an AIC picker finds the exact moment; ten features of the first 1.5 s go
   into the classifier.
3. **Report.** The phone sends a pseudonym, a location rounded to 1 km, the
   onset time and the peak, then peak updates at 3, 6, 12 and 20 s.
4. **Locate.** The brain searches for the epicentre and origin time that make
   every trigger time consistent. Armed phones that stayed silent count as
   evidence too.
5. **Size.** Magnitude is a posterior from the robust level of every phone's
   shaking, with an uncertainty floor for the whole event shaking more or
   less than average, plus silent phones as evidence.
6. **Decide.** Only if enough trusted phones, in enough places, agree, and
   the phones near the epicentre that should have felt it mostly did.
7. **Alert.** A tiny message goes to every phone in range. Each phone works
   out its own expected shaking and countdown.
8. **Retract.** If the phones that should be shaking stay quiet, the alert
   is cancelled.

## Project

- [ROADMAP.md](ROADMAP.md): from simulation to an Android app to real earthquakes
- [JOURNAL.md](JOURNAL.md): what was built, what broke and why
- [docs/SCIENCE.md](docs/SCIENCE.md): equations and references
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the pieces fit
- [docs/SECURITY.md](docs/SECURITY.md) and [docs/PRIVACY.md](docs/PRIVACY.md)

MIT licensed.
