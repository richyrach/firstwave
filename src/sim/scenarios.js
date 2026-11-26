// Earthquake scenarios.
//
// Historical events use approximate public catalogue parameters (USGS),
// treated as point sources. That's fine for early warning, which works on
// the first seconds of the P-wave, but it understates how far strong shaking
// reaches for very long ruptures (the 2023 Turkey earthquake broke ~350 km of
// fault). Hypothetical scenarios are clearly marked as such.

export const SCENARIOS = Object.freeze([
  {
    id: 'tehran-m7',
    name: 'Tehran M7.0 (hypothetical)',
    fa: 'تهران — بزرگای ۷٫۰ (فرضی)',
    historical: false,
    mw: 7.0,
    lat: 35.8,
    lon: 51.45,
    depthKm: 12,
    note: 'A rupture near the North Tehran fault, close to a city of ~9 million.',
  },
  {
    id: 'bam-2003',
    name: 'Bam 2003, M6.6',
    fa: 'بم ۱۳۸۲ — بزرگای ۶٫۶',
    historical: true,
    date: '2003-12-26',
    mw: 6.6,
    lat: 29.0,
    lon: 58.31,
    depthKm: 10,
    note: 'Struck before dawn; about 26,000 people died, most in collapsed mud-brick homes.',
  },
  {
    id: 'kermanshah-2017',
    name: 'Kermanshah 2017, M7.3',
    fa: 'کرمانشاه ۱۳۹۶ — بزرگای ۷٫۳',
    historical: true,
    date: '2017-11-12',
    mw: 7.3,
    lat: 34.91,
    lon: 45.96,
    depthKm: 19,
    note: 'On the Iran–Iraq border; Sarpol-e Zahab was hit hardest. More than 600 people died.',
  },
  {
    id: 'manjil-1990',
    name: 'Manjil–Rudbar 1990, M7.4',
    fa: 'منجیل و رودبار ۱۳۶۹ — بزرگای ۷٫۴',
    historical: true,
    date: '1990-06-20',
    mw: 7.4,
    lat: 36.96,
    lon: 49.41,
    depthKm: 19,
    note: 'Struck late at night; tens of thousands of people died across Gilan and Zanjan.',
  },
  {
    id: 'turkey-2023',
    name: 'Turkey–Syria 2023, M7.8',
    fa: 'ترکیه و سوریه ۲۰۲۳ — بزرگای ۷٫۸',
    historical: true,
    date: '2023-02-06',
    mw: 7.8,
    lat: 37.23,
    lon: 37.01,
    depthKm: 10,
    note: 'More than 50,000 people died. The ~350 km rupture is not captured by a point source.',
  },
  {
    id: 'izmit-1999',
    name: 'Izmit 1999, M7.6',
    fa: 'ازمیت ۱۹۹۹ — بزرگای ۷٫۶',
    historical: true,
    date: '1999-08-17',
    mw: 7.6,
    lat: 40.75,
    lon: 29.86,
    depthKm: 17,
    note: 'On the North Anatolian fault, east of Istanbul. About 17,000 people died.',
  },
  {
    id: 'istanbul-m72',
    name: 'Istanbul M7.2 (hypothetical)',
    fa: 'استانبول — بزرگای ۷٫۲ (فرضی)',
    historical: false,
    mw: 7.2,
    lat: 40.85,
    lon: 28.6,
    depthKm: 12,
    note: 'A rupture under the Sea of Marmara, the scenario Istanbul prepares for.',
  },
  {
    id: 'tabriz-m7',
    name: 'Tabriz M7.0 (hypothetical)',
    fa: 'تبریز — بزرگای ۷٫۰ (فرضی)',
    historical: false,
    mw: 7.0,
    lat: 38.12,
    lon: 46.2,
    depthKm: 12,
    note: 'On the North Tabriz fault, which last broke in a large earthquake in 1780.',
  },
  {
    id: 'mashhad-m65',
    name: 'Mashhad M6.5 (hypothetical)',
    fa: 'مشهد — بزرگای ۶٫۵ (فرضی)',
    historical: false,
    mw: 6.5,
    lat: 36.35,
    lon: 59.3,
    depthKm: 12,
    note: 'A moderate earthquake west of Iran’s second-largest city.',
  },
  {
    id: 'qom-m6',
    name: 'Qom M6.0 (hypothetical)',
    fa: 'قم — بزرگای ۶٫۰ (فرضی)',
    historical: false,
    mw: 6.0,
    lat: 34.75,
    lon: 50.7,
    depthKm: 10,
    note: 'A moderate earthquake between Qom and Tehran.',
  },
  {
    id: 'tehran-m45',
    name: 'Tehran M4.5 (hypothetical, small)',
    fa: 'تهران — بزرگای ۴٫۵ (فرضی، کوچک)',
    historical: false,
    mw: 4.5,
    lat: 35.75,
    lon: 51.6,
    depthKm: 8,
    note: 'A small earthquake: tests whether the network notices and stays calm.',
  },
]);

export function getScenario(id) {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new RangeError(`Unknown scenario "${id}". Try: ${SCENARIOS.map((x) => x.id).join(', ')}`);
  return s;
}

/** A scenario from arbitrary parameters. */
export function customScenario({ lat, lon, depthKm = 10, mw, name }) {
  if (!(mw >= 2 && mw <= 9.5)) throw new RangeError('Magnitude must be between 2 and 9.5');
  if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) throw new RangeError('Bad coordinates');
  return { id: 'custom', name: name || `Custom M${mw}`, historical: false, mw, lat, lon, depthKm };
}
