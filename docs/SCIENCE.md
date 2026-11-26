# The science inside Firstwave

Everything the simulator and the brain do, with the equations and where
they come from. Numbers marked *fitted* come from Firstwave's own tools and
must be refitted to recorded data before real use.

## 1. Why early warning works

An earthquake radiates two body waves. **P-waves** (compressional) travel at
about 6 km/s in the crust and are rarely damaging. **S-waves** (shear) travel
at about 3.5 km/s and carry most of the destructive shaking. Detect the
P-wave close to the source, and an alert travelling through the internet can
reach people farther away before the S-wave does.

Warning time at a site is roughly

    warning ≈ t_S(site) − t_alert

where `t_alert` is the time the alert reaches the phone. Close to the
epicentre the S-wave arrives before any alert can (the **blind zone**, often
10–20 km wide); farther away the warning grows by about one second for every
3–4 km. See Minson et al. (2018) for the hard limits.

## 2. Travel times

A two-layer crust: constant velocity to the Moho at 40 km, faster mantle
below (Vp = 6.1 / 8.0 km/s, Vs = 3.55 / 4.5 km/s by default). For a source at
depth *h* and epicentral distance *Δ*:

- direct wave (Pg, Sg): `t = √(Δ² + h²) / V₁`
- head wave along the Moho (Pn, Sn), beyond the critical distance:
  `t = Δ / V₂ + (2H − h) · √(1/V₁² − 1/V₂²)`

The first arrival is the earlier of the two. Pn overtakes Pg at about
190 km for a 10 km deep source. The brain uses precomputed tables with
bilinear interpolation (`src/earth/traveltime.js`).

## 3. Earthquake sources

- **Seismic moment** (Hanks & Kanamori 1979): `M₀ [N·m] = 10^(1.5·Mw + 9.1)`
- **Corner frequency** of a Brune (1970) ω² source, as used by Boore (2003):
  `fc = 4.906·10⁶ · β · (Δσ / M₀)^(1/3)` with β in km/s, stress drop Δσ in
  bar (default 100) and M₀ in dyne·cm. Bigger earthquakes have lower corner
  frequencies and last longer.
- **Rupture length** (Wells & Coppersmith 1994): `log₁₀ L = −3.22 + 0.69·M`.

## 4. Ground motion: the stochastic method

Strong ground motion looks like band-limited random noise with a spectrum
and duration set by physics. Following Boore (2003), the Fourier amplitude
of acceleration at distance R is

    A(f) = C · M₀ · (2πf)² / (1 + (f/fc)²) · G(R) · exp(−π f R / (Q(f) v)) · exp(−π κ f) · Amp(f)

| Term | Meaning | Default |
|---|---|---|
| `C = ℜ·V·F / (4π ρ v³) · 10⁻²⁰` | radiation pattern, partition, free surface | ℜ_S = 0.55, V = 1/√2, F = 2, ρ = 2.8 g/cm³ |
| `G(R)` | geometric spreading | 1/R to 70 km, flat to 130 km, then 1/√R (S); 1/R throughout (P) |
| `Q(f)` | anelastic attenuation | Q = 180·f^0.45 |
| `κ` | near-site high-frequency loss | 0.035 s rock, 0.05 s soil |
| `Amp(f)` | site amplification | generic rock (Boore & Joyner 1997), generic stiff soil |
| near-source saturation | equivalent point-source distance | `h = 10^(−0.405 + 0.235·M)` (Yenier & Atkinson 2015) |

Synthesis: Gaussian white noise is shaped in time by the Saragoni–Hart
window of Boore (2003), transformed with an FFT, normalised to unit mean
squared amplitude, multiplied by `A(f)`, and transformed back. P-waves use
the P velocity, a 1.5× higher corner frequency and an empirical amplitude
scale (0.45) so that vertical P peaks are about a third of horizontal S
peaks near the source.

**Checks** (`test/sim.test.js`): synthetic peaks match random-vibration
theory (Cartwright & Longuet-Higgins 1956) within 25%; medians fall in the
range of published ground-motion models (M6 at 20 km ≈ 0.1 g; M7 at 20 km
≈ 0.18 g on rock); P/S ratios stay between 0.1 and 0.6.

## 5. Intensity

Shaking is reported on the Modified Mercalli Intensity scale using Worden
et al. (2012):

    MMI = 1.78 + 1.55·log₁₀(PGA)   for log₁₀ PGA ≤ 1.57   (PGA in cm/s²)
    MMI = −1.60 + 3.70·log₁₀(PGA)  above
    MMI = 3.78 + 1.47·log₁₀(PGV)   for log₁₀ PGV ≤ 0.53   (PGV in cm/s)
    MMI = 2.89 + 3.16·log₁₀(PGV)   above

PGA is used for weak shaking and PGV for strong shaking, blended between
MMI V and VII. Alerts have two tiers: **be aware** (expected MMI ≥ 3.5) and
**take action** (MMI ≥ 4.5).

## 6. Phones as seismometers

The sensor model (`src/sim/sensor.js`) gives each phone a noise floor of
120–300 µg/√Hz, a 50–100 Hz sample rate with jitter, 12–16-bit
quantisation, a ±4–16 g range, a random orientation, a table/floor coupling
factor, and a clock error after sync (mostly ~25 ms, some ~150 ms, a few
~800 ms). Everyday disturbances (`src/sim/noise.js`): footsteps, doors,
taps, passing vehicles, machines and being picked up, at rates for night,
day and busy settings.

## 7. The on-phone detector

1. Gravity is tracked with a slow low-pass; motion is high-passed at 0.5 Hz.
2. The phone **arms** only after 20 s of stillness, and **disarms** if
   gravity rotates by more than 4° (picked up).
