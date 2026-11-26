// Geography on a spherical Earth.
//
// For the distances early warning cares about (up to ~1000 km), a sphere is
// accurate to a fraction of a percent, far below every other uncertainty.

export const EARTH_RADIUS_KM = 6371.0088;
export const KM_PER_DEG_LAT = (Math.PI * EARTH_RADIUS_KM) / 180; // ~111.2 km

const RAD = Math.PI / 180;

export function toRad(deg) {
  return deg * RAD;
}

export function toDeg(rad) {
  return rad / RAD;
}

/** Great-circle distance in km (haversine). */
export function distanceKm(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * RAD;
  const p2 = lat2 * RAD;
  const dp = (lat2 - lat1) * RAD;
  const dl = (lon2 - lon1) * RAD;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial bearing from point 1 to point 2, degrees clockwise from north. */
export function bearingDeg(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * RAD;
  const p2 = lat2 * RAD;
  const dl = (lon2 - lon1) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Point reached by travelling distKm along a bearing. */
export function destination(lat, lon, bearing, distKm) {
  const d = distKm / EARTH_RADIUS_KM;
  const b = bearing * RAD;
  const p1 = lat * RAD;
  const l1 = lon * RAD;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: toDeg(p2), lon: ((toDeg(l2) + 540) % 360) - 180 };
}

/** Straight-line distance to a source at depth (km). */
export function hypocentralKm(epicentralKm, depthKm) {
  return Math.sqrt(epicentralKm * epicentralKm + depthKm * depthKm);
}

/**
 * Flat local projection around a reference point (equirectangular).
 * Good to ~0.5% within a few hundred km, which is all a grid search needs.
 */
export class LocalProjection {
  constructor(lat0, lon0) {
    this.lat0 = lat0;
    this.lon0 = lon0;
    this.kx = KM_PER_DEG_LAT * Math.cos(lat0 * RAD);
    this.ky = KM_PER_DEG_LAT;
  }

  toXY(lat, lon) {
    let dl = lon - this.lon0;
    if (dl > 180) dl -= 360;
    if (dl < -180) dl += 360;
    return { x: dl * this.kx, y: (lat - this.lat0) * this.ky };
  }

  toLatLon(x, y) {
    return { lat: this.lat0 + y / this.ky, lon: this.lon0 + x / this.kx };
  }
}

/**
 * Snap a position to a grid cell of roughly cellKm on a side. Used to
 * coarsen phone locations (privacy) and to count armed phones per area.
 * Returns the cell key and its centre.
 */
export function gridCell(lat, lon, cellKm = 1) {
  const dLat = cellKm / KM_PER_DEG_LAT;
  const row = Math.floor(lat / dLat);
  const centreLat = (row + 0.5) * dLat;
  const dLon = cellKm / (KM_PER_DEG_LAT * Math.max(0.01, Math.cos(centreLat * RAD)));
  const col = Math.floor(lon / dLon);
  return {
    key: `${cellKm}:${row}:${col}`,
    lat: centreLat,
    lon: (col + 0.5) * dLon,
  };
}

/** Bounding box (degrees) of a circle, for quick pre-filtering. */
export function bboxAround(lat, lon, radiusKm) {
  const dLat = radiusKm / KM_PER_DEG_LAT;
  const dLon = radiusKm / (KM_PER_DEG_LAT * Math.max(0.01, Math.cos(lat * RAD)));
  return { minLat: lat - dLat, maxLat: lat + dLat, minLon: lon - dLon, maxLon: lon + dLon };
}

export function inBbox(b, lat, lon) {
  return lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon;
}

/** Mean position of a set of points (fine for points a few hundred km apart). */
export function centroid(points) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    const la = p.lat * RAD;
    const lo = p.lon * RAD;
    x += Math.cos(la) * Math.cos(lo);
    y += Math.cos(la) * Math.sin(lo);
    z += Math.sin(la);
  }
  const n = points.length || 1;
  x /= n;
  y /= n;
  z /= n;
  return { lat: toDeg(Math.atan2(z, Math.hypot(x, y))), lon: toDeg(Math.atan2(y, x)) };
}
