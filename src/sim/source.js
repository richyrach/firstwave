// Earthquake source scaling.
//
// Magnitude here is always moment magnitude Mw (Hanks & Kanamori 1979):
//   M0 [N·m] = 10^(1.5·Mw + 9.1)
// The source spectrum follows Brune (1970): flat displacement below a corner
// frequency fc, falling as f^-2 above it. Bigger earthquakes have lower
// corner frequencies and last longer.

/** Seismic moment in newton-metres. */
export function seismicMomentNm(mw) {
  return 10 ** (1.5 * mw + 9.1);
}

/** Seismic moment in dyne-centimetres (the unit Boore's constants expect). */
export function seismicMomentDyneCm(mw) {
  return seismicMomentNm(mw) * 1e7;
}

/** Inverse of seismicMomentNm. */
export function momentMagnitude(m0Nm) {
  return (Math.log10(m0Nm) - 9.1) / 1.5;
}

/**
 * Brune corner frequency (Hz): fc = 4.906e6 · β · (Δσ / M0)^(1/3),
 * with β in km/s, Δσ in bars and M0 in dyne-cm (Boore 2003, eq. 4).
 */
export function cornerFrequency(mw, stressDropBar = 100, betaKmS = 3.55) {
  return 4.906e6 * betaKmS * Math.cbrt(stressDropBar / seismicMomentDyneCm(mw));
}

/**
 * Surface rupture length (km), Wells & Coppersmith (1994), all slip types:
 * log10(SRL) = −3.22 + 0.69·M.
 */
export function ruptureLengthKm(mw) {
  return 10 ** (-3.22 + 0.69 * mw);
}

/** Time for the rupture to run the length of the fault at speed vr (km/s). */
export function ruptureDurationS(mw, vrKmS = 2.8) {
  return ruptureLengthKm(mw) / vrKmS;
}

/** Energy released (joules), Gutenberg–Richter: log10 E = 1.5·M + 4.8. */
export function radiatedEnergyJ(mw) {
  return 10 ** (1.5 * mw + 4.8);
}

/**
 * Human-scale comparison: how many times more energy than another magnitude.
 * One magnitude unit is about 32 times the energy.
 */
export function energyRatio(mw1, mw2) {
  return radiatedEnergyJ(mw1) / radiatedEnergyJ(mw2);
}
