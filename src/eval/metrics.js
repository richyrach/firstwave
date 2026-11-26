// Honest scoring of a simulated earthquake.
//
// The questions that matter for people, not for demos:
//   - Of the people who were going to feel damaging shaking, how many got an
//     alert in time, how many got it late, how many got nothing?
//   - How many seconds did they have?
//   - How many people were told to take cover for shaking that turned out
//     to be weak? (Over-alerting erodes trust.)
//   - How far off were the location and magnitude when the first alert went
//     out, and at the end?

import { distanceKm } from '../core/geo.js';
import { median, quantile } from '../core/stats.js';
import { ALERT_TIERS } from '../shared/intensity.js';

export const DISTANCE_BINS = Object.freeze([
  [0, 10],
  [10, 25],
  [25, 50],
  [50, 100],
  [100, 200],
  [200, 2000],
]);

function errors(alert, scenario) {
  if (!alert || !scenario) return null;
  return {
    issuedAtS: alert.issuedAt,
    locationErrorKm: distanceKm(alert.lat, alert.lon, scenario.lat, scenario.lon),
    depthErrorKm: alert.depthKm - scenario.depthKm,
    originTimeErrorS: alert.t0,
    mw: alert.mw,
    magnitudeError: alert.mw - scenario.mw,
    radiusAwareKm: alert.radiusAwareKm,
    radiusActionKm: alert.radiusActionKm,
    nPhones: alert.nPhones,
  };
}

export function phoneOutcomes(phones, truths, receipts) {
  return phones.map((p) => {
    const t = truths.get(p.id);
    const r = receipts.get(p.id) || null;
    return {
      id: p.id,
      city: p.city,
      epiKm: t ? t.epiKm : null,
      mmi: t ? t.mmi : 1,
      tS: t ? t.tS : null,
      tier: r ? r.tier : null,
      receivedAt: r ? r.at : null,
      warningS: r && t ? t.tS - r.at : null,
    };
  });
}

/**
 * Split alerts into the one real earthquake (the alerted event whose first
 * alert lies closest to the true epicentre, within 60 km) and false events.
 */
export function splitEvents(alerts, scenario) {
  const byEvent = new Map();
  for (const a of alerts) {
    if (!byEvent.has(a.eventId)) byEvent.set(a.eventId, []);
    byEvent.get(a.eventId).push(a);
  }
  let main = null;
  if (scenario) {
    let best = Infinity;
    for (const [id, list] of byEvent) {
      const d = distanceKm(list[0].lat, list[0].lon, scenario.lat, scenario.lon);
      if (d < 60 && d < best) {
        best = d;
        main = id;
      }
    }
  }
  const falseEvents = [...byEvent.keys()].filter((id) => id !== main);
  return { main: main ? byEvent.get(main) : [], falseEvents, byEvent };
}

export function computeMetrics({ scenario, phones, truths, alerts, cancels, receipts }) {
  const { main, falseEvents, byEvent } = splitEvents(alerts, scenario);
  const first = main[0] || null;
  const last = main[main.length - 1] || null;
  const m = {
    scenario: scenario ? { id: scenario.id, name: scenario.name, mw: scenario.mw } : null,
    phones: phones.length,
    detected: Boolean(first),
    alerts: alerts.length,
    events: byEvent.size,
    falseEvents: falseEvents.length,
    cancelled: cancels.length > 0,
    first: errors(first, scenario),
    final: errors(last, scenario),
  };
  if (!scenario) {
    m.falseAlarm = alerts.length > 0;
    return m;
  }
  const rows = phoneOutcomes(phones, truths, receipts);
  const need = rows.filter((r) => r.mmi >= ALERT_TIERS.action);
  const warned = need.filter((r) => r.warningS !== null);
  m.needAction = need.length;
  m.timely = need.filter((r) => r.warningS !== null && r.warningS > 0).length;
  m.late = need.filter((r) => r.warningS !== null && r.warningS <= 0).length;
  m.missed = need.filter((r) => r.warningS === null).length;
  m.warningMedianS = warned.length ? median(warned.map((r) => r.warningS)) : null;
  m.warningP90S = warned.length ? quantile(warned.map((r) => r.warningS), 0.9) : null;
  m.overAlerted = rows.filter((r) => r.tier === 'action' && r.mmi < ALERT_TIERS.aware).length;
  m.alertedTotal = rows.filter((r) => r.tier).length;
  m.bins = DISTANCE_BINS.map(([lo, hi]) => {
    const inBin = rows.filter((r) => r.epiKm >= lo && r.epiKm < hi);
    const alerted = inBin.filter((r) => r.warningS !== null);
    return {
      from: lo,
      to: hi,
      phones: inBin.length,
      mmiMedian: inBin.length ? median(inBin.map((r) => r.mmi)) : null,
      alertedShare: inBin.length ? alerted.length / inBin.length : null,
      warningMedianS: alerted.length ? median(alerted.map((r) => r.warningS)) : null,
      timelyShare: alerted.length ? alerted.filter((r) => r.warningS > 0).length / alerted.length : null,
    };
  });
  return m;
}
