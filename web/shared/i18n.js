// Interface text in English and Persian.
// Persian alert wording follows the "sit, take cover, hold on" phrasing
// taught in Iranian earthquake drills (بنشین، پناه بگیر، نگه دار).

const STRINGS = {
  en: {
    phoneLink: 'This phone as a sensor',
    noEvent: 'No earthquake right now. The network is listening.',
    epicentre: 'Epicentre',
    depth: 'Depth',
    origin: 'Origin (UTC)',
    firstAlert: 'First alert',
    reporting: 'Phones reporting',
    recordSection: 'Record section',
    sectionHint: 'Each dot is a phone that felt the quake: when (across) and how far from the epicentre (down). Real earthquakes line up on the P and S curves.',
    whoShakes: 'Who shakes, and when',
    drill: 'Simulate an earthquake',
    scenario: 'Scenario',
    phones: 'Phones',
    run: 'Run',
    stateCandidate: 'Checking',
    stateAlerting: 'Alert out',
    stateCancelled: 'Cancelled',
    stateClosed: 'Over',
    afterOrigin: 'after it began',
    noCities: 'No city is expected to feel this.',
    inSeconds: (s) => `in ${s} s`,
    now: 'shaking now',
    passed: 'passed',
    preparing: (d, n) => `Simulating ${d} of ${n} phones: sensors, noise and the on-phone detector…`,
    startsIn: (s) => `Earthquake in ${s} s. Watch the map.`,
    running: 'The earthquake is happening now.',
    finished: 'Finished. How the network did:',
    stopped: 'Stopped.',
    legendP: 'P-wave front (fast, mostly harmless)',
    legendS: 'S-wave front (slower, does the damage)',
    legendPhone: 'Phones listening',
    legendTrig: 'Phone triggered',
    legendMmi: 'Expected shaking (MMI)',
    resFirst: 'First alert',
    resLoc: 'Epicentre error',
    resMag: 'Magnitude: first → final (true)',
    resNeed: 'People who needed to take cover',
    resTimely: 'Warned before the shaking',
    resLate: 'Warned too late',
    resMissed: 'Not warned',
    resWarn: 'Median warning',
    resOver: 'Told to take cover for weak shaking',
    km: 'km',
    simOnly: 'Simulation',
    trueEpicentre: 'true epicentre (simulation)',
    // phone client
    appTitle: 'Firstwave',
    listening: 'Listening',
    listeningHint: 'Leave the phone flat on a table. It feels the ground like a seismometer.',
    settling: 'Settling',
    settlingHint: 'Keep the phone still for 20 seconds.',
    moved: 'Paused',
    movedHint: 'The phone moved. Put it down and it will listen again.',
    noSensor: 'No motion sensor',
    noSensorHint: 'This browser does not give motion data. Try Chrome on Android, over https.',
    startSensor: 'Start listening',
    permissionHint: 'Firstwave needs the motion sensor and your rough location (to the nearest kilometre).',
    noise: 'noise',
    rate: 'rate',
    server: 'server',
    connected: 'connected',
    offline: 'offline',
    location: 'location',
    pickCity: 'Pick your city',
    useGps: 'Use my location',
    drillButton: 'Practise an alert',
    alertAction: 'Earthquake!',
    alertActionLine: 'Strong shaking expected',
    alertAware: 'Earthquake detected',
    alertAwareLine: 'Light shaking possible',
    shakingIn: 'Shaking in',
    seconds: 'seconds',
    shakingNow: 'Shaking now',
    dropCover: 'Drop, cover, hold on.',
    dropCoverDetail: 'Get under a sturdy table and hold on. Stay away from windows. Do not run outside.',
    outdoors: 'Outdoors: move away from buildings, walls and power lines.',
    cancelledTitle: 'Alert cancelled',
    cancelledLine: 'The network decided this was not an earthquake. Sorry.',
    dismiss: 'Dismiss',
    drillTag: 'Drill',
    magnitudeNear: (m, km) => `Magnitude ${m}, ${km} km away`,
    lastTrigger: 'last trigger',
    never: 'never',
  },
  fa: {
    phoneLink: 'این گوشی به عنوان حسگر',
    noEvent: 'الان زلزله‌ای نیست. شبکه در حال گوش دادن است.',
    epicentre: 'مرکز زلزله',
    depth: 'عمق',
    origin: 'زمان وقوع (UTC)',
    firstAlert: 'اولین هشدار',
    reporting: 'گوشی‌های گزارش‌دهنده',
    recordSection: 'نمودار فاصله و زمان',
    sectionHint: 'هر نقطه یک گوشی است که لرزش را حس کرده: چه زمانی (افقی) و در چه فاصله‌ای از مرکز (عمودی). زلزله‌های واقعی روی منحنی‌های P و S می‌نشینند.',
    whoShakes: 'کجا می‌لرزد و کی',
    drill: 'شبیه‌سازی زلزله',
    scenario: 'سناریو',
    phones: 'گوشی‌ها',
    run: 'اجرا',
    stateCandidate: 'در حال بررسی',
    stateAlerting: 'هشدار ارسال شد',
    stateCancelled: 'لغو شد',
    stateClosed: 'تمام شد',
    afterOrigin: 'پس از شروع',
    noCities: 'انتظار نمی‌رود شهری این را حس کند.',
    inSeconds: (s) => `${toFa(s)} ثانیه دیگر`,
    now: 'الان می‌لرزد',
    passed: 'گذشت',
    preparing: (d, n) => `شبیه‌سازی ${toFa(d)} از ${toFa(n)} گوشی: حسگرها، نویز و آشکارساز روی گوشی…`,
    startsIn: (s) => `زلزله تا ${toFa(s)} ثانیه دیگر. نقشه را نگاه کنید.`,
    running: 'زلزله همین الان در جریان است.',
    finished: 'تمام شد. عملکرد شبکه:',
    stopped: 'متوقف شد.',
    legendP: 'جبهه موج P (سریع، معمولاً بی‌خطر)',
    legendS: 'جبهه موج S (کندتر، خسارت‌زا)',
    legendPhone: 'گوشی‌های در حال گوش دادن',
    legendTrig: 'گوشی‌ای که لرزش را ثبت کرد',
    legendMmi: 'شدت لرزش مورد انتظار (MMI)',
    resFirst: 'اولین هشدار',
    resLoc: 'خطای مکان مرکز',
    resMag: 'بزرگا: اول ← آخر (واقعی)',
    resNeed: 'کسانی که باید پناه می‌گرفتند',
    resTimely: 'هشدار پیش از لرزش',
    resLate: 'هشدار دیرهنگام',
    resMissed: 'بدون هشدار',
    resWarn: 'میانه زمان هشدار',
    resOver: 'هشدار پناه‌گیری برای لرزش ضعیف',
    km: 'کیلومتر',
    simOnly: 'شبیه‌سازی',
    trueEpicentre: 'مرکز واقعی (شبیه‌سازی)',
    appTitle: 'موج اول',
    listening: 'در حال گوش دادن',
    listeningHint: 'گوشی را صاف روی میز بگذارید. مثل یک لرزه‌نگار زمین را حس می‌کند.',
    settling: 'در حال آرام گرفتن',
    settlingHint: 'گوشی را ۲۰ ثانیه ثابت نگه دارید.',
    moved: 'متوقف',
    movedHint: 'گوشی جابه‌جا شد. آن را زمین بگذارید تا دوباره گوش بدهد.',
    noSensor: 'حسگر حرکت در دسترس نیست',
    noSensorHint: 'این مرورگر داده حرکت نمی‌دهد. کروم اندروید را با https امتحان کنید.',
    startSensor: 'شروع گوش دادن',
    permissionHint: 'موج اول به حسگر حرکت و مکان تقریبی شما (تا حدود یک کیلومتر) نیاز دارد.',
    noise: 'نویز',
    rate: 'نرخ',
    server: 'سرور',
    connected: 'متصل',
    offline: 'قطع',
    location: 'مکان',
    pickCity: 'شهرتان را انتخاب کنید',
    useGps: 'از مکان من استفاده کن',
    drillButton: 'تمرین هشدار',
    alertAction: 'زلزله!',
    alertActionLine: 'لرزش شدید در راه است',
    alertAware: 'زلزله ثبت شد',
    alertAwareLine: 'ممکن است لرزش خفیف حس شود',
    shakingIn: 'لرزش تا',
    seconds: 'ثانیه دیگر',
    shakingNow: 'الان می‌لرزد',
    dropCover: 'بنشینید، پناه بگیرید، محکم نگه دارید.',
    dropCoverDetail: 'زیر یک میز محکم بروید و پایه‌اش را بگیرید. از پنجره دور بمانید. به بیرون ندوید.',
    outdoors: 'اگر بیرون هستید: از ساختمان‌ها، دیوارها و سیم‌های برق دور شوید.',
    cancelledTitle: 'هشدار لغو شد',
    cancelledLine: 'شبکه تشخیص داد که این زلزله نبود. ببخشید.',
    dismiss: 'بستن',
    drillTag: 'تمرین',
    magnitudeNear: (m, km) => `بزرگای ${toFa(m)}، ${toFa(km)} کیلومتر دورتر`,
    lastTrigger: 'آخرین ثبت',
    never: 'هیچ‌وقت',
  },
};

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

export function toFa(x) {
  return String(x).replace(/[0-9]/g, (d) => FA_DIGITS[d]).replace(/\./g, '٫').replace(/-/g, '−');
}

function initialLang() {
  try {
    const saved = localStorage.getItem('firstwave.lang');
    if (saved === 'en' || saved === 'fa') return saved;
  } catch {
    /* storage blocked */
  }
  return (navigator.language || '').toLowerCase().startsWith('fa') ? 'fa' : 'en';
}

let current = initialLang();

export function lang() {
  return current;
}

export function t(key, ...args) {
  const v = STRINGS[current][key] ?? STRINGS.en[key] ?? key;
  return typeof v === 'function' ? v(...args) : v;
}

/** Format a number for display in the current language. */
export function n(x) {
  return current === 'fa' ? toFa(x) : String(x);
}

export function setLang(l) {
  current = l === 'fa' ? 'fa' : 'en';
  try {
    localStorage.setItem('firstwave.lang', current);
  } catch {
    /* private mode */
  }
  document.documentElement.lang = current;
  document.documentElement.dir = current === 'fa' ? 'rtl' : 'ltr';
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
}
