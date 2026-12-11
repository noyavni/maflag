// "מלא מחדש": פירוק הטקסט החופשי שסמל המחלקה כתב לשורות מסודרות (שם, כמות, פריט מתאים במלאי).
// קוד טהור – רץ גם בשרת וגם בדפדפן.

const HEB_NUM = {
  אחד: 1, אחת: 1, שניים: 2, שנים: 2, שתיים: 2, שתים: 2, שני: 2, שתי: 2, זוג: 2, זוגות: 2,
  שלוש: 3, שלושה: 3, ארבע: 4, ארבעה: 4, חמש: 5, חמישה: 5, שש: 6, שישה: 6, שבע: 7, שבעה: 7,
  שמונה: 8, תשע: 9, תשעה: 9, עשר: 10, עשרה: 10,
};
const UNIT_WORDS = /\s*(?:יח['׳]?|יחידות|יחידה|pcs)\s*$/i;
const FILLER = /^(?:צריך|צריכים|חסר|חסרים|חסרות|נא|בבקשה|גם|עוד|אנחנו|לנו)\s+/;
const MAX_QTY = 999;
// שורות שאינן דרישה: פתיחה, תודה, כותרת
const SKIP = /^(?:היי|הי|שלום|אהלן|הלו|יו|תודה(?: רבה)?|תודה לכם|צריכים|צריך|חסר|חסרים|זהו|זה הכל|זהו זה|בבקשה|אחי|אחלה)[\s!.,🙏👍]*$/;

/** מחלק את הטקסט לשורות: ירידת שורה, פסיק, נקודה-פסיק, "+". */
function splitParts(text) {
  return String(text ?? '')
    .split(/\r?\n|[,;،]|\s\+\s/)
    .map((s) => s.replace(/^[\s•\-–—*·>]+/, '').replace(/^\d{1,2}[.)]\s+/, '').replace(/[\s.!]+$/, '').trim())
    .filter((s) => /[\p{L}]/u.test(s) && !/:$/.test(s) && !SKIP.test(s));
}

/** שורה אחת → { name, quantity }. */
export function parseLine(raw) {
  let s = raw.replace(/\s+/g, ' ').trim();
  let qty = null;
  const take = (re, nameIdx, qtyIdx) => {
    const m = s.match(re);
    if (!m) return false;
    qty = Number(m[qtyIdx]);
    s = m[nameIdx];
    return true;
  };
  s = s.replace(FILLER, '').replace(FILLER, '');
  const paren = s.match(/\((\d{1,3})\)/);
  if (paren) { qty = Number(paren[1]); s = s.replace(paren[0], ' '); }
  else if (take(/^(\d{1,3})\s*(?:x|×|\*)?\s+(.+)$/i, 2, 1)) { /* 5 מחסניות */ }
  else if (take(/^(.+?)\s*(?:[-–:=]|x|×|\*)\s*(\d{1,3})(?:\s*(?:יח['׳]?|יחידות))?$/i, 1, 2)) { /* מחסניות - 5 / מחסניות x5 */ }
  else if (take(/^(.+?)\s+(\d{1,3})(?:\s*(?:יח['׳]?|יחידות))?$/, 1, 2)) { /* מחסניות 5 */ }
  else {
    const words = s.split(' ');
    if (words.length > 1 && HEB_NUM[words[0]]) { qty = HEB_NUM[words[0]]; s = words.slice(1).join(' '); }
    else if (words.length > 1 && HEB_NUM[words.at(-1)]) { qty = HEB_NUM[words.at(-1)]; s = words.slice(0, -1).join(' '); }
  }
  const name = s.replace(UNIT_WORDS, '').replace(/\s+/g, ' ').replace(/^[\s\-–:]+|[\s\-–:]+$/g, '').trim() || raw.trim();
  return { name, quantity: Math.min(Math.max(qty || 1, 1), MAX_QTY) };
}

// ---------- התאמה לפריטי המלאי ----------
const FINAL = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };
const STOP = new Set(['של', 'עם', 'בלי', 'או', 'גם', 'ל', 'ו', 'ה']);
const tokens = (s) => String(s ?? '').toLowerCase().replace(/["'׳״`().,\-–/]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));
/** שורש גס של מילה בעברית: בלי ריבוי (ים/ות) ובלי ה/ת/י בסוף. */
function stem(w) {
  if (/^[א-ת]+$/.test(w)) {
    if (w.length >= 4 && /(ים|ות)$/.test(w)) w = w.slice(0, -2);
    else if (w.length >= 3 && /[התי]$/.test(w)) w = w.slice(0, -1);
    w = w.replace(/[ךםןףץ]/g, (c) => FINAL[c]);
  }
  return w;
}
const close = (a, b) => a === b || (Math.min(a.length, b.length) >= 2 && Math.abs(a.length - b.length) <= 1 && (a.startsWith(b) || b.startsWith(a)));
/** מילה בשורה מתאימה למילה בשם הפריט (גם עם ה/ו/ל/ב בתחילת המילה). */
function wordMatches(lineWord, itemStem) {
  if (close(stem(lineWord), itemStem)) return true;
  return lineWord.length >= 4 && /^[והלב]/.test(lineWord) && close(stem(lineWord.slice(1)), itemStem);
}

/** הפריט המתאים ביותר במלאי לשם שנכתב, או null (לא נמצא / לא חד-משמעי). */
export function matchItem(name, items) {
  const words = tokens(name);
  if (!words.length) return null;
  const scored = [];
  for (const item of items) {
    const stems = tokens(item.name).map(stem);
    if (!stems.length) continue;
    const matched = stems.filter((st) => words.some((w) => wordMatches(w, st))).length;
    if (!matched) continue;
    // המילה הראשונה בשם הפריט (שם העצם) חייבת להופיע
    if (!words.some((w) => wordMatches(w, stems[0]))) continue;
    const score = matched / stems.length;
    if (score < 0.5) continue;
    scored.push({ item, score, matched });
  }
  // התאמה חלקית ("קסדה" מול "קסדה קלה") כשיש עוד פריטים מאותו סוג – לא מנחשים
  const sameHead = items.filter((item) => { const st = tokens(item.name).map(stem); return st.length && words.some((w) => wordMatches(w, st[0])); }).length;
  scored.sort((a, b) => b.score - a.score || b.matched - a.matched || a.item.name.length - b.item.name.length);
  if (!scored.length) return null;
  const [best, second] = scored;
  if (best.score < 1 && sameHead > 1) return null;
  if (second && second.score === best.score && second.matched === best.matched && second.item.name.length === best.item.name.length) return null;
  return best.item;
}

// ---------- שם החייל שהפריט עבורו ("פנס ראש - יוסי כהן") ----------
/** מילה לצורך השוואת שמות: בלי סימני פיסוק, אותיות סופיות כרגילות. */
const nameWord = (w) => String(w ?? '').toLowerCase().replace(/["'׳״`().,:;\-–—]/g, '').replace(/[ךםןףץ]/g, (c) => FINAL[c]);
const NAME_LINK = new Set(['עבור', 'בשביל', 'של', 'ל', 'לחייל', 'חייל', 'עבורו', 'עבורה', '-', '–', '—', ':']);

/**
 * מחפש בשורה שם מלא של חייל מהמחלקה (שם פרטי + משפחה, בכל סדר, גם עם ל' בהתחלה: "ליוסי כהן").
 * מחזיר { soldier, rest } – השורה בלי השם ובלי מילות הקישור ("עבור", "בשביל", "-"), או null.
 */
export function findSoldierInLine(raw, soldiers = []) {
  const words = String(raw ?? '').replace(/[()]/g, ' ').split(/\s+/).filter(Boolean);
  const norm = words.map(nameWord);
  let best = null;
  for (const s of soldiers) {
    const first = String(s.first_name ?? '').split(/\s+/).map(nameWord).filter(Boolean);
    const last = String(s.last_name ?? '').split(/\s+/).map(nameWord).filter(Boolean);
    if (!first.length || !last.length) continue;
    for (const seq of [[...first, ...last], [...last, ...first]]) {
      for (let i = 0; i + seq.length <= norm.length; i += 1) {
        const ok = seq.every((w, k) => norm[i + k] === w || (k === 0 && /^[לו]/.test(norm[i]) && norm[i].slice(1) === w));
        if (ok && (!best || seq.length > best.len)) best = { soldier: s, at: i, len: seq.length };
      }
    }
  }
  if (!best) return null;
  let from = best.at;
  let to = best.at + best.len;
  while (from > 0 && NAME_LINK.has(nameWord(words[from - 1]) || words[from - 1])) from -= 1;
  while (to < words.length && NAME_LINK.has(nameWord(words[to]) || words[to])) to += 1;
  const rest = [...words.slice(0, from), ...words.slice(to)].join(' ').replace(/^[\s\-–—:,]+|[\s\-–—:,]+$/g, '').trim();
  return { soldier: best.soldier, rest };
}

/**
 * הטקסט החופשי → שורות מסודרות: פריט וכמות, מותאמות למלאי, בלי כפילויות (אותו פריט פעמיים = שורה אחת עם סכום),
 * ממוינות לפי קטגוריה. items: פריטי המלאי שהמחלקה יכולה לקבל ({ id, name, category }).
 * soldiers: חיילי המחלקה – שורה עם שם מלא של חייל ("פנס ראש - יוסי כהן") היא פריט שהחייל רוצה שיקנו לו.
 */
export function parseRefillText(text, items, soldiers = []) {
  const out = [];
  for (const part of splitParts(text).slice(0, 80)) {
    const found = findSoldierInLine(part, soldiers);
    let raw = part;
    if (found) {
      if (!/[\p{L}]/u.test(found.rest)) {
        // רק שם (למשל "פנס ראש, יוסי כהן" שהתפצל בפסיק): שייך לשורה הקודמת
        const prev = out.at(-1);
        if (prev && !prev.for_soldier_id) {
          prev.for_soldier_id = found.soldier.id;
          prev.for_soldier_name = `${found.soldier.first_name} ${found.soldier.last_name}`;
          prev.raw_text += `, ${part}`;
          prev.key += `|s${found.soldier.id}`;
        }
        continue;
      }
      raw = found.rest;
    }
    const { name, quantity } = parseLine(raw);
    const item = matchItem(name, items);
    const key = (item ? `i${item.id}` : `n${tokens(name).map(stem).join(' ')}`) + (found ? `|s${found.soldier.id}` : '');
    const same = out.find((l) => l.key === key);
    if (same) {
      same.quantity = Math.min(same.quantity + quantity, MAX_QTY);
      same.raw_text += ` · ${part}`;
    } else out.push({ key, raw_text: part, name: item ? item.name : name, quantity, item_id: item?.id ?? null, category: item?.category ?? null,
      for_soldier_id: found?.soldier.id ?? null, for_soldier_name: found ? `${found.soldier.first_name} ${found.soldier.last_name}` : null });
  }
  return out
    .sort((a, b) => (a.item_id ? 0 : 1) - (b.item_id ? 0 : 1) || String(a.category ?? '').localeCompare(String(b.category ?? ''), 'he')
      || a.name.localeCompare(b.name, 'he'))
    .map(({ key, category, ...l }) => l);
}
