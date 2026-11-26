// Where the phones are.
//
// Phones go where people live: most around city centres, some scattered in
// the countryside. Each simulated phone is one "armed" phone (still, on a
// table, with the app listening) at the moment of the earthquake.

import { CITIES } from '../../data/cities.js';
import { distanceKm, destination } from '../core/geo.js';
import { samplePhoneSpec } from './sensor.js';

/** Cities within radiusKm of a point, nearest first. */
export function citiesWithin(lat, lon, radiusKm) {
  return CITIES.map((c) => ({ ...c, distKm: distanceKm(lat, lon, c.lat, c.lon) }))
    .filter((c) => c.distKm <= radiusKm)
    .sort((a, b) => a.distKm - b.distKm);
}

/**
 * Place `count` phones within radiusKm of (lat, lon), in proportion to
 * population, with a rural share spread uniformly over the disk.
 */
export function placePhones({ lat, lon, radiusKm = 200, count = 1000, rng, ruralShare = 0.08, soilShare = 0.6, idPrefix = 'ph' }) {
  if (!rng) throw new Error('placePhones needs an rng');
  const cities = citiesWithin(lat, lon, radiusKm + 25);
  const weights = cities.map((c) => c.pop);
  const phones = [];
  for (let i = 0; i < count; i++) {
    let pos = null;
    let city = null;
    if (cities.length === 0 || rng.bool(ruralShare)) {
      pos = destination(lat, lon, rng.uniform(0, 360), radiusKm * Math.sqrt(rng.next()));
    } else {
      const c = cities[rng.weightedIndex(weights)];
      city = c.name;
      for (let tries = 0; tries < 12 && !pos; tries++) {
        const dx = rng.normal(0, c.radiusKm / 2);
        const dy = rng.normal(0, c.radiusKm / 2);
        const p = destination(c.lat, c.lon, (Math.atan2(dx, dy) * 180) / Math.PI, Math.hypot(dx, dy));
        if (distanceKm(lat, lon, p.lat, p.lon) <= radiusKm) pos = p;
      }
      if (!pos) {
        // The city lies mostly outside the region: place the phone in the
        // countryside instead of outside the boundary.
        pos = destination(lat, lon, rng.uniform(0, 360), radiusKm * Math.sqrt(rng.next()));
        city = null;
      }
    }
    const urban = city !== null;
    if (!urban && pos && distanceKm(lat, lon, pos.lat, pos.lon) > radiusKm) pos = { lat, lon };
    phones.push({
      id: `${idPrefix}${i.toString(36)}`,
      lat: pos.lat,
      lon: pos.lon,
      city,
      site: rng.bool(urban ? soilShare : 0.35) ? 'soil' : 'rock',
      spec: samplePhoneSpec(rng),
    });
  }
  return phones;
}

/** Phones per city, for reports. */
export function countByCity(phones) {
  const out = new Map();
  for (const p of phones) {
    const k = p.city || '(rural)';
    out.set(k, (out.get(k) || 0) + 1);
  }
  return [...out.entries()].sort((a, b) => b[1] - a[1]);
}
