// Interface text for the map and phone pages' pickers, location and map
// controls, merged into the shared string table (web/shared/i18n.js) so
// t('…') finds it. Kept in its own file so app-specific strings and these
// can be edited independently.

import { STRINGS } from './i18n.js';

const EXTRA = {
  en: {
    searchCities: 'Search cities',
    searchScenarios: 'Search earthquakes',
    chooseCity: 'Where are you?',
    chooseScenario: 'Choose an earthquake',
    nearMe: 'An earthquake near me',
    nearMeSub: 'A magnitude 7.0, about 60 km from where you are',
    useMyLocation: 'Use my location',
    locating: 'Finding your location…',
    locationFailed: "Couldn't get your location. Pick a city instead.",
    noLocation: "Couldn't get your location. Allow it in your browser and try again.",
    you: 'You',
    hypothetical: 'hypothetical',
    noMatches: 'Nothing matches.',
    close: 'Close',
    legend: 'Legend',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    showAll: 'Show everything',
    change: 'Change',
  },
  es: {
    searchCities: 'Buscar ciudades',
    searchScenarios: 'Buscar sismos',
    chooseCity: '¿Dónde estás?',
    chooseScenario: 'Elige un sismo',
    nearMe: 'Un sismo cerca de mí',
    nearMeSub: 'Magnitud 7.0, a unos 60 km de donde estás',
    useMyLocation: 'Usar mi ubicación',
    locating: 'Buscando tu ubicación…',
    locationFailed: 'No se pudo obtener tu ubicación. Elige una ciudad.',
    noLocation: 'No se pudo obtener tu ubicación. Permítela en tu navegador e inténtalo de nuevo.',
    you: 'Tú',
    hypothetical: 'hipotético',
    noMatches: 'Sin resultados.',
    close: 'Cerrar',
    legend: 'Leyenda',
    zoomIn: 'Acercar',
    zoomOut: 'Alejar',
    showAll: 'Ver todo',
    change: 'Cambiar',
  },
  fa: {
    searchCities: 'جستجوی شهر',
    searchScenarios: 'جستجوی زلزله',
    chooseCity: 'کجا هستید؟',
    chooseScenario: 'یک زلزله انتخاب کنید',
    nearMe: 'زلزله‌ای نزدیک من',
    nearMeSub: 'بزرگای ۷٫۰، حدود ۶۰ کیلومتر دورتر از شما',
    useMyLocation: 'استفاده از مکان من',
    locating: 'در حال پیدا کردن مکان شما…',
    locationFailed: 'مکان شما پیدا نشد. یک شهر انتخاب کنید.',
    noLocation: 'مکان شما پیدا نشد. در مرورگر اجازه دهید و دوباره امتحان کنید.',
    you: 'شما',
    hypothetical: 'فرضی',
    noMatches: 'چیزی پیدا نشد.',
    close: 'بستن',
    legend: 'راهنما',
    zoomIn: 'بزرگ‌نمایی',
    zoomOut: 'کوچک‌نمایی',
    showAll: 'نمایش همه',
    change: 'تغییر',
  },
};

for (const [code, strings] of Object.entries(EXTRA)) {
  if (STRINGS[code]) Object.assign(STRINGS[code], strings);
}

/** Localised country name from an ISO code, falling back to the code. */
export function countryName(code, lang) {
  try {
    return new Intl.DisplayNames([lang, 'en'], { type: 'region' }).of(code) || code;
  } catch {
    return code;
  }
}
