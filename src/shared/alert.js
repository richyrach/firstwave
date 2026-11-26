// What an alert means for one phone.
//
// The server broadcasts the earthquake's parameters; each phone works out
// for itself how strongly it should shake and how many seconds it has. That
// keeps the alert message tiny (it can go out to millions of phones at once)
// and means the countdown is computed from the phone's own position.

import { distanceKm } from '../core/geo.js';
import { getTable, DEFAULT_MODEL } from '../earth/traveltime.js';
import { DEFAULT_GROUND_MOTION } from '../network/gmpe.js';
import { ALERT_TIERS } from './intensity.js';

export function localWarning(alert, { lat, lon }, now, { gm = DEFAULT_GROUND_MOTION, model = DEFAULT_MODEL } = {}) {
  const epiKm = distanceKm(alert.lat, alert.lon, lat, lon);
  const hypoKm = Math.hypot(epiKm, alert.depthKm);
  // "Be aware" is judged generously, "take action" with the confident
  // magnitude (older alerts without mwAction use one magnitude for both).
  const mmi = gm.mmi(alert.mwAlert ?? alert.mw, hypoKm);
  const mmiAction = gm.mmi(alert.mwAction ?? alert.mwAlert ?? alert.mw, hypoKm);
  const sArrival = alert.t0 + getTable('S', model).time(epiKm, alert.depthKm);
  let tier = null;
  if (epiKm <= alert.radiusAwareKm) {
    if (mmiAction >= ALERT_TIERS.action) tier = 'action';
    else if (mmi >= ALERT_TIERS.aware) tier = 'aware';
  }
  return { epiKm, mmi, mmiAction, tier, sArrival, secondsLeft: sArrival - now };
}
