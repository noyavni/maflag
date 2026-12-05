// לוח השנה של מדינת ישראל: שעון ישראל, תאריך עברי, חגים ומועדים.
// הכל מחושב בדפדפן בעזרת Intl (לוח השנה העברי המובנה), בלי שירות חיצוני.

export const TZ = 'Asia/Jerusalem';

const HEB_MONTHS = {
  Tishri: 'תשרי', Heshvan: 'חשוון', Kislev: 'כסלו', Tevet: 'טבת', Shevat: 'שבט', Adar: 'אדר', 'Adar I': 'אדר א׳',
  'Adar II': 'אדר ב׳', Nisan: 'ניסן', Iyar: 'אייר', Sivan: 'סיוון', Tamuz: 'תמוז', Av: 'אב', Elul: 'אלול',
};
const WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

/** מספר באותיות עבריות (גימטריה), למשל 25 → כ״ה, 787 → תשפ״ז. */
export function gematria(n) {
  n %= 1000;
  const parts = [];
  for (const [v, l] of [[400, 'ת'], [300, 'ש'], [200, 'ר'], [100, 'ק']]) while (n >= v) { parts.push(l); n -= v; }
  if (n === 15) parts.push('ט', 'ו');
  else if (n === 16) parts.push('ט', 'ז');
  else {
    for (const [v, l] of [[90, 'צ'], [80, 'פ'], [70, 'ע'], [60, 'ס'], [50, 'נ'], [40, 'מ'], [30, 'ל'], [20, 'כ'], [10, 'י']]) if (n >= v) { parts.push(l); n -= v; break; }
    if (n) parts.push('אבגדהוזחט'[n - 1]);
  }
  return parts.length === 1 ? `${parts[0]}׳` : `${parts.slice(0, -1).join('')}״${parts.at(-1)}`;
}

/** 'YYYY-MM-DD' → Date בצהרי היום ב-UTC (כך היום האזרחי לא "זז" בגלל אזורי זמן). */
const civil = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)); };
const addDays = (day, n) => new Date(civil(day).getTime() + n * 864e5).toISOString().slice(0, 10);

/** היום של עכשיו לפי שעון ישראל, בפורמט YYYY-MM-DD. */
export const todayInIsrael = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: TZ });

export function hebrewParts(day) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
    .formatToParts(civil(day)).map((x) => [x.type, x.value]));
  return { day: Number(p.day), month: p.month, year: Number(p.year) };
}

/** תאריך עברי מלא, למשל: כ״ה בכסלו תשפ״ז */
export function hebrewDate(day) {
  const h = hebrewParts(day);
  return `${gematria(h.day)} ב${HEB_MONTHS[h.month] ?? h.month} ${gematria(h.year)}`;
}

export const weekdayOf = (day) => civil(day).getUTCDay();
export const weekdayName = (day) => WEEKDAYS[weekdayOf(day)];

/** תאריך לועזי עם יום בשבוע, למשל: יום ראשון, 20.12.2026 */
export function gregorianWithDay(day) {
  const [y, m, d] = day.split('-');
  return `יום ${weekdayName(day)}, ${d}.${m}.${y}`;
}

// יום בשבוע של תאריך עברי מסוים באותו חודש (לחגים שנדחים או מוקדמים)
const weekdayOfHebDay = (day, h, target) => (((weekdayOf(day) - (h.day - target)) % 7) + 7) % 7;

/** שם החג או המועד הישראלי שחל בתאריך (YYYY-MM-DD), או null. */
export function holidayOn(day) {
  const h = hebrewParts(day);
  const { month: m, day: d } = h;
  if (m === 'Tishri') {
    if (d === 1 || d === 2) return 'ראש השנה';
    if (d === 10) return 'יום כיפור';
    if (d === 15) return 'סוכות';
    if (d >= 16 && d <= 21) return 'חול המועד סוכות';
    if (d === 22) return 'שמיני עצרת ושמחת תורה';
  }
  for (let k = 0; k < 8; k++) {
    const p = hebrewParts(addDays(day, -k));
    if (p.month === 'Kislev' && p.day === 25) return `חנוכה (נר ${gematria(k + 1)})`;
  }
  if (m === 'Shevat' && d === 15) return 'ט״ו בשבט';
  if ((m === 'Adar' || m === 'Adar II') && d === 14) return 'פורים';
  if (m === 'Nisan') {
    if (d === 15) return 'פסח';
    if (d >= 16 && d <= 20) return 'חול המועד פסח';
    if (d === 21) return 'שביעי של פסח';
    // יום השואה: כ״ז בניסן; אם חל ביום שישי מוקדם לחמישי, אם ביום ראשון נדחה לשני
    const w = weekdayOfHebDay(day, h, 27);
    const shoah = w === 5 ? 26 : w === 0 ? 28 : 27;
    if (d === shoah) return 'יום הזיכרון לשואה ולגבורה';
  }
  if (m === 'Iyar') {
    // יום העצמאות: ה׳ באייר; שישי/שבת → מוקדם לחמישי, שני → נדחה לשלישי. יום הזיכרון – יום לפני.
    const w = weekdayOfHebDay(day, h, 5);
    const atzmaut = w === 5 ? 4 : w === 6 ? 3 : w === 1 ? 6 : 5;
    if (d === atzmaut - 1) return 'יום הזיכרון לחללי מערכות ישראל';
    if (d === atzmaut) return 'יום העצמאות';
    if (d === 28) return 'יום ירושלים';
  }
  if (m === 'Sivan' && d === 6) return 'שבועות';
  if (m === 'Av') {
    const w = weekdayOfHebDay(day, h, 9);
    if (d === (w === 6 ? 10 : 9)) return 'תשעה באב';
  }
  return null;
}

/** החג הקרוב (כולל היום), עד שנה קדימה. */
export function nextHoliday(fromDay) {
  for (let k = 0; k < 400; k++) {
    const day = addDays(fromDay, k);
    const name = holidayOn(day);
    if (name && !name.startsWith('חול המועד') && !/נר (?!א׳)/.test(name)) return { day, name, inDays: k };
  }
  return null;
}

/** תאריך ושעה מקומיים בישראל ('YYYY-MM-DD', 'HH:MM') → רגע מדויק (Date), כולל שעון קיץ. */
export function israelLocalToDate(day, time = '00:00') {
  const [y, m, d] = day.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return new Date(guess - (local - guess));
}

/** שעון ישראל כרגע: שעה, תאריך לועזי עם יום ותאריך עברי. */
export function israelNow(now = new Date()) {
  const day = todayInIsrael(now);
  return {
    day,
    time: now.toLocaleTimeString('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }),
    gregorian: gregorianWithDay(day),
    hebrew: hebrewDate(day),
    holiday: holidayOn(day),
    shabbat: weekdayOf(day) === 6,
  };
}

/** פירוק משך זמן (מילישניות) לימים, שעות, דקות ושניות. */
export function splitDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { days: Math.floor(s / 86400), hours: Math.floor((s % 86400) / 3600), minutes: Math.floor((s % 3600) / 60), seconds: s % 60 };
}
