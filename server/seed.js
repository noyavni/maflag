import { israeliIdCheckDigit } from './validate.js';
import { seedPlatoonKits } from './db.js';

const FIRST_NAMES = [
  'נועם', 'איתי', 'יונתן', 'עומר', 'אורי', 'דניאל', 'אריאל', 'יהונתן', 'עידו', 'רועי',
  'אלון', 'תומר', 'נדב', 'אביב', 'גיא', 'עמית', 'יואב', 'ליאור', 'שחר', 'בן',
  'מאור', 'אסף', 'הראל', 'אלעד', 'דור', 'אופק', 'ניר', 'שי', 'רון', 'עדי',
  'מיכאל', 'איתמר', 'נתנאל', 'אליה', 'יוסף', 'משה', 'דוד', 'אהרון', 'אוראל', 'טל',
];

const LAST_NAMES = [
  'כהן', 'לוי', 'מזרחי', 'פרץ', 'ביטון', 'דהן', 'אברהם', 'פרידמן', 'אזולאי', 'מלכה',
  'כץ', 'יוסף', 'עמר', 'אוחיון', 'חדד', 'גבאי', 'שפירא', 'בן דוד', 'אדרי', 'שטרן',
  'רוזנברג', 'נחום', 'סויסה', 'אלמוג', 'גולן', 'ברק', 'שמעוני', 'וקנין', 'טל', 'רבינוביץ',
];

/** המחלקות והיחידות בפלוגה, לפי הסדר. */
export const PLATOON_NAMES = ['חפ"ק', 'מפל"ג', 'רחפנים', 'פת"ן', 'מרגמות', 'גיל', 'צלפים'];

/** תפקידים לדוגמה בכל יחידה, לפי הסדר (החייל הראשון הוא המפקד). */
const ROLES = {
  'חפ"ק': ['מ"פ', 'סמ"פ', 'רס"פ', 'מש"ק אג"ם', 'קשר מ"פ', 'קשר', 'חובש פלוגתי', 'נהג', 'סמב"צ', 'לוחם'],
  'מפל"ג': ['מפקד מפל"ג', 'סמל מפל"ג', 'מש"ק לוגיסטיקה', 'אפסנאי', 'נשקיה', 'חשמלאי', 'נהג', 'נהג', 'טבח', 'לוחם'],
  'רחפנים': ['מפקד רחפנים', 'סמל', 'מ"כ', 'מפעיל רחפן', 'מפעיל רחפן', 'מפעיל רחפן', 'מפעיל רחפן', 'טכנאי רחפנים', 'תצפיתן', 'לוחם'],
  'פת"ן': ['מפקד פת"ן', 'סמל', 'מפקד רכב', 'מפקד רכב', 'נהג האמר', 'נהג האמר', 'מקלען', 'מקלען', 'קשר', 'לוחם'],
  'מרגמות': ['מפקד מרגמות', 'סמל', 'מפקד צוות', 'מפקד צוות', 'כוונן', 'כוונן', 'טען', 'טען', 'מכוון אש', 'לוחם'],
  'גיל': ['מפקד גיל', 'סמל', 'מפקד צוות', 'מפקד צוות', 'יורה גיל', 'יורה גיל', 'עוזר יורה', 'עוזר יורה', 'תצפיתן', 'לוחם'],
  'צלפים': ['מפקד צלפים', 'סמל', 'צלף', 'צלף', 'צלף', 'צלף', 'מכוון צלף', 'מכוון צלף', 'תצפיתן', 'לוחם'],
};
const roleFor = (unit, i) => (ROLES[unit] ?? ['מפקד מחלקה', 'סמל', 'מ"כ', 'מ"כ'])[i] ?? 'לוחם';

