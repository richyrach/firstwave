// Earthquake scenarios from around the world.
//
// Historical events use approximate public catalogue parameters (USGS),
// treated as point sources. That's fine for early warning, which works on
// the first seconds of the P-wave, but it understates how far strong shaking
// reaches for very long ruptures (Nepal 2015 and Turkey–Syria 2023 broke
// 150–350 km of fault). Hypothetical scenarios are clearly marked.

const S = (id, name, region, historical, mw, lat, lon, depthKm, note, date) => ({
  id,
  name,
  region,
  historical,
  ...(date ? { date } : {}),
  mw,
  lat,
  lon,
  depthKm,
  note,
});

export const SCENARIOS = Object.freeze([
  // The Americas
  S('la-m7', 'Los Angeles M7.0 (hypothetical)', 'Americas', false, 7.0, 34.02, -118.05, 15,
    'A thrust fault breaking under the Los Angeles basin, home to more than 12 million people.'),
  S('northridge-1994', 'Northridge 1994, M6.7', 'Americas', true, 6.7, 34.213, -118.537, 18,
    'Under the San Fernando Valley, Los Angeles. 57 people died; freeways collapsed.', '1994-01-17'),
  S('loma-prieta-1989', 'Loma Prieta 1989, M6.9', 'Americas', true, 6.9, 37.04, -121.88, 18,
    'Santa Cruz Mountains, 90 km from San Francisco. 63 people died.', '1989-10-17'),
  S('seattle-m7', 'Seattle M7.0 (hypothetical)', 'Americas', false, 7.0, 47.58, -122.35, 10,
    'The Seattle fault runs right under the city.'),
  S('mexico-1985', 'Michoacán 1985, M8.0', 'Americas', true, 8.0, 18.19, -102.53, 27,
    'Off the Pacific coast, ~350 km from Mexico City, where about 10,000 people died. Distance is what gives early warning time here.', '1985-09-19'),
  S('haiti-2010', 'Haiti 2010, M7.0', 'Americas', true, 7.0, 18.457, -72.533, 13,
    'About 25 km from Port-au-Prince. One of the deadliest earthquakes ever recorded.', '2010-01-12'),
  S('ecuador-2016', 'Ecuador 2016, M7.8', 'Americas', true, 7.8, 0.38, -79.92, 21,
    'On the Pacific coast; Pedernales, Manta and Portoviejo were hit hard.', '2016-04-16'),
  // Europe, Mediterranean, Africa
  S('laquila-2009', "L'Aquila 2009, M6.3", 'Europe', true, 6.3, 42.34, 13.38, 8,
    "Under the medieval city of L'Aquila, Italy. 309 people died.", '2009-04-06'),
  S('izmit-1999', 'Izmit 1999, M7.6', 'Europe', true, 7.6, 40.75, 29.86, 17,
    'On the North Anatolian fault, east of Istanbul. About 17,000 people died.', '1999-08-17'),
  S('istanbul-m72', 'Istanbul M7.2 (hypothetical)', 'Europe', false, 7.2, 40.85, 28.6, 12,
    'A rupture under the Sea of Marmara: the scenario Istanbul prepares for.'),
  S('turkey-2023', 'Turkey–Syria 2023, M7.8', 'Middle East', true, 7.8, 37.23, 37.01, 10,
    'More than 50,000 people died. The ~350 km rupture is not captured by a point source.', '2023-02-06'),
  S('morocco-2023', 'Morocco 2023, M6.8', 'Africa', true, 6.8, 31.06, -8.39, 19,
    'High Atlas mountains, ~70 km from Marrakesh. Nearly 3,000 people died.', '2023-09-08'),
  // Asia and the Pacific
  S('bam-2003', 'Bam 2003, M6.6', 'Asia', true, 6.6, 29.0, 58.31, 10,
    'Struck before dawn; about 26,000 people died, most in collapsed mud-brick homes.', '2003-12-26'),
  S('kashmir-2005', 'Kashmir 2005, M7.6', 'Asia', true, 7.6, 34.49, 73.63, 26,
    'Near Muzaffarabad. About 86,000 people died.', '2005-10-08'),
  S('nepal-2015', 'Nepal 2015, M7.8', 'Asia', true, 7.8, 28.23, 84.73, 15,
    'The Gorkha earthquake; the rupture ran ~150 km east under Kathmandu. About 9,000 people died.', '2015-04-25'),
  S('wenchuan-2008', 'Wenchuan 2008, M7.9', 'Asia', true, 7.9, 31.0, 103.32, 19,
    'Sichuan, China. About 87,000 people died or went missing.', '2008-05-12'),
  S('chichi-1999', 'Chi-Chi 1999, M7.6', 'Asia', true, 7.6, 23.77, 120.98, 8,
    'Central Taiwan. About 2,400 people died.', '1999-09-21'),
  S('kobe-1995', 'Kobe 1995, M6.9', 'Asia', true, 6.9, 34.58, 135.02, 17,
    'The Great Hanshin earthquake. More than 6,400 people died.', '1995-01-17'),
  S('tokyo-m73', 'Tokyo M7.3 (hypothetical)', 'Asia', false, 7.3, 35.65, 139.8, 25,
    'An inland earthquake under northern Tokyo Bay, the scenario Japan plans for.'),
  S('christchurch-2011', 'Christchurch 2011, M6.2', 'Pacific', true, 6.2, -43.58, 172.68, 5,
    'Shallow, and right under the city. 185 people died.', '2011-02-22'),
  // A small one, to check the network stays calm
  S('la-m45', 'Los Angeles M4.5 (hypothetical, small)', 'Americas', false, 4.5, 34.06, -118.3, 8,
    'A small earthquake: tests whether the network notices and stays calm.'),
]);

export const DEFAULT_SCENARIO = 'la-m7';

export function getScenario(id) {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new RangeError(`Unknown scenario "${id}". Try: ${SCENARIOS.map((x) => x.id).join(', ')}`);
  return s;
}

/** A scenario from arbitrary parameters. */
export function customScenario({ lat, lon, depthKm = 10, mw, name }) {
  if (!(mw >= 2 && mw <= 9.5)) throw new RangeError('Magnitude must be between 2 and 9.5');
  if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) throw new RangeError('Bad coordinates');
  return { id: 'custom', name: name || `Custom M${mw}`, region: 'Custom', historical: false, mw, lat, lon, depthKm };
}