3. **STA/LTA** trigger on squared acceleration (0.5 s / 15 s windows, ratio
   6, minimum 0.015 m/s²) — the classic Allen (1978) detector.
4. The onset is refined with the **AIC picker** (Maeda 1985).
5. Ten features of the first 1.5 s — size, signal-to-noise, vertical vs
   horizontal energy, zero-crossing rate, kurtosis, crest factor,
   interquartile range and cumulative absolute velocity (MyShake, Kong et al.
   2016), growth and sustain — go into a 10→8→1 neural network trained from
   scratch on simulated triggers (`tools/train-detector.js`).
6. Triggers are followed by running peak amplitudes at 3, 6, 12 and 20 s.

## 8. The server brain

**Association.** A trigger belongs to an event if its time matches the
predicted P arrival (±2 s), the S arrival, or the later coda while the
event's waves are still passing.

**Location.** Grid search over epicentre and depth. For each candidate, every
trigger implies an origin time `t − tt(distance)`; the misfit is a capped L1
spread around their weighted median. Armed phones that stayed silent where
the P-wave should already have arrived add a penalty: the
"not-yet-arrived" idea (Horiuchi et al. 2005), which is very strong in a
dense phone network.

**Magnitude.** Each phone's latest peak is compared with fitted relations

    ln Y = c₀ + c₁·dM + c₂·dM² + (c₃ + c₄·dM)·ln√(R² + h²) + c₅·R,   dM = M − 6

fitted separately for P- and S-triggered phones and for each time window,
on onset-anchored windows from *every* simulated phone, with censored
(Tobit-style EM) regression so that signals lost in the noise don't bias the
fit (`tools/fit-models.js`). The magnitude is a **posterior**:

    ln Y_i = μ(M, R_i) + η + ε_i,   η ~ N(0, 0.3²) shared by all phones

For each candidate M the residuals `r_i = ln Y_i − μ(M, R_i)` are reduced to
their weighted median, and that robust level is scored with a variance that
never falls below σ_η², however many phones report: a thousand phones that
all read 30% high are still one earthquake that happened to shake harder,
not a magnitude 8. (A first version marginalised η and let the fall-off of
amplitude with distance decide M; the fitted relations' small shape errors
then steered the answer, pulling a simulated M7.0 down to 6.2.) Silent
armed phones enter as censored observations through the measured detection
curve, capped in total weight. The prior is a softened Gutenberg–Richter law
(b = 0.5 instead of the population value of 1, in the spirit of the Virtual
Seismologist method, Cua & Heaton 2007): the full prior dominates the weak
evidence of big, saturated earthquakes and pulls them down, the most costly
mistake an early-warning system can make. The reported magnitude is the
posterior median; **alerts use the 84th percentile**, so early, uncertain
estimates warn more widely and the alert tightens as data arrive.

**Decision.** An event is declared only with ≥ 5 P triggers, ≥ 3 from
established phones, weight ≥ 3.5, ≥ 3 distinct 2 km cells, ≥ 3 km spread,
residual RMS ≤ 1.3 s, magnitude ≥ 4.0, and at least 25% (trust-weighted) of
the armed phones that should already have reported near the epicentre
actually triggered. It is cancelled if, 8 s later, fewer than 10% of the
phones that should be shaking by now have reported.

## 9. What the simulation cannot tell you

- Real everyday noise is richer than the simulated catalogue; real false
  trigger rates will be higher.
- Big earthquakes are finite ruptures, not points. Shaking can be strongest
  far from the epicentre, along the fault; the point-source simulator
  understates this.
- The brain's relations are fitted to the simulator. Agreement between the
  two shows the method is consistent, not that it is right about the Earth.

## References

- Allen, R. V. (1978). Automatic earthquake recognition and timing from single traces. *BSSA* 68(5).
- Boore, D. M. (2003). Simulation of ground motion using the stochastic method. *Pure and Applied Geophysics* 160.
- Boore, D. M. & Joyner, W. B. (1997). Site amplifications for generic rock sites. *BSSA* 87(2).
- Brune, J. N. (1970). Tectonic stress and the spectra of seismic shear waves from earthquakes. *JGR* 75(26).
- Cartwright, D. E. & Longuet-Higgins, M. S. (1956). The statistical distribution of the maxima of a random function. *Proc. R. Soc. Lond. A* 237.
- Cua, G. & Heaton, T. (2007). The Virtual Seismologist (VS) method: a Bayesian approach to earthquake early warning. In *Earthquake Early Warning Systems*, Springer.
- Gutenberg, B. & Richter, C. F. (1944). Frequency of earthquakes in California. *BSSA* 34.
- Hanks, T. C. & Kanamori, H. (1979). A moment magnitude scale. *JGR* 84(B5).
- Horiuchi, S. et al. (2005). An automatic processing system for broadcasting earthquake alarms. *BSSA* 95(2).
- Kong, Q., Allen, R. M., Schreier, L. & Kwon, Y.-W. (2016). MyShake: A smartphone seismic network for earthquake early warning and beyond. *Science Advances* 2(2).
- Maeda, N. (1985). A method for reading and checking phase times in auto-processing system of seismic wave data. *Zisin* 38.
- Minson, S. E. et al. (2018). The limits of earthquake early warning: Timeliness of ground motion estimates. *Science Advances* 4(3).
- Wells, D. L. & Coppersmith, K. J. (1994). New empirical relationships among magnitude, rupture length, rupture width, rupture area, and surface displacement. *BSSA* 84(4).
- Worden, C. B. et al. (2012). Probabilistic relationships between ground-motion parameters and Modified Mercalli intensity in California. *BSSA* 102(1).
- Yenier, E. & Atkinson, G. M. (2015). Equivalent point-source modeling of moderate-to-large magnitude earthquakes and associated ground-motion saturation effects. *BSSA* 105(3).
