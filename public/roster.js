// ייבוא רשימת חיילים מקובץ אקסל (xlsx), בדפדפן בלבד: הקובץ לא עולה לשום שרת.
// קובץ xlsx הוא zip של קובצי XML; קוראים אותו בעזרת DecompressionStream המובנה בדפדפן.

const td = new TextDecoder();

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** קורא את קובצי ה-zip: Map של שם → פונקציה שמחזירה את התוכן כטקסט. */
function readZip(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('הקובץ אינו קובץ אקסל (xlsx) תקין');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = new Map();
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = td.decode(u8.subarray(p + 46, p + 46 + nameLen));
    files.set(name, async () => {
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const data = u8.subarray(start, start + size);
      return td.decode(method === 8 ? await inflateRaw(data) : data);
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const unxml = (s) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) => (
  { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()]
  ?? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))));
const texts = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unxml(m[1])).join('');
const colIndex = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** הגיליון הראשון של קובץ xlsx כמערך של שורות (מערכי ערכים). */
export async function readXlsxRows(buf) {
  const files = readZip(buf);
  const shared = files.has('xl/sharedStrings.xml')
    ? [...(await files.get('xl/sharedStrings.xml')()).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1])) : [];
  const sheetName = [...files.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10))[0];
  if (!sheetName) throw new Error('לא נמצא גיליון בקובץ');
  const xml = await files.get(sheetName)();
  const rows = [];
  for (const rm of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (!rm[1]) continue;
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const inner = cm[2] ?? '';
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let value = null;
      if (type === 's') value = v != null ? shared[Number(v)] ?? '' : null;
      else if (type === 'inlineStr') value = texts(inner);
      else if (v != null) value = unxml(v);
      if (value == null || value === '') continue;
      row[ref ? colIndex(ref) : row.length] = String(value).trim();
    }
    if (row.some((c) => c)) rows.push(row);
  }
  return rows;
}

// ---------- מיפוי לעמודות ולמחלקות ----------
const norm = (s) => String(s ?? '').replace(/["'״׳`\s\-_.]/g, '');

/** מספרי המחלקות בקובץ → שמות המחלקות במערכת */
export const PLATOON_BY_NUMBER = { 5: 'רחפנים', 6: 'פת"ן', 7: 'מרגמות', 8: 'גיל', 9: 'צלפים' };

/** שם המחלקה במערכת לפי הערך בעמודת "מחלקה" (למשל 5, "מפלג", "חפק מפ"). */
export function platoonFor(rawValue, existingNames = []) {
  const raw = String(rawValue ?? '').trim();
  const n = norm(raw).replace(/^מחלקה/, '');
  if (!n) return null;
  if (PLATOON_BY_NUMBER[n]) return PLATOON_BY_NUMBER[n];
  if (n.startsWith('חפק')) return 'חפ"ק';
  if (n.startsWith('מפלג')) return 'מפל"ג';
  if (n === 'האמרים' || n === 'פתן') return 'פת"ן';
  const known = [...existingNames, ...Object.values(PLATOON_BY_NUMBER), 'חפ"ק', 'מפל"ג'].find((name) => norm(name) === n);
  return known ?? raw;
}

const HEADERS = {
  platoon: ['מחלקה', 'יחידה', 'מחלקה/יחידה'],
  personal_number: ['מספר אישי', 'מ.א', 'מא', 'מס אישי', 'מספר אישי חייל'],
  first_name: ['שם פרטי', 'פרטי'],
  last_name: ['שם משפחה', 'משפחה'],
  phone: ['טלפון', 'טלפון נייד', 'נייד', 'פלאפון', 'סלולרי', 'מספר טלפון', 'טל'],
};

/**
 * ממיר את שורות הגיליון לרשימת חיילים. לא מייבאים ת.ז. ותפקיד.
 * מחזיר { soldiers: [{ line, platoon, personal_number, first_name, last_name, phone }], problems: [...], hasPhone }
 */
export function rosterFromRows(rows, existingNames = []) {
  const isHeader = (c, key) => HEADERS[key].some((n) => norm(n) === norm(c));
  const headerAt = rows.findIndex((r) => r.some((c) => isHeader(c, 'personal_number')) && r.some((c) => isHeader(c, 'first_name')));
  if (headerAt < 0) throw new Error('לא נמצאה שורת כותרות (צריך עמודות "מחלקה", "מספר אישי", "שם פרטי", "שם משפחה")');
  const header = rows[headerAt].map((c) => String(c ?? '').trim());
  const col = Object.fromEntries(Object.keys(HEADERS).map((k) =>
    [k, header.findIndex((h) => isHeader(h, k))]));
  if (col.platoon < 0 || col.personal_number < 0 || col.first_name < 0 || col.last_name < 0) {
    throw new Error('חסרה אחת העמודות: "מחלקה", "מספר אישי", "שם פרטי", "שם משפחה"');
  }
  const soldiers = [];
  const problems = [];
  rows.slice(headerAt + 1).forEach((r, k) => {
    const line = headerAt + k + 2;
    const get = (key) => (col[key] >= 0 ? String(r[col[key]] ?? '').trim().replace(/\s+/g, ' ') : '');
    const s = {
      line,
      platoon: platoonFor(get('platoon'), existingNames),
      personal_number: get('personal_number').replace(/\D/g, ''),
      first_name: get('first_name'),
      last_name: get('last_name'),
      phone: get('phone'),
    };
    if (!s.first_name && !s.last_name && !s.personal_number) return; // שורה ריקה
    const name = `${s.first_name} ${s.last_name}`.trim();
    const reason = !s.platoon ? 'חסרה מחלקה'
      : !s.first_name || !s.last_name ? 'חסר שם'
      : s.personal_number && !/^\d{7}$/.test(s.personal_number) ? `מספר אישי לא תקין (${s.personal_number}) – צריך 7 ספרות`
      : null;
    if (reason) problems.push({ line, name, reason });
    else soldiers.push(s);
  });
  return { soldiers, problems, hasPhone: col.phone >= 0 };
}
