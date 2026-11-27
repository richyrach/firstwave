# Firstwave

**Earthquake early warning from the phones people already carry.**
Open source, private by design, and tested end to end in a physics simulator.

**[▶ Try it in your browser](https://richyrach.github.io/firstwave/)**: pick an
earthquake, press Run, and watch simulated phones detect it and the alerts go
out. Everything runs in the page; nothing to install. On a phone, open
[the alert drill](https://richyrach.github.io/firstwave/web/phone/#drill).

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

Measured end to end for 21 earthquakes worldwide, two runs each: a simulated
earthquake, 400 simulated phones, the real detector, the real server brain,
alerts, scored against ground truth. "Needed cover" means the phone's location
shook at intensity V or more. Nothing is cherry-picked; every run is in
[docs/RESULTS.md](docs/RESULTS.md).

| Earthquake | First alert | Epicentre error | People who needed cover: warned in time · late · missed | Median warning | Told to take cover for weak shaking | False alerts |
|---|---|---|---|---|---|---|
| Los Angeles M7.0 (hypothetical) | 6.4 s | 0.6 km | 74% · 26% · 0% | 2.8 s | 2.5% of phones | 0 in 2 runs |
| Northridge 1994, M6.7 | 6.8 s | 2.2 km | 86% · 14% · 0% | 3.9 s | 0.5% of phones | 0 in 2 runs |
| Loma Prieta 1989, M6.9 | 8.4 s | 2.3 km | 92% · 8% · 0% | 16.6 s | 7.6% of phones | 0 in 2 runs |
| Seattle M7.0 (hypothetical) | 4.7 s | 0.5 km | 47% · 53% · 0% | -0.3 s | 4.4% of phones | 0 in 2 runs |
| Michoacán 1985, M8.0 | 11.4 s | 19.7 km | 56% · 0% · 44% | 23.7 s | 0.1% of phones | 0 in 2 runs |
| Haiti 2010, M7.0 | 7.0 s | 1.1 km | 77% · 23% · 0% | 1.6 s | 4.6% of phones | 0 in 2 runs |
| Ecuador 2016, M7.8 | 15.1 s | 2.4 km | 60% · 40% · 0% | 14.0 s | 0.4% of phones | 2 in 2 runs |
| L'Aquila 2009, M6.3 | 15.1 s | 4.2 km | 82% · 18% · 0% | 7.8 s | 2.6% of phones | 0 in 2 runs |
| Izmit 1999, M7.6 | 10.5 s | 1.7 km | 92% · 8% · 0% | 13.3 s | 1.5% of phones | 0 in 2 runs |
| Istanbul M7.2 (hypothetical) | 6.8 s | 2.4 km | 90% · 10% · 0% | 5.5 s | 1.0% of phones | 0 in 2 runs |
| Turkey–Syria 2023, M7.8 | 9.3 s | 1.7 km | 96% · 4% · 0% | 30.0 s | 0.1% of phones | 0 in 2 runs |
| Morocco 2023, M6.8 | 15.3 s | 1.3 km | 86% · 14% · 0% | 5.5 s | 2.5% of phones | 2 in 2 runs |
| Bam 2003, M6.6 | 5.6 s | 9.8 km | 6% · 94% · 0% | -1.6 s | 20.3% of phones | 0 in 2 runs |
| Kashmir 2005, M7.6 | 19.4 s | 8.0 km | 98% · 3% · 0% | 13.9 s | 0.6% of phones | 0 in 2 runs |
| Nepal 2015, M7.8 | 15.3 s | 3.0 km | 99% · 1% · 0% | 7.3 s | 0.0% of phones | 0 in 2 runs |
| Wenchuan 2008, M7.9 | 15.7 s | 3.0 km | 100% · 0% · 0% | 8.6 s | 0.0% of phones | 0 in 2 runs |
| Chi-Chi 1999, M7.6 | 11.5 s | 4.6 km | 97% · 3% · 0% | 29.0 s | 0.3% of phones | 0 in 2 runs |
| Kobe 1995, M6.9 | 9.4 s | 2.8 km | 90% · 10% · 0% | 4.3 s | 10.8% of phones | 0 in 2 runs |
| Tokyo M7.3 (hypothetical) | 7.6 s | 0.9 km | 82% · 18% · 0% | 2.1 s | 2.9% of phones | 0 in 2 runs |
| Christchurch 2011, M6.2 | 4.3 s | 0.5 km | 1% · 99% · 0% | -2.3 s | 0.0% of phones | 0 in 2 runs |
| Los Angeles M4.5 (hypothetical, small) | 5.2 s | 0.2 km | 9% · 91% · 0% | -2.1 s | 0.3% of phones | 0 in 2 runs |

What the table says, honestly:
- **"Late" is mostly the blind zone.** When the fault is under the city
  (Christchurch, Bam, Seattle), strong shaking arrives before any alert can.
- **Far from the fault, warnings are long:** ~30 s for Turkey–Syria and
  Chi-Chi, ~17 s for Loma Prieta.
- **Weak spots:** the offshore Michoacán M8.0 missed 44% of people who needed
  cover (one-sided coverage and early magnitude underestimate kept the alert
  area too small), and Ecuador and Morocco each produced a false alert that
  was then retracted. Bam and Kobe told too many people to take cover. These
  are the next things to fix (finite-fault ruptures, offshore location).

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