/** פריטי מלאי התחלתיים. פריט עם serial_prefix מנוהל לפי מספרי צ'. */
const ITEMS = [
  // ציוד כללי של הפלוגה – כל חייל יכול לחתום עליו
  { name: 'רובה M4', category: 'נשק', serial_prefix: '87', count: 80 },
  { name: 'כוונת M5', category: 'אופטיקה', serial_prefix: 'M5', count: 45 },
  { name: 'משקפת ראיית לילה', category: 'אופטיקה', serial_prefix: 'NV', count: 20 },
  { name: 'מכשיר קשר אישי', category: 'קשר', serial_prefix: 'RD', count: 25 },
  { name: 'קסדה', category: 'מיגון', quantity: 90 },
  { name: 'וסט קרמי', category: 'מיגון', quantity: 85 },
  { name: 'אפוד לחימה', category: 'ציוד אישי', quantity: 90 },
  { name: 'מחסנית', category: 'נשק', quantity: 600 },
  { name: 'מימייה', category: 'ציוד אישי', quantity: 200 },
  { name: 'שק שינה', category: 'ציוד אישי', quantity: 90 },
  { name: 'ערכת עזרה ראשונה אישית', category: 'רפואה', quantity: 100 },
  { name: 'פנס ראש', category: 'ציוד אישי', quantity: 70 },
  { name: 'ברך (כיסוי ראש)', category: 'ציוד אישי', quantity: 120 },
  { name: 'אלונקה', category: 'רפואה', quantity: 10 },

  // ציוד מחלקתי (ייעודי) – 3 פריטים לכל מחלקה, שייך למחלקה אחת בלבד
  { unit: 'חפ"ק', name: 'מכשיר קשר רכבי', category: 'קשר', serial_prefix: 'VR', count: 8 },
  { unit: 'חפ"ק', name: 'מחשב שליטה חפ"ק', category: 'שליטה', serial_prefix: 'CP', count: 6 },
  { unit: 'חפ"ק', name: 'אנטנת שדה', category: 'קשר', quantity: 6 },
  { unit: 'מפל"ג', name: 'אוהל פיקוד', category: 'מחנאות', quantity: 6 },
  { unit: 'מפל"ג', name: 'גנרטור', category: 'חשמל', serial_prefix: 'GN', count: 2 },
  { unit: 'מפל"ג', name: 'משקפת שדה', category: 'אופטיקה', quantity: 8 },
  { unit: 'רחפנים', name: 'רחפן', category: 'רחפנים', serial_prefix: 'DR', count: 12 },
  { unit: 'רחפנים', name: 'שלט רחפן', category: 'רחפנים', serial_prefix: 'RC', count: 12 },
  { unit: 'רחפנים', name: 'סוללת רחפן', category: 'רחפנים', quantity: 48 },
  { unit: 'פת"ן', name: 'רכב האמר', category: 'רכב', serial_prefix: 'HM', count: 6 },
  { unit: 'פת"ן', name: 'מקלע MAG', category: 'נשק', serial_prefix: 'MG', count: 6 },
  { unit: 'פת"ן', name: 'ערכת חילוץ לרכב', category: 'רכב', quantity: 6 },
  { unit: 'מרגמות', name: 'מרגמה 60 מ"מ', category: 'מרגמות', serial_prefix: 'MR', count: 6 },
  { unit: 'מרגמות', name: 'כוונת מרגמה', category: 'אופטיקה', serial_prefix: 'MS', count: 6 },
  { unit: 'מרגמות', name: 'לוח בסיס למרגמה', category: 'מרגמות', quantity: 6 },
  { unit: 'גיל', name: 'משגר גיל', category: 'נ"ט', serial_prefix: 'GL', count: 8 },
  { unit: 'גיל', name: 'יחידת כינון גיל', category: 'נ"ט', serial_prefix: 'GC', count: 8 },
  { unit: 'גיל', name: 'חצובת משגר', category: 'נ"ט', quantity: 8 },
  { unit: 'צלפים', name: 'רובה צלפים', category: 'נשק', serial_prefix: 'SN', count: 10 },
  { unit: 'צלפים', name: 'כוונת צלפים', category: 'אופטיקה', serial_prefix: 'SC', count: 10 },
  { unit: 'צלפים', name: 'מד טווח לייזר', category: 'אופטיקה', serial_prefix: 'LR', count: 5 },
];

/** מחולל מספרים פסאודו-אקראי עם זרע קבוע, כדי שהנתונים יהיו זהים בכל הרצה. */
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedDatabase(db, { platoons = PLATOON_NAMES, soldiersPerPlatoon = 10, seed = 2026 } = {}) {
  const existing = db.prepare('SELECT COUNT(*) AS n FROM platoons').get().n;
  if (existing > 0) return false;

  const rand = mulberry32(seed);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const digits = (n) => Array.from({ length: n }, () => Math.floor(rand() * 10)).join('');

  const usedPn = new Set();
  const usedId = new Set();

  db.exec('BEGIN');
  try {
    const insPlatoon = db.prepare('INSERT INTO platoons (id, name) VALUES (?, ?)');
    const insSoldier = db.prepare(`INSERT INTO soldiers (platoon_id, first_name, last_name, personal_number, id_number, phone, role)
                                   VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (let p = 1; p <= platoons.length; p++) {
      insPlatoon.run(p, platoons[p - 1]);
      for (let i = 0; i < soldiersPerPlatoon; i++) {
        let pn;
        do pn = String(5 + Math.floor(rand() * 5)) + digits(6); while (usedPn.has(pn));
        usedPn.add(pn);
        let id;
        do { const f = String(2 + Math.floor(rand() * 2)) + digits(7); id = f + israeliIdCheckDigit(f); } while (usedId.has(id));
        usedId.add(id);
        const phone = '05' + pick(['0', '2', '3', '4', '8']) + digits(7);
        insSoldier.run(p, pick(FIRST_NAMES), pick(LAST_NAMES), pn, id, phone, roleFor(platoons[p - 1], i));
      }
    }

    const insItem = db.prepare('INSERT INTO items (name, category, serialized, total_qty, platoon_id) VALUES (?, ?, ?, ?, ?)');
    const unitId = (name) => (name ? platoons.indexOf(name) + 1 || null : null);
    const insUnit = db.prepare('INSERT INTO item_units (item_id, serial) VALUES (?, ?)');
    for (const it of ITEMS) {
      const serialized = !!it.serial_prefix;
      const itemId = Number(insItem.run(it.name, it.category, serialized ? 1 : 0, serialized ? 0 : it.quantity, unitId(it.unit)).lastInsertRowid);
      if (serialized) {
        const used = new Set();
        while (used.size < it.count) used.add(it.serial_prefix + digits(5));
        [...used].sort().forEach((s) => insUnit.run(itemId, s));
      }
    }
    // יום גיוס ויום שחרור לדוגמה: גיוס לפני שבועיים, שחרור בעוד חודשיים (שעון ישראל)
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    const shift = (n) => new Date(Date.parse(today + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
    const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
    for (const [k, v] of [['enlist_date', shift(-14)], ['enlist_time', '08:00'], ['release_date', shift(60)], ['release_time', '16:00']]) insSetting.run(k, v);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  seedPlatoonKits(db);
  return true;
}
