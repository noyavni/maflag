import crypto from 'node:crypto';
import { tx } from './db.js';
import { verifyPassword } from './auth.js';
import { ValidationError, validateSoldier, positiveInt, normalizePhone } from './validate.js';
import { gregorianWithDay, hebrewDate, israelLocalToDate } from '../public/calendar.js';
import { GREETING, senderSignature } from '../public/sender.js';
import { parseRefillText } from './refill.js';
import { whatsappLink } from './notify.js';

const SOLDIER_COLS = 's.id, s.platoon_id, s.first_name, s.last_name, s.personal_number, s.id_number, s.phone, s.role';

/**
 * מצב אישור הציוד של חייל:
 *   none      – אין ציוד בחתימתו
 *   pending   – יש חתימה שהחייל עוד לא אישר
 *   confirmed – החייל אישר את כל החתימות שלו (מוצג ככוכב צהוב)
 */
const CONFIRM_COLS = `
  CASE
    WHEN NOT EXISTS (SELECT 1 FROM assignments a WHERE a.soldier_id = s.id) THEN 'none'
    WHEN EXISTS (SELECT 1 FROM transactions t WHERE t.soldier_id = s.id AND t.type = 'sign' AND t.confirmed_at IS NULL) THEN 'pending'
    ELSE 'confirmed'
  END AS confirm_status,
  (SELECT MAX(t.confirmed_at) FROM transactions t WHERE t.soldier_id = s.id AND t.type = 'sign') AS confirmed_at`;

/**
 * קטגוריות ביומן הפעולות, לסינון ולסיכום לפי משתמש.
 * כל פעולה במערכת שייכת לקטגוריה אחת בדיוק.
 */
export const AUDIT_CATEGORIES = [
  { key: 'sign', label: 'החתמות', actions: ['sign', 'transfer'] },
  { key: 'return', label: 'זיכויים', actions: ['return'] },
  { key: 'add', label: 'הוספות', actions: ['soldier_create', 'soldier_import', 'item_create', 'user_create', 'user_register', 'user_approve'] },
  { key: 'update', label: 'עדכונים', actions: ['soldier_update', 'item_update', 'user_update', 'password_change', 'schedule_update', 'kit_update', 'platoon_update', 'platoon_kit', 'category_rename'] },
  { key: 'refill', label: 'מלא מחדש', actions: ['refill_sent', 'refill_answered', 'refill_decision', 'refill_closed', 'refill_shipped', 'refill_received', 'refill_deleted'] },
  { key: 'payment', label: 'דרישות תשלום', actions: ['payment_request', 'payment_paid', 'payment_unpaid', 'payment_cancel', 'payment_message', 'bit_payee', 'payment_purchased', 'payment_delivered', 'payment_stage_undo', 'payment_undo'] },
  { key: 'wear', label: 'בלאי', actions: ['wear', 'wear_sent', 'wear_replaced', 'wear_written_off'] },
  { key: 'loss', label: 'אובדן ציוד', actions: ['loss', 'loss_cancel', 'loss_judged', 'loss_received', 'loss_unreceived'] },
  { key: 'stock', label: 'עדכוני מלאי', actions: ['stock'] },
  { key: 'delete', label: 'מחיקות', actions: ['soldier_delete', 'item_delete', 'user_reject'] },
  { key: 'confirm', label: 'אישורי חיילים', actions: ['confirm'] },
  { key: 'message', label: 'הודעות', actions: ['message', 'broadcast', 'summon'] },
  { key: 'session', label: 'כניסות ויציאות', actions: ['login', 'logout'] },
];
/** ברירת המחדל של "ציוד לוחם מלא" (לפי שמות פריטים במלאי). */
const DEFAULT_KIT = [
  ['רובה M4', 1], ['כוונת M5', 1], ['מכשיר קשר אישי', 1], ['קסדה', 1], ['וסט קרמי', 1], ['אפוד לחימה', 1],
  ['מחסנית', 7], ['מימייה', 2], ['שק שינה', 1], ['ערכת עזרה ראשונה אישית', 1], ['פנס ראש', 1], ['ברך (כיסוי ראש)', 1],
];
/** מלאי זמין של 5 יחידות ומטה = מלאי נמוך (כתום). 0 = אזל (אדום). */
export const LOW_STOCK = 5;
/** "מלא מחדש" לוגיסטי – עד השעה הזו (שעון ישראל). מבצעי – בכל שעה. */
export const REFILL_LOGISTIC_HOUR = '16:00';
/** השעון של חלון הלוגיסטי (בבדיקות אפשר לקבוע זמן דרך globalThis.__maflagNow). */
const refillNow = () => globalThis.__maflagNow ?? Date.now();
/** "מלא מחדש" מבצעי נשלח רק למנהל המרכזי, בוואטסאפ. */
export const REFILL_URGENT_CONTACT = { name: 'המנהל המרכזי', phone: '0546544133' };
export const stockLevel = (available) => (available <= 0 ? 'out' : available <= LOW_STOCK ? 'low' : 'ok');
const LEVEL_RANK = { ok: 0, low: 1, out: 2 };

const UTC_STAMP = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,3})?$/;

const lineText = (r) => `${r.item_name}${r.serial ? ` (צ' ${r.serial})` : ''}${r.quantity > 1 ? ` × ${r.quantity}` : ''}`;
/** תפקיד "מלאך שומר": החייל מופיע ברשימת המחלקה אך אינו נספר במצבה ואינו מקבל הודעות כלליות. */
export const GUARDIAN_ROLE = 'מלאך שומר';
const COUNTED = `s.role <> '${GUARDIAN_ROLE}'`;
/** סכום בשקלים לתצוגה: 45 ₪ / 12.50 ₪. */
export const fmtShekel = (n) => `${Number.isInteger(Number(n)) ? Number(n) : Number(n).toFixed(2)} ₪`;
const soldierText = (s) => `${s.first_name} ${s.last_name} (${s.personal_number ? `מ.א. ${s.personal_number}` : 'ללא מ.א.'})`;

/** רושם פעולה ביומן הביקורת: מי ביצע (actor), מה, ועל איזה חייל/פריט. */
export function createAudit(db) {
  const stmt = db.prepare('INSERT INTO audit_log (user_id, action, soldier_id, item_id, details) VALUES (?, ?, ?, ?, ?)');
  return (actor, action, { soldier_id = null, item_id = null, details = null } = {}) =>
    stmt.run(actor?.id ?? null, action, soldier_id, item_id, details);
}

export function createStore(db) {
  const q = (sql) => db.prepare(sql);
  /** שם הערכה המחלקתית שהשורה מוחתמת במסגרתה (אם יש). */
  const kitName = (raw) => (String(raw?.kit_name ?? '').trim().slice(0, 80) || null);
  const kitText = (lines) => lines.map((l) => (l.quantity > 1 ? `${l.name} × ${l.quantity}` : l.name)).join(', ') || 'ללא רכיבים';
  /** ערכה לתצוגה: רכיבים עם שם, קטגוריה, זמינות; כמה ערכות שלמות זמינות כעת. */
  const kitView = (k) => {
    let raw = [];
    try { raw = JSON.parse(k.items); } catch { raw = []; }
    const items = raw.map((l) => {
      const it = q('SELECT id FROM items WHERE id = ? AND deleted_at IS NULL').get(l.item_id);
      return it ? { ...withAvailable(itemStock(it.id)), item_id: it.id, quantity: l.quantity } : null;
    }).filter(Boolean);
    const complete = items.length ? Math.min(...items.map((i) => Math.floor(i.available / i.quantity))) : 0;
    return { id: k.id, platoon_id: k.platoon_id, name: k.name, items, complete_available: complete,
      updated_at: k.updated_at, updated_by: k.updated_by_name ?? null };
  };
  /** בדיקת ערכה: שם (ייחודי במחלקה) ורכיבים – מהמלאי הכללי או מהציוד המחלקתי של אותה מחלקה. */
  const validateKit = (platoon, input, selfId = null) => {
    const name = String(input?.name ?? '').trim().slice(0, 80);
    if (!name) throw new ValidationError('יש לתת שם לערכה');
    if (q('SELECT 1 FROM platoon_kits WHERE platoon_id = ? AND name = ? AND id <> ?').get(platoon.id, name, selfId ?? 0))
      throw new ValidationError(`כבר יש ב${platoon.name} ערכה בשם ${name}`, 409);
    const raw = Array.isArray(input?.items) ? input.items : [];
    const seen = new Set();
    const lines = raw.map((l) => {
      const item = requireItem(Number(l.item_id));
      if (item.platoon_id && item.platoon_id !== platoon.id) throw new ValidationError(`${item.name} הוא ציוד ייעודי של ${item.platoon_name}`, 409);
      const quantity = Number(l.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) throw new ValidationError(`כמות לא תקינה עבור ${item.name}`);
      if (seen.has(item.id)) throw new ValidationError(`${item.name} מופיע בערכה פעמיים`);
      seen.add(item.id);
      return { item_id: item.id, quantity, name: item.name };
    });
    return { name, lines };
  };
  /** פעולה נעולה: מאמתים את הסיסמה של המשתמש המחובר. */
  const requirePassword = (actor, password) => {
    const row = actor?.id ? q('SELECT password_hash FROM users WHERE id = ?').get(actor.id) : null;
    if (!password) throw new ValidationError('המצב נעול – יש להזין את הסיסמה שלך כדי לשנות אותו', 403);
    if (!row || !verifyPassword(password, row.password_hash)) throw new ValidationError('הסיסמה שגויה', 403);
  };
  /** פעולות רגישות (כמו מחיקת בקשת "מלא מחדש"): נדרש קוד הכניסה של המנהל המרכזי, גם כשמשתמש אחר מבצע. */
  const requireAdminPassword = (password) => {
    if (!password) throw new ValidationError('יש להזין את קוד הכניסה של המנהל המרכזי', 403);
    const admins = q("SELECT password_hash FROM users WHERE role = 'admin' AND active = 1").all();
    if (!admins.some((a) => verifyPassword(String(password), a.password_hash)))
      throw new ValidationError('קוד הכניסה של המנהל המרכזי שגוי', 403);
  };
  const audit = createAudit(db);
  const utcStamp = (d) => d.toISOString().replace('T', ' ').replace('Z', '');

  /**
   * "מלא מחדש" לוגיסטי ננעל כל יום ב-16:00 (שעון ישראל) ונפתח שוב ב-00:00. מבצעי – בכל שעה.
   * בקשת "מלא מחדש" אפשר לשלוח בכל שעה; אחרי 16:00 אפשר לדרוש בה רק פריטים מבצעיים.
   */
  function logisticWindow() {
    const now = refillNow();
    const day = new Date(now).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    const close = israelLocalToDate(day, REFILL_LOGISTIC_HOUR);
    const next = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + 1)).toISOString().slice(0, 10);
    return { close, open: now < close.getTime(), reopens: israelLocalToDate(next, '00:00') };
  }

  /** סימוני אובדן ציוד מתאפסים יום אחרי יום השחרור (00:00 שעון ישראל). ההיסטוריה נשמרת. */
  function releaseCutoff() {
    const r = q("SELECT value FROM settings WHERE key = 'release_date'").get()?.value;
    if (!r || !/^\d{4}-\d\d-\d\d$/.test(r)) return null;
    const next = new Date(Date.UTC(+r.slice(0, 4), +r.slice(5, 7) - 1, +r.slice(8, 10) + 1)).toISOString().slice(0, 10);
    return utcStamp(israelLocalToDate(next, '00:00'));
  }
  /** מועד האיפוס האחרון שכבר עבר (UTC), או null: אובדן שדווח לפניו לא מסומן יותר. */
  function lossResetAt() {
    const saved = q("SELECT value FROM settings WHERE key = 'loss_marks_reset_at'").get()?.value ?? null;
    const cut = releaseCutoff();
    const passed = cut && cut <= utcStamp(new Date()) ? cut : null;
    return [saved, passed].filter(Boolean).sort().at(-1) ?? null;
  }
  /** תנאי SQL: דיווח אובדן שמסומן כרגע (לא נמצא, ומהתקופה הנוכחית). */
  // סימון אדום: אובדן שלא נמצא, בתקופה הנוכחית, ושהחייל טרם נשפט עליו (משפט מוחק את הסימון)
  const ACTIVE_LOSS = "l.found_at IS NULL AND l.judged = 0 AND l.lost_at >= COALESCE(?, '')";
  const journalSql = `
    SELECT l.id, l.action, l.details, l.created_at, l.soldier_id, l.item_id,
           u.display_name AS user_name, u.username, u.role AS user_role,
           s.first_name, s.last_name, s.personal_number,
           i.name AS item_name, i.deleted_at AS item_deleted
    FROM audit_log l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN soldiers s ON s.id = l.soldier_id
    LEFT JOIN items i ON i.id = l.item_id`;

  const PENDING_WEAR = 'w.replaced_at IS NULL AND w.written_off_at IS NULL';
  const unitWorn = (unitId) => !!q(`SELECT 1 FROM wear w WHERE w.unit_id = ? AND ${PENDING_WEAR}`).get(unitId);

  function itemStock(itemId) {
    return q(`
      SELECT i.id, i.name, i.category, i.serialized, i.platoon_id, i.deleted_at,
             (SELECT name FROM platoons p WHERE p.id = i.platoon_id) AS platoon_name,
             CASE WHEN i.serialized = 1 THEN (SELECT COUNT(*) FROM item_units u WHERE u.item_id = i.id)
                  ELSE i.total_qty END AS total,
             COALESCE((SELECT SUM(a.quantity) FROM assignments a WHERE a.item_id = i.id), 0) AS assigned,
             COALESCE((SELECT SUM(w.quantity) FROM wear w WHERE w.item_id = i.id AND ${PENDING_WEAR}), 0) AS worn
      FROM items i WHERE i.id = ?`).get(itemId);
  }

  function withAvailable(row) {
    if (!row) return row;
    // זמין = סה"כ פחות מה שבחתימה ופחות מה שבבלאי (ממתין להחלפה)
    const available = row.total - row.assigned - (row.worn ?? 0);
    return { ...row, serialized: !!row.serialized, available, stock_level: stockLevel(available) };
  }

  function requireSoldier(id) {
    const s = q(`SELECT ${SOLDIER_COLS}, p.name AS platoon_name
                 FROM soldiers s JOIN platoons p ON p.id = s.platoon_id WHERE s.id = ?`).get(id);
    if (!s) throw new ValidationError('חייל לא נמצא', 404);
    return s;
  }

  function requireItem(id) {
    const item = withAvailable(itemStock(id));
    if (!item) throw new ValidationError(`פריט ${id} לא נמצא`, 404);
    if (item.deleted_at) throw new ValidationError(`הפריט ${item.name} נמחק מהמלאי`, 404);
    return item;
  }

  function requirePlatoon(id) {
    const p = q('SELECT * FROM platoons WHERE id = ?').get(id);
    if (!p) throw new ValidationError('מחלקה לא נמצאה', 404);
    return p;
  }

  function uniqueConflict(err) {
    if (String(err.message).includes('UNIQUE') && String(err.message).includes('personal_number'))
      return new ValidationError('מספר אישי כבר קיים במערכת', 409);
    if (String(err.message).includes('UNIQUE') && String(err.message).includes('id_number'))
      return new ValidationError('תעודת זהות כבר קיימת במערכת', 409);
    return err;
  }

  /**
   * בודק את מצב המלאי של כל הפריטים אחרי פעולה. כשפריט יורד ל-5 יחידות זמינות ומטה, או נגמר,
   * נוצרת הודעת מערכת. כשהמלאי משתפר המצב רק מתעדכן, כדי שירידה הבאה תתריע שוב.
   */
  function checkStock(actor, { silent = false } = {}) {
    const rows = q('SELECT id, stock_level FROM items WHERE deleted_at IS NULL').all();
    for (const r of rows) {
      const item = withAvailable(itemStock(r.id));
      if (item.stock_level === r.stock_level) continue;
      q('UPDATE items SET stock_level = ? WHERE id = ?').run(item.stock_level, r.id);
      if (!silent && LEVEL_RANK[item.stock_level] > LEVEL_RANK[r.stock_level]) {
        q('INSERT INTO notifications (kind, item_id, available, total, user_id) VALUES (?, ?, ?, ?, ?)')
          .run(item.stock_level === 'out' ? 'stock_out' : 'stock_low', r.id, item.available, item.total, actor?.id ?? null);
      }
    }
  }
  // מסד נתונים חדש או ישן: מעדכנים את המצב הנוכחי בלי ליצור התראות
  checkStock(null, { silent: true });

  const store = {
    // ---------- מחלקות ----------
    listPlatoons() {
      return q(`
        SELECT p.id, p.name,
               (SELECT COUNT(*) FROM soldiers s WHERE s.platoon_id = p.id AND ${COUNTED}) AS soldier_count,
               (SELECT COUNT(*) FROM soldiers s WHERE s.platoon_id = p.id AND NOT ${COUNTED}) AS guardian_count,
               (SELECT COALESCE(SUM(a.quantity), 0) FROM assignments a
                  JOIN soldiers s ON s.id = a.soldier_id WHERE s.platoon_id = p.id) AS items_signed,
               (SELECT COUNT(DISTINCT t.soldier_id) FROM transactions t JOIN soldiers s ON s.id = t.soldier_id
                  WHERE s.platoon_id = p.id AND t.type = 'sign' AND t.confirmed_at IS NULL
                  AND EXISTS (SELECT 1 FROM assignments a WHERE a.soldier_id = s.id)) AS pending_confirmations,
               (SELECT COUNT(*) FROM items i WHERE i.platoon_id = p.id AND i.deleted_at IS NULL) AS dedicated_items,
               (SELECT COUNT(DISTINCT l.soldier_id) FROM losses l JOIN soldiers s ON s.id = l.soldier_id
                  WHERE s.platoon_id = p.id AND ${ACTIVE_LOSS}) AS lost_soldiers
        FROM platoons p ORDER BY p.id`).all(lossResetAt());
    },

    getPlatoon(id) {
      const platoon = requirePlatoon(id);
      const soldiers = q(`
        SELECT ${SOLDIER_COLS}, ${CONFIRM_COLS},
               COALESCE((SELECT SUM(a.quantity) FROM assignments a WHERE a.soldier_id = s.id), 0) AS items_signed,
               COALESCE((SELECT SUM(l.quantity) FROM losses l WHERE l.soldier_id = s.id AND ${ACTIVE_LOSS}), 0) AS items_lost,
               (SELECT COUNT(*) FROM payment_requests pr WHERE pr.soldier_id = s.id AND pr.paid_at IS NULL AND pr.cancelled_at IS NULL) AS payments_open
        FROM soldiers s WHERE s.platoon_id = ? ORDER BY s.id`).all(lossResetAt(), id);
      const equipment = q('SELECT id FROM items WHERE platoon_id = ? AND deleted_at IS NULL ORDER BY category, name').all(id)
        .map((r) => withAvailable(itemStock(r.id)));
      // כל האובדנים של חיילי המחלקה (גם שזוכו), וגם של חיילים שכבר לא במחלקה / נמחקו אך דווחו בה
      const losses = store.listLosses({ platoonId: id });
      // מפקד המחלקה: מי שנבחר במפורש, ואם לא נבחר – חייל במחלקה שתפקידו "מפקד מחלקה" / מ"מ
      const chosen = platoon.commander_id
        ? q(`SELECT ${SOLDIER_COLS} FROM soldiers s WHERE s.id = ? AND s.platoon_id = ?`).get(platoon.commander_id, platoon.id) ?? null : null;
      const byRole = chosen ? null : soldiers.find((x) => isCommanderRole(x.role)) ?? null;
      const commander = chosen ?? (byRole && { ...Object.fromEntries(Object.entries(byRole).filter(([k]) => !['confirm_status', 'confirmed_at', 'items_signed', 'items_lost'].includes(k))), by_role: true });
      return { ...platoon, soldiers, equipment, kits: store.listPlatoonKits(platoon.id), losses: losses.filter((l) => !l.found_at), commander, loss_reset_at: lossResetAt(),
        refills: store.listRefills({ platoonId: platoon.id }) };
    },

    /** נתוני דו"ח הציוד של מחלקה: הציוד המחלקתי, וכל חייל עם הציוד שבחתימתו. */
    platoonReport(id) {
      const p = store.getPlatoon(id);
      return {
        id: p.id, name: p.name, equipment: p.equipment, losses: p.losses,
        // מונה בלאי בלבד: פריטים שחיילי המחלקה החזירו שחוקים וממתינים להחלפה
        wear_count: q(`SELECT COALESCE(SUM(w.quantity), 0) AS n FROM wear w WHERE w.platoon_id = ? AND ${PENDING_WEAR}`).get(p.id).n,
        soldiers: p.soldiers.map((s) => ({ ...s, equipment: store.soldierEquipment(s.id)
          .map((e) => (e.lost_at ? { ...e, item_name: `${e.item_name} – אבד` } : e)) })),
      };
    },

    // ---------- חיילים ----------
    getSoldier(id) {
      const soldier = requireSoldier(id);
      return {
        ...soldier,
        ...store.confirmationStatus(id),
        equipment: store.soldierEquipment(id),
        kits: soldier.platoon_id ? store.listPlatoonKits(soldier.platoon_id) : [],
        losses: store.listLosses({ soldierId: id }),
        loss_reset_at: lossResetAt(),
        payments: store.listPayments({ soldierId: id }),
        journal: q(`${journalSql} WHERE l.soldier_id = ? ORDER BY l.id DESC`).all(id),
        messages: q(`SELECT m.*, u.display_name AS user_name FROM messages m LEFT JOIN users u ON u.id = m.user_id
                     WHERE m.soldier_id = ? ORDER BY m.id DESC`).all(id),
      };
    },

    soldierEquipment(soldierId) {
      return q(`
        SELECT a.id AS assignment_id, a.item_id, i.name AS item_name, i.category, i.serialized, i.platoon_id AS item_platoon_id,
               a.quantity, u.serial, a.signed_at, a.lost_at, a.lost_note, a.kit_name
        FROM assignments a JOIN items i ON i.id = a.item_id
        LEFT JOIN item_units u ON u.id = a.unit_id
        WHERE a.soldier_id = ? ORDER BY i.category, i.name, u.serial`).all(soldierId)
        .map((r) => ({ ...r, serialized: !!r.serialized }));
    },

    confirmationStatus(soldierId) {
      const row = q(`SELECT ${CONFIRM_COLS} FROM soldiers s WHERE s.id = ?`).get(soldierId);
      const pending = q(`SELECT confirm_token, created_at FROM transactions
                         WHERE soldier_id = ? AND type = 'sign' AND confirmed_at IS NULL ORDER BY id DESC LIMIT 1`).get(soldierId);
      return {
        confirm_status: row.confirm_status,
        confirmed_at: row.confirmed_at,
        pending_since: row.confirm_status === 'pending' ? pending?.created_at ?? null : null,
        pending_token: row.confirm_status === 'pending' ? pending?.confirm_token ?? null : null,
      };
    },

    /** פרטי עמוד האישור שהחייל פותח מהקישור. */
    confirmationPage(token) {
      const t = token && q("SELECT * FROM transactions WHERE confirm_token = ? AND type = 'sign'").get(String(token));
      if (!t || !t.soldier_id) return null;
      const soldier = q('SELECT id, first_name, last_name, personal_number FROM soldiers WHERE id = ?').get(t.soldier_id);
      const newer = q("SELECT 1 FROM transactions WHERE soldier_id = ? AND type = 'sign' AND id > ? AND confirmed_at IS NULL")
        .get(t.soldier_id, t.id);
      const state = t.confirmed_at ? 'confirmed' : newer ? 'superseded' : 'pending';
      return { state, confirmed_at: t.confirmed_at, soldier, equipment: store.soldierEquipment(t.soldier_id) };
    },

    /** החייל מאשר את רשימת הציוד המלאה שבחתימתו. מאשר גם חתימות קודמות שטרם אושרו. */
    confirm(token) {
      const page = store.confirmationPage(token);
      if (!page) throw new ValidationError('קישור האישור אינו תקף', 404);
      if (page.state !== 'pending') return page;
      return tx(db, () => {
        const t = q('SELECT id, soldier_id FROM transactions WHERE confirm_token = ?').get(String(token));
        q(`UPDATE transactions SET confirmed_at = strftime('%Y-%m-%d %H:%M:%f', 'now')
           WHERE soldier_id = ? AND type = 'sign' AND confirmed_at IS NULL AND id <= ?`).run(t.soldier_id, t.id);
        audit(null, 'confirm', { soldier_id: t.soldier_id,
          details: `החייל אישר בקישור את קבלת הציוד: ${page.equipment.map(lineText).join(', ')}` });
        return store.confirmationPage(token);
      });
    },

    /** החייל אישר בתשובה בוואטסאפ ("מאשר"), והמשתמש מסמן זאת במערכת. */
    confirmByReply(actor, soldierId) {
      const soldier = store.getSoldier(soldierId);
      if (soldier.confirm_status !== 'pending') throw new ValidationError('אין ציוד שממתין לאישור של החייל');
      return tx(db, () => {
        q(`UPDATE transactions SET confirmed_at = strftime('%Y-%m-%d %H:%M:%f', 'now')
           WHERE soldier_id = ? AND type = 'sign' AND confirmed_at IS NULL`).run(soldierId);
        audit(actor, 'confirm', { soldier_id: soldierId,
          details: `החייל אישר בוואטסאפ את קבלת הציוד (סומן במערכת): ${soldier.equipment.map(lineText).join(', ')}` });
        return store.getSoldier(soldierId);
      });
    },

    searchSoldiers(term) {
      const like = `%${String(term).trim()}%`;
      return q(`
        SELECT ${SOLDIER_COLS}, ${CONFIRM_COLS}, p.name AS platoon_name
        FROM soldiers s JOIN platoons p ON p.id = s.platoon_id
        WHERE s.first_name || ' ' || s.last_name LIKE ? OR s.personal_number LIKE ?
           OR s.id_number LIKE ? OR s.phone LIKE ? OR s.role LIKE ?
        ORDER BY s.last_name LIMIT 30`).all(like, like, like, like, like);
    },

    createSoldier(actor, input) {
      const platoon_id = Number(input.platoon_id);
      requirePlatoon(platoon_id);
      const s = validateSoldier(input);
      try {
        const r = q(`INSERT INTO soldiers (platoon_id, first_name, last_name, personal_number, id_number, phone, role)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(platoon_id, s.first_name, s.last_name, s.personal_number, s.id_number, s.phone, s.role);
        const created = requireSoldier(Number(r.lastInsertRowid));
        audit(actor, 'soldier_create', { soldier_id: created.id,
          details: `נוסף חייל ל${created.platoon_name}: ${soldierText(created)}${created.id_number ? `, ת.ז. ${created.id_number}` : ''}${created.phone ? `, טל' ${created.phone}` : ''}${created.role ? `, תפקיד: ${created.role}` : ''}` });
        return created;
      } catch (err) {
        throw uniqueConflict(err);
      }
    },

    updateSoldier(actor, id, input) {
      const current = requireSoldier(id);
      const merged = { ...current, ...input };
      const platoon_id = Number(merged.platoon_id);
      requirePlatoon(platoon_id);
      const s = validateSoldier(merged);
      try {
        q(`UPDATE soldiers SET platoon_id = ?, first_name = ?, last_name = ?, personal_number = ?,
             id_number = ?, phone = ?, role = ? WHERE id = ?`)
          .run(platoon_id, s.first_name, s.last_name, s.personal_number, s.id_number, s.phone, s.role, id);
      } catch (err) {
        throw uniqueConflict(err);
      }
      const updated = requireSoldier(id);
      const labels = { platoon_name: 'מחלקה', first_name: 'שם פרטי', last_name: 'שם משפחה', personal_number: 'מספר אישי', id_number: 'ת.ז.', phone: 'טלפון', role: 'תפקיד' };
      const diff = Object.entries(labels).filter(([k]) => current[k] !== updated[k])
        .map(([k, label]) => `${label}: ${current[k] || '—'} ← ${updated[k] || '—'}`);
      if (diff.length) audit(actor, 'soldier_update', { soldier_id: id, details: `עדכון פרטים: ${diff.join('; ')}` });
      return updated;
    },

    deleteSoldier(actor, id) {
      const soldier = requireSoldier(id);
      const held = q('SELECT COUNT(*) AS n FROM assignments WHERE soldier_id = ?').get(id).n;
      if (held > 0) throw new ValidationError('לא ניתן למחוק חייל שיש ציוד בחתימתו. יש לזכות אותו קודם.', 409);
      tx(db, () => {
        q('DELETE FROM messages WHERE soldier_id = ?').run(id);
        q('UPDATE transactions SET soldier_id = NULL WHERE soldier_id = ?').run(id);
        q('UPDATE platoons SET commander_id = NULL WHERE commander_id = ?').run(id);
        q('UPDATE losses SET soldier_id = NULL, assignment_id = NULL WHERE soldier_id = ?').run(id); // ההיסטוריה נשמרת
        q('UPDATE wear SET soldier_id = NULL WHERE soldier_id = ?').run(id);
        q('UPDATE refill_requests SET soldier_id = NULL WHERE soldier_id = ?').run(id);
        q('UPDATE refill_lines SET for_soldier_id = NULL WHERE for_soldier_id = ?').run(id);
        q('UPDATE payment_requests SET soldier_id = NULL WHERE soldier_id = ?').run(id);
        q('DELETE FROM soldiers WHERE id = ?').run(id);
        // החייל נמחק, אך יומן הביקורת נשמר (כולל פרטיו) לצורך מעקב.
        audit(actor, 'soldier_delete', { soldier_id: id, details: `נמחק חייל מ${soldier.platoon_name}: ${soldierText(soldier)}` });
      });
    },

    /**
     * ייבוא רשימת חיילים (מאקסל). rows: [{ platoon, first_name, last_name, personal_number, phone? }]
     * replace=true: כל חייל שאינו ברשימה נמחק (ציוד שבחתימתו חוזר למחסן; ההיסטוריה נשמרת).
     * חייל שכבר קיים (לפי מספר אישי) מתעדכן: מחלקה ושם, וטלפון אם הופיע בקובץ.
     */
    importSoldiers(actor, { rows, replace = false } = {}) {
      if (!Array.isArray(rows) || !rows.length) throw new ValidationError('לא נמצאו חיילים לייבוא');
      if (rows.length > 3000) throw new ValidationError('יותר מדי שורות (עד 3000)');
      const skipped = [];
      const seen = new Set();
      const valid = [];
      rows.forEach((r, k) => {
        const name = `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim();
        const platoon = String(r.platoon ?? '').trim();
        try {
          if (!platoon) throw new ValidationError('חסרה מחלקה');
          const v = validateSoldier({ ...r, id_number: '' });
          if (v.personal_number && seen.has(v.personal_number)) throw new ValidationError('מספר אישי מופיע פעמיים בקובץ');
          if (v.personal_number) seen.add(v.personal_number);
          valid.push({ ...v, platoon, hasPhone: Boolean(String(r.phone ?? '').trim()) });
        } catch (err) {
          if (!(err instanceof ValidationError)) throw err;
          skipped.push({ line: r.line ?? k + 2, name, reason: err.message });
        }
      });
      if (!valid.length) throw new ValidationError('אף שורה בקובץ אינה תקינה');
      return tx(db, () => {
        const platoonId = new Map(q('SELECT id, name FROM platoons').all().map((p) => [p.name, p.id]));
        let platoonsCreated = 0;
        for (const v of valid) {
          if (!platoonId.has(v.platoon)) {
            platoonId.set(v.platoon, Number(q('INSERT INTO platoons (name) VALUES (?)').run(v.platoon).lastInsertRowid));
            platoonsCreated++;
          }
        }
        let removed = 0, returnedUnits = 0;
        if (replace) {
          const keep = new Set(valid.map((v) => v.personal_number).filter(Boolean));
          // "מלאך שומר" אינו במצבה ולכן לא מופיע בקובץ – נשאר ברשימת המחלקה
          for (const old of q('SELECT id, personal_number, role FROM soldiers').all()) {
            if (old.personal_number && keep.has(old.personal_number)) continue;
            if (old.role === GUARDIAN_ROLE) continue;
            returnedUnits += q('SELECT COALESCE(SUM(quantity), 0) AS n FROM assignments WHERE soldier_id = ?').get(old.id).n;
            q('DELETE FROM assignments WHERE soldier_id = ?').run(old.id);
            q('DELETE FROM messages WHERE soldier_id = ?').run(old.id);
            q('UPDATE transactions SET soldier_id = NULL WHERE soldier_id = ?').run(old.id);
            q('UPDATE platoons SET commander_id = NULL WHERE commander_id = ?').run(old.id);
            q('UPDATE losses SET soldier_id = NULL, assignment_id = NULL WHERE soldier_id = ?').run(old.id); // ההיסטוריה נשמרת
            q('UPDATE wear SET soldier_id = NULL WHERE soldier_id = ?').run(old.id);
            q('UPDATE refill_requests SET soldier_id = NULL WHERE soldier_id = ?').run(old.id);
            q('UPDATE refill_lines SET for_soldier_id = NULL WHERE for_soldier_id = ?').run(old.id);
            q('UPDATE payment_requests SET soldier_id = NULL WHERE soldier_id = ?').run(old.id);
            q('DELETE FROM soldiers WHERE id = ?').run(old.id);
            removed++;
          }
        }
        let added = 0, updated = 0;
        for (const v of valid) {
          const pid = platoonId.get(v.platoon);
          // חייל קיים: לפי מספר אישי, ובלי מספר – לפי שם מלא של חייל שגם לו אין מספר
          const existing = v.personal_number
            ? q('SELECT id FROM soldiers WHERE personal_number = ?').get(v.personal_number)
            : q('SELECT id FROM soldiers WHERE personal_number IS NULL AND first_name = ? AND last_name = ?').get(v.first_name, v.last_name);
          if (existing) {
            q(`UPDATE soldiers SET platoon_id = ?, first_name = ?, last_name = ?${v.hasPhone ? ', phone = ?' : ''} WHERE id = ?`)
              .run(...[pid, v.first_name, v.last_name, ...(v.hasPhone ? [v.phone] : []), existing.id]);
            updated++;
          } else {
            q('INSERT INTO soldiers (platoon_id, first_name, last_name, personal_number, phone) VALUES (?, ?, ?, ?, ?)')
              .run(pid, v.first_name, v.last_name, v.personal_number, v.phone);
            added++;
          }
        }
        if (returnedUnits) checkStock(actor);
        const withoutPhone = q('SELECT COUNT(*) AS n FROM soldiers WHERE phone IS NULL OR phone = \'\'').get().n;
        audit(actor, 'soldier_import', { details: `ייבוא חיילים מקובץ: ${added} נוספו, ${updated} עודכנו`
          + `${replace ? `, ${removed} חיילים קודמים נמחקו${returnedUnits ? ` (${returnedUnits} פריטים חזרו למחסן)` : ''}` : ''}`
          + `${skipped.length ? `, ${skipped.length} שורות דולגו` : ''}` });
        return { added, updated, removed, returned_units: returnedUnits, platoons_created: platoonsCreated, skipped, without_phone: withoutPhone };
      });
    },

    // ---------- מלאי ----------
    listItems() {
      const items = q('SELECT id FROM items WHERE deleted_at IS NULL ORDER BY category, name').all()
        .map((r) => withAvailable(itemStock(r.id)));
      // מספרי צ' של כל פריט סידורי – לחיפוש לפי מספר צ' בעמוד המלאי (עם מי שמחזיק ביחידה)
      const units = new Map();
      for (const u of q(`SELECT u.item_id, u.serial, a.soldier_id, s.first_name || ' ' || s.last_name AS holder,
                                EXISTS (SELECT 1 FROM wear w WHERE w.unit_id = u.id AND ${PENDING_WEAR}) AS worn
                         FROM item_units u LEFT JOIN assignments a ON a.unit_id = u.id LEFT JOIN soldiers s ON s.id = a.soldier_id
                         ORDER BY u.serial`).all()) {
        if (!units.has(u.item_id)) units.set(u.item_id, []);
        units.get(u.item_id).push({ serial: u.serial, soldier_id: u.soldier_id ?? null, holder: u.holder ?? null, worn: !!u.worn });
      }
      return items.map((i) => (i.serialized ? { ...i, units: units.get(i.id) ?? [] } : i));
    },

    getItem(id) {
      const item = requireItem(id);
      const holders = q(`
        SELECT a.id AS assignment_id, a.quantity, u.serial, a.signed_at,
               s.id AS soldier_id, s.first_name, s.last_name, s.personal_number, p.name AS platoon_name
        FROM assignments a JOIN soldiers s ON s.id = a.soldier_id JOIN platoons p ON p.id = s.platoon_id
        LEFT JOIN item_units u ON u.id = a.unit_id
        WHERE a.item_id = ? ORDER BY p.id, s.last_name`).all(id);
      const units = item.serialized
        ? q(`SELECT u.id, u.serial, a.soldier_id,
                    EXISTS (SELECT 1 FROM wear w WHERE w.unit_id = u.id AND ${PENDING_WEAR}) AS worn
             FROM item_units u LEFT JOIN assignments a ON a.unit_id = u.id WHERE u.item_id = ? ORDER BY u.serial`).all(id)
          .map((u) => ({ ...u, worn: !!u.worn }))
        : [];
      return { ...item, holders, units, wear: store.listWear({ itemId: id }), history: store.itemHistory(id) };
    },

    availableSerials(itemId) {
      return q(`SELECT u.serial FROM item_units u
                WHERE u.item_id = ? AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.unit_id = u.id)
                  AND NOT EXISTS (SELECT 1 FROM wear w WHERE w.unit_id = u.id AND ${PENDING_WEAR})
                ORDER BY u.serial`).all(itemId).map((r) => r.serial);
    },

    createItem(actor, input) {
      const name = String(input.name ?? '').trim();
      const category = String(input.category ?? '').trim() || 'כללי';
      const serialized = !!input.serialized;
      const platoonId = input.platoon_id ? Number(input.platoon_id) : null;
      const platoon = platoonId ? requirePlatoon(platoonId) : null;
      if (!name) throw new ValidationError('חסר שם פריט');
      if (q('SELECT 1 FROM items WHERE name = ?').get(name)) throw new ValidationError('פריט בשם זה כבר קיים', 409);
      return tx(db, () => {
        const id = Number(q('INSERT INTO items (name, category, serialized, total_qty, platoon_id) VALUES (?, ?, ?, 0, ?)')
          .run(name, category, serialized ? 1 : 0, platoonId).lastInsertRowid);
        audit(actor, 'item_create', { item_id: id,
          details: `נוסף פריט למלאי: ${name} (${category}${serialized ? ', לפי מספר סידורי' : ''})${platoon ? ` – ציוד ייעודי של ${platoon.name}` : ''}` });
        if (serialized ? normalizeSerials(input.serials).length : Number(input.quantity)) store._addStock(actor, id, input);
        else q("UPDATE items SET stock_level = 'out' WHERE id = ?").run(id); // פריט חדש בלי מלאי: בלי התראה מיותרת
        checkStock(actor);
        return requireItem(id);
      });
    },

    /**
     * עריכת פריט: שם, קטגוריה ושיוך (מלאי כללי או ציוד מחלקתי של מחלקה כלשהי).
     * כל שינוי נרשם ביומן הפעולות עם הערך הקודם והחדש.
     */
    updateItem(actor, id, input = {}) {
      const item = requireItem(id);
      const name = input.name !== undefined ? String(input.name).trim().replace(/\s+/g, ' ') : item.name;
      const category = input.category !== undefined ? String(input.category).trim() || 'כללי' : item.category;
      const newPid = input.platoon_id !== undefined ? (input.platoon_id ? Number(input.platoon_id) : null) : item.platoon_id ?? null;
      if (!name) throw new ValidationError('חסר שם פריט');
      if (name.length > 80 || category.length > 40) throw new ValidationError('שם הפריט (עד 80 תווים) או הקטגוריה (עד 40) ארוכים מדי');
      if (name !== item.name && q('SELECT 1 FROM items WHERE name = ? AND id <> ?').get(name, id))
        throw new ValidationError(`כבר קיים פריט בשם ${name}`, 409);
      const platoon = newPid ? requirePlatoon(newPid) : null;
      if (newPid && newPid !== item.platoon_id) {
        // ציוד מחלקתי חייב להיות חתום רק על חיילי אותה מחלקה
        const c = q(`SELECT COALESCE(SUM(a.quantity), 0) AS n, GROUP_CONCAT(DISTINCT p.name) AS units
                     FROM assignments a JOIN soldiers s ON s.id = a.soldier_id JOIN platoons p ON p.id = s.platoon_id
                     WHERE a.item_id = ? AND s.platoon_id <> ?`).get(id, newPid);
        if (c.n > 0) throw new ValidationError(
          `לא ניתן לשייך את ${item.name} לציוד המחלקתי של ${platoon.name}: ${c.n} יחידות חתומות על חיילים מ${c.units}. יש לזכות אותן קודם.`, 409);
      }
      const where = (pid, pname) => (pid ? `ציוד מחלקתי של ${pname}` : 'מלאי כללי');
      const changes = [];
      if (name !== item.name) changes.push(`שם: ${item.name} ← ${name}`);
      if (category !== item.category) changes.push(`קטגוריה: ${item.category} ← ${category}`);
      if (newPid !== (item.platoon_id ?? null)) changes.push(`שיוך: ${where(item.platoon_id, item.platoon_name)} ← ${where(newPid, platoon?.name)}`);
      if (!changes.length) return item;
      q('UPDATE items SET name = ?, category = ?, platoon_id = ? WHERE id = ?').run(name, category, newPid, id);
      audit(actor, 'item_update', { item_id: id, details: `עריכת פריט ${item.name}: ${changes.join('; ')}` });
      return requireItem(id);
    },

    /** שיוך בלבד (תאימות לאחור). */
    setItemPlatoon(actor, id, platoonId) {
      return store.updateItem(actor, id, { platoon_id: platoonId });
    },

    /** היסטוריית הפריט: הוספה, עריכה, עדכוני מלאי, חתימות וזיכויים – מהחדש לישן. */
    itemHistory(id, limit = 200) {
      const audits = q(`${journalSql} WHERE l.item_id = ? ORDER BY l.id DESC LIMIT ?`).all(id, limit);
      const moves = q(`
        SELECT t.id, t.type AS action, t.created_at, u.display_name AS user_name, u.role AS user_role,
               s.id AS soldier_id, s.first_name, s.last_name, p.name AS platoon_name,
               SUM(l.quantity) AS qty, GROUP_CONCAT(l.serial, ', ') AS serials
        FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
        LEFT JOIN users u ON u.id = t.user_id LEFT JOIN soldiers s ON s.id = t.soldier_id LEFT JOIN platoons p ON p.id = s.platoon_id
        WHERE l.item_id = ? AND t.type IN ('sign', 'return')
        GROUP BY t.id ORDER BY t.id DESC LIMIT ?`).all(id, limit)
        .map((m) => ({
          ...m,
          details: `${m.first_name ? `${m.first_name} ${m.last_name} (${m.platoon_name})` : 'חייל שנמחק'} ${m.action === 'sign' ? 'חתם על' : 'זוכה על'} `
            + `${m.qty} יח'${m.serials ? ` – צ' ${m.serials}` : ''}`,
        }));
      return [...audits, ...moves].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
    },


    /** העברת כמה פריטים לקטגוריה אחת. */
    setItemsCategory(actor, ids, category) {
      const name = String(category ?? '').trim();
      if (!name) throw new ValidationError('יש לבחור קטגוריה');
      if (name.length > 40) throw new ValidationError('שם הקטגוריה ארוך מדי (עד 40 תווים)');
      if (!Array.isArray(ids) || !ids.length) throw new ValidationError('לא נבחרו פריטים');
      return tx(db, () => {
        const moved = [];
        for (const id of ids) {
          const item = requireItem(Number(id));
          if (item.category === name) continue;
          q('UPDATE items SET category = ? WHERE id = ?').run(name, item.id);
          moved.push(item.name);
        }
        if (moved.length) audit(actor, 'item_update', { details: `העברה לקטגוריה ${name}: ${moved.join(', ')}` });
        return { changed: moved.length, category: name };
      });
    },

    /** שינוי שם קטגוריה – לכל הפריטים שבה. */
    renameCategory(actor, from, to) {
      const oldName = String(from ?? '').trim();
      const newName = String(to ?? '').trim();
      if (!oldName) throw new ValidationError('לא נבחרה קטגוריה');
      if (!newName) throw new ValidationError('יש להזין שם קטגוריה חדש');
      if (newName.length > 40) throw new ValidationError('שם הקטגוריה ארוך מדי (עד 40 תווים)');
      if (newName === oldName) return { changed: 0, category: newName };
      return tx(db, () => {
        const changed = Number(q('UPDATE items SET category = ? WHERE category = ? AND deleted_at IS NULL').run(newName, oldName).changes);
        if (!changed) throw new ValidationError(`הקטגוריה ${oldName} לא נמצאה במלאי`, 404);
        audit(actor, 'category_rename', { details: `שינוי שם קטגוריה: ${oldName} ← ${newName} (${changed} פריטים)` });
        return { changed, category: newName };
      });
    },

    /**
     * מחיקת פריט מהמלאי. רק פריט שאינו בחתימת אף חייל.
     * המחיקה "רכה": הפריט נעלם מהמלאי ומהחתימות, אך ההיסטוריה (חתימות קודמות ויומנים) נשמרת.
     */
    deleteItem(actor, id, reason) {
      const item = requireItem(id);
      if (item.assigned > 0)
        throw new ValidationError(`לא ניתן למחוק את ${item.name}: ${item.assigned} יחידות עדיין בחתימת חיילים. יש לזכות אותן קודם.`, 409);
      if (item.worn > 0)
        throw new ValidationError(`לא ניתן למחוק את ${item.name}: ${item.worn} יחידות בבלאי. יש לסמן אותן "הוחלף" או "נגרע" קודם.`, 409);
      tx(db, () => {
        // משחררים את השם כדי שאפשר יהיה ליצור בעתיד פריט חדש באותו שם
        q(`UPDATE items SET deleted_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), name = ? WHERE id = ?`)
          .run(`${item.name} (נמחק #${id})`, id);
        const why = String(reason ?? '').trim().slice(0, 200);
        audit(actor, 'item_delete', { item_id: id,
          details: `נמחק פריט מהמלאי: ${item.name} (${item.category}${item.platoon_name ? `, ייעודי ל${item.platoon_name}` : ''}) – `
            + `${item.serialized ? `${item.total} יחידות לפי מספר סידורי` : `כמות ${item.total}`}${why ? ` – סיבה: ${why}` : ''}` });
      });
    },

    /** הוספה / הורדה של מלאי. פריט כמותי: { delta } ; פריט סריאלי: { add_serials, remove_serials } */
    adjustStock(actor, id, input) {
      return tx(db, () => {
        store._addStock(actor, id, input);
        checkStock(actor);
        return requireItem(id);
      });
    },

    _addStock(actor, id, input) {
      const item = requireItem(id);
      const trx = Number(q("INSERT INTO transactions (type, user_id, note) VALUES ('stock', ?, ?)")
        .run(actor?.id ?? null, input.note ? String(input.note) : null).lastInsertRowid);
      const log = [];
      const line = q('INSERT INTO transaction_lines (transaction_id, item_id, quantity, serial) VALUES (?, ?, ?, ?)');

      if (item.serialized) {
        const add = normalizeSerials(input.add_serials ?? input.serials);
        const remove = normalizeSerials(input.remove_serials);
        if (!add.length && !remove.length) throw new ValidationError('לא צוינו מספרים סידוריים');
        for (const serial of add) {
          if (q('SELECT 1 FROM item_units WHERE item_id = ? AND serial = ?').get(id, serial))
            throw new ValidationError(`מספר סידורי ${serial} כבר קיים`, 409);
          q('INSERT INTO item_units (item_id, serial) VALUES (?, ?)').run(id, serial);
          line.run(trx, id, 1, serial);
          log.push(`+${serial}`);
        }
        for (const serial of remove) {
          const unit = q('SELECT id FROM item_units WHERE item_id = ? AND serial = ?').get(id, serial);
          if (!unit) throw new ValidationError(`מספר סידורי ${serial} לא נמצא`, 404);
          if (q('SELECT 1 FROM assignments WHERE unit_id = ?').get(unit.id))
            throw new ValidationError(`מספר סידורי ${serial} נמצא בחתימת חייל`, 409);
          if (unitWorn(unit.id)) throw new ValidationError(`מספר סידורי ${serial} בבלאי – סמנו "נגרע" ברשימת הבלאי`, 409);
          q('DELETE FROM item_units WHERE id = ?').run(unit.id);
          line.run(trx, id, 1, `${serial} (הוצא מהמלאי)`);
          log.push(`-${serial}`);
        }
      } else {
        const delta = Number(input.delta ?? input.quantity);
        if (!Number.isInteger(delta) || delta === 0) throw new ValidationError('כמות לא תקינה');
        if (delta < 0 && -delta > item.available)
          throw new ValidationError(`ניתן להוריד לכל היותר ${item.available} יחידות (השאר בחתימה)`, 409);
        q('UPDATE items SET total_qty = total_qty + ? WHERE id = ?').run(delta, id);
        line.run(trx, id, Math.abs(delta), delta < 0 ? 'הוצא מהמלאי' : null);
        log.push(delta > 0 ? `+${delta}` : String(delta));
      }
      audit(actor, 'stock', { item_id: id,
        details: `עדכון מלאי ${item.name}: ${log.join(', ')}${input.note ? ` – ${input.note}` : ''}` });
    },

    // ---------- חתימה וזיכוי ----------
    /**
     * חתימת חייל על ציוד. lines: [{ item_id, quantity }] לפריט כמותי, [{ item_id, serial }] לפריט סריאלי.
     * הכל מתבצע בטרנזקציה אחת – אם שורה אחת נכשלת, דבר לא נחתם.
     */
    sign(actor, soldierId, lines, note) {
      const soldier = requireSoldier(soldierId);
      if (soldier.role === GUARDIAN_ROLE) throw new ValidationError('לא ניתן להחתים ציוד על מלאך שומר');
      if (!Array.isArray(lines) || lines.length === 0) throw new ValidationError('לא נבחר ציוד לחתימה');

      return tx(db, () => {
        const token = crypto.randomBytes(16).toString('base64url');
        const trx = Number(q("INSERT INTO transactions (type, soldier_id, user_id, note, confirm_token) VALUES ('sign', ?, ?, ?, ?)")
          .run(soldierId, actor?.id ?? null, note || null, token).lastInsertRowid);
        const lineStmt = q('INSERT INTO transaction_lines (transaction_id, item_id, quantity, serial) VALUES (?, ?, ?, ?)');
        const signed = [];

        for (const raw of lines) {
          const item = requireItem(Number(raw.item_id));
          if (item.platoon_id && item.platoon_id !== soldier.platoon_id)
            throw new ValidationError(`${item.name} הוא ציוד ייעודי של ${item.platoon_name} ולא ניתן להחתים עליו חייל מ${soldier.platoon_name}`, 409);
          if (item.serialized) {
            const serial = String(raw.serial ?? '').trim();
            if (!serial) throw new ValidationError(`יש לבחור מספר סידורי עבור ${item.name}`);
            const unit = q('SELECT id FROM item_units WHERE item_id = ? AND serial = ?').get(item.id, serial);
            if (!unit) throw new ValidationError(`${item.name}: מספר סידורי ${serial} לא קיים במלאי`, 404);
            if (q('SELECT 1 FROM assignments WHERE unit_id = ?').get(unit.id))
              throw new ValidationError(`${item.name} מס' ${serial} כבר חתום על חייל אחר`, 409);
            if (unitWorn(unit.id)) throw new ValidationError(`${item.name} מס' ${serial} בבלאי וממתין להחלפה`, 409);
            q('INSERT INTO assignments (soldier_id, item_id, unit_id, quantity, transaction_id, kit_name) VALUES (?, ?, ?, 1, ?, ?)')
              .run(soldierId, item.id, unit.id, trx, kitName(raw));
            lineStmt.run(trx, item.id, 1, serial);
            signed.push({ item_name: item.name, quantity: 1, serial });
          } else {
            const qty = positiveInt(raw.quantity ?? 1, item.name);
            if (qty > item.available)
              throw new ValidationError(`${item.name}: במלאי זמינות רק ${item.available} יחידות`, 409);
            // אותו פריט כמותי מצטרף לשורה הקיימת – אם שתיהן מאותה ערכה (או בלי ערכה)
            const kit = kitName(raw);
            const existing = q('SELECT id FROM assignments WHERE soldier_id = ? AND item_id = ? AND unit_id IS NULL AND lost_at IS NULL AND COALESCE(kit_name, \'\') = ?')
              .get(soldierId, item.id, kit ?? '');
            if (existing) q('UPDATE assignments SET quantity = quantity + ? WHERE id = ?').run(qty, existing.id);
            else q('INSERT INTO assignments (soldier_id, item_id, quantity, transaction_id, kit_name) VALUES (?, ?, ?, ?, ?)')
              .run(soldierId, item.id, qty, trx, kit);
            lineStmt.run(trx, item.id, qty, null);
            signed.push({ item_name: item.name, quantity: qty, serial: null });
          }
        }
        audit(actor, 'sign', { soldier_id: soldierId,
          details: `${soldierText(soldier)} חתם על: ${signed.map(lineText).join(', ')}${note ? ` – ${note}` : ''}` });
        checkStock(actor);
        return { transaction_id: trx, lines: signed };
      });
    },

    /** זיכוי (החזרת ציוד למחסן). lines: [{ assignment_id, quantity? }] */
    returnItems(actor, soldierId, lines, note) {
      const soldier = requireSoldier(soldierId);
      if (!Array.isArray(lines) || lines.length === 0) throw new ValidationError('לא נבחר ציוד לזיכוי');

      return tx(db, () => {
        const trx = Number(q("INSERT INTO transactions (type, soldier_id, user_id, note) VALUES ('return', ?, ?, ?)")
          .run(soldierId, actor?.id ?? null, note || null).lastInsertRowid);
        const returned = [];
        for (const raw of lines) {
          const a = q(`SELECT a.*, i.name AS item_name, u.serial FROM assignments a
                       JOIN items i ON i.id = a.item_id LEFT JOIN item_units u ON u.id = a.unit_id
                       WHERE a.id = ? AND a.soldier_id = ?`).get(Number(raw.assignment_id), soldierId);
          if (!a) throw new ValidationError('פריט לזיכוי לא נמצא בחתימת החייל', 404);
          // פריט שאבד: מזוכה במלואו, אך לא חוזר למחסן – נגרע מהמלאי. היסטוריית האובדן נשמרת.
          const qty = a.lost_at ? a.quantity : raw.quantity == null ? a.quantity : positiveInt(raw.quantity, a.item_name);
          if (qty > a.quantity) throw new ValidationError(`${a.item_name}: בחתימה רק ${a.quantity} יחידות`, 409);
          if (qty === a.quantity) q('DELETE FROM assignments WHERE id = ?').run(a.id);
          else q('UPDATE assignments SET quantity = quantity - ? WHERE id = ?').run(qty, a.id);
          // בלאי: הפריט חוזר מהחייל אבל לא למלאי הזמין – נכנס לרשימת הבלאי עד החלפה / גריעה
          const worn = !a.lost_at && !!raw.wear;
          if (worn) {
            q(`INSERT INTO wear (item_id, item_name, unit_id, serial, quantity, note, source, soldier_id, soldier_name, platoon_id, platoon_name, reported_by)
               VALUES (?, ?, ?, ?, ?, ?, 'return', ?, ?, ?, ?, ?)`)
              .run(a.item_id, a.item_name, a.unit_id ?? null, a.serial ?? null, qty, String(raw.wear_note ?? '').trim().slice(0, 300) || null,
                soldier.id, `${soldier.first_name} ${soldier.last_name}`, soldier.platoon_id, soldier.platoon_name, actor?.id ?? null);
          }
          if (a.lost_at) {
            if (a.unit_id) q('DELETE FROM item_units WHERE id = ?').run(a.unit_id);
            else q('UPDATE items SET total_qty = MAX(total_qty - ?, 0) WHERE id = ?').run(qty, a.item_id);
            q(`UPDATE losses SET returned_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), returned_by = ?, assignment_id = NULL
               WHERE assignment_id = ?`).run(actor?.id ?? null, a.id);
          }
          q('INSERT INTO transaction_lines (transaction_id, item_id, quantity, serial) VALUES (?, ?, ?, ?)')
            .run(trx, a.item_id, qty, a.serial);
          returned.push({ item_name: a.item_name, quantity: qty, serial: a.serial, lost: !!a.lost_at, wear: worn });
        }
        audit(actor, 'return', { soldier_id: soldierId,
          details: `${soldierText(soldier)} זוכה על: ${returned.map((r) => `${lineText(r)}${r.lost ? ' (אבד – נגרע מהמלאי, לא חזר למחסן)' : r.wear ? ' (בלאי)' : ''}`).join(', ')}${note ? ` – ${note}` : ''}` });
        const wornLines = returned.filter((r) => r.wear);
        if (wornLines.length) audit(actor, 'wear', { soldier_id: soldierId,
          details: `בלאי בזיכוי מ${soldierText(soldier)}: ${wornLines.map(lineText).join(', ')} – ממתין להחלפה` });
        checkStock(actor);
        return { transaction_id: trx, lines: returned };
      });
    },

    /**
     * החלפת חתימות: מעביר פריטים מחתימת חייל אחד לחתימת חייל אחר.
     * lines: [{ assignment_id, quantity? }]. מתבצע כזיכוי מהחייל המוסר + החתמה רגילה על המקבל (באותה טרנזקציה).
     */
    transferAssignments(actor, fromId, toId, lines, note) {
      const from = requireSoldier(fromId);
      const to = requireSoldier(Number(toId));
      if (from.id === to.id) throw new ValidationError('יש לבחור חייל אחר להעברת החתימה');
      if (to.role === GUARDIAN_ROLE) throw new ValidationError('לא ניתן להחתים ציוד על מלאך שומר');
      if (!Array.isArray(lines) || lines.length === 0) throw new ValidationError('לא נבחרו פריטים להעברה');
      return tx(db, () => {
        const returnLines = [];
        const signLines = [];
        for (const raw of lines) {
          const a = q(`SELECT a.*, i.name AS item_name, u.serial FROM assignments a
                       JOIN items i ON i.id = a.item_id LEFT JOIN item_units u ON u.id = a.unit_id
                       WHERE a.id = ? AND a.soldier_id = ?`).get(Number(raw.assignment_id), from.id);
          if (!a) throw new ValidationError('פריט להעברה לא נמצא בחתימת החייל', 404);
          if (a.lost_at) throw new ValidationError(`${a.item_name} סומן כאבד ולא ניתן להעבירו`, 409);
          const qty = raw.quantity == null ? a.quantity : positiveInt(raw.quantity, a.item_name);
          if (qty > a.quantity) throw new ValidationError(`${a.item_name}: בחתימה רק ${a.quantity} יחידות`, 409);
          returnLines.push({ assignment_id: a.id, quantity: qty });
          signLines.push({ item_id: a.item_id, quantity: qty, serial: a.serial ?? undefined, kit_name: a.kit_name ?? undefined });
        }
        const text = String(note ?? '').trim().slice(0, 300);
        const returned = store.returnItems(actor, from.id, returnLines, `החלפת חתימות – הועבר ל${soldierText(to)}${text ? ` – ${text}` : ''}`);
        const signed = store.sign(actor, to.id, signLines, `החלפת חתימות – התקבל מ${soldierText(from)}${text ? ` – ${text}` : ''}`);
        audit(actor, 'transfer', { soldier_id: to.id,
          details: `החלפת חתימות: ${signed.lines.map(lineText).join(', ')} – מ${soldierText(from)} אל ${soldierText(to)}${text ? ` – ${text}` : ''}` });
        return { from_soldier_id: from.id, to_soldier_id: to.id, returned, signed };
      });
    },

    // ---------- אובדן ציוד ----------
    /** מסמן ציוד שבחתימת החייל כאבד. lines: [{ assignment_id, quantity? }]. כמות חלקית מפוצלת לשורה נפרדת. */
    reportLoss(actor, soldierId, lines, note) {
      const soldier = requireSoldier(soldierId);
      if (!Array.isArray(lines) || lines.length === 0) throw new ValidationError('לא סומנו פריטים שאבדו');
      const text = String(note ?? '').trim().slice(0, 500) || null;
      return tx(db, () => {
        const lost = [];
        for (const raw of lines) {
          const a = q(`SELECT a.*, i.name AS item_name, u.serial FROM assignments a
                       JOIN items i ON i.id = a.item_id LEFT JOIN item_units u ON u.id = a.unit_id
                       WHERE a.id = ? AND a.soldier_id = ?`).get(Number(raw.assignment_id), soldierId);
          if (!a) throw new ValidationError('פריט לא נמצא בחתימת החייל', 404);
          if (a.lost_at) throw new ValidationError(`${a.item_name} כבר סומן כאבד`, 409);
          const qty = raw.quantity == null ? a.quantity : positiveInt(raw.quantity, a.item_name);
          if (qty > a.quantity) throw new ValidationError(`${a.item_name}: בחתימה רק ${a.quantity} יחידות`, 409);
          const mark = `UPDATE assignments SET lost_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), lost_by = ?, lost_note = ? WHERE id = ?`;
          let lostId = a.id;
          if (qty === a.quantity) q(mark).run(actor?.id ?? null, text, a.id);
          else {
            q('UPDATE assignments SET quantity = quantity - ? WHERE id = ?').run(qty, a.id);
            lostId = Number(q(`INSERT INTO assignments (soldier_id, item_id, unit_id, quantity, transaction_id, signed_at)
                                  VALUES (?, ?, NULL, ?, ?, ?)`).run(soldierId, a.item_id, qty, a.transaction_id, a.signed_at).lastInsertRowid);
            q(mark).run(actor?.id ?? null, text, lostId);
          }
          q(`INSERT INTO losses (soldier_id, soldier_name, personal_number, platoon_id, platoon_name, item_id, item_name, serial,
               quantity, note, lost_by, assignment_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(soldierId, `${soldier.first_name} ${soldier.last_name}`, soldier.personal_number, soldier.platoon_id, soldier.platoon_name,
              a.item_id, a.item_name, a.serial, qty, text, actor?.id ?? null, lostId);
          lost.push({ item_name: a.item_name, quantity: qty, serial: a.serial });
        }
        audit(actor, 'loss', { soldier_id: soldierId,
          details: `אובדן ציוד – ${soldierText(soldier)} איבד: ${lost.map(lineText).join(', ')}${text ? ` – ${text}` : ''}` });
        return { lines: lost, note: text };
      });
    },

    /** ביטול סימון אובדן (הפריט נמצא): חוזר להיות ציוד רגיל בחתימת החייל. */
    cancelLoss(actor, lossId) {
      const l = q('SELECT * FROM losses WHERE id = ?').get(Number(lossId));
      if (!l || l.found_at) throw new ValidationError('לא נמצא דיווח אובדן פעיל', 404);
      if (l.returned_at || !l.assignment_id) throw new ValidationError('החייל כבר זוכה על הפריט שאבד והוא נגרע מהמלאי. אם נמצא – הוסיפו אותו מחדש למלאי.', 409);
      tx(db, () => {
        q('UPDATE assignments SET lost_at = NULL, lost_by = NULL, lost_note = NULL WHERE id = ?').run(l.assignment_id);
        q(`UPDATE losses SET found_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), found_by = ?, assignment_id = NULL WHERE id = ?`).run(actor?.id ?? null, l.id);
        audit(actor, 'loss_cancel', { soldier_id: l.soldier_id,
          details: `ביטול אובדן (נמצא): ${lineText(l)} – ${l.soldier_name}${l.personal_number ? ` (מ.א. ${l.personal_number})` : ''}` });
      });
      return { soldier_id: l.soldier_id };
    },

    /** נשפט / לא נשפט. */
    setLossJudged(actor, lossId, judged, password) {
      const l = q('SELECT * FROM losses WHERE id = ?').get(Number(lossId));
      if (!l || l.found_at) throw new ValidationError('לא נמצא דיווח אובדן פעיל', 404);
      const v = judged ? 1 : 0;
      if (v === l.judged) return store.getLoss(l.id);
      // אחרי "נשפט" המצב נעול: פתיחה רק עם הסיסמה של המשתמש המחובר
      if (!v) requirePassword(actor, password);
      tx(db, () => {
        // נשפט: החייל מזוכה אוטומטית על הפריט (נגרע מהמלאי, לא חוזר למחסן) והסימון האדום יורד
        if (v && l.assignment_id && l.soldier_id) {
          store.returnItems(actor, l.soldier_id, [{ assignment_id: l.assignment_id }], 'זיכוי אוטומטי – החייל נשפט על הפריט שאבד');
        }
        q(`UPDATE losses SET judged = ?, judged_at = CASE WHEN ? = 1 THEN strftime('%Y-%m-%d %H:%M:%f', 'now') ELSE NULL END WHERE id = ?`).run(v, v, l.id);
        audit(actor, 'loss_judged', { soldier_id: l.soldier_id, item_id: l.item_id,
          details: `${v ? 'נשפט' : 'לא נשפט'}: ${l.soldier_name} – ${lineText(l)}` });
      });
      return store.getLoss(l.id);
    },

    /**
     * התקבל: פריט חלופי הגיע – חוזר מיד ואוטומטית למלאי.
     * אם הפריט עדיין בחתימת החייל – יורד ממנו ונהיה זמין. אם כבר זוכה ונגרע – נוסף מחדש למלאי.
     */
    /**
     * ביטול "התקבל" (נעול – דורש סיסמה): הפריט יורד שוב מהמלאי, כדי שלא ייספר פעמיים.
     * אפשרי רק כשהפריט עדיין זמין במחסן (לא הוחתם בינתיים על חייל).
     */
    unmarkLossReceived(actor, lossId, password) {
      const l = q('SELECT * FROM losses WHERE id = ?').get(Number(lossId));
      if (!l || l.found_at) throw new ValidationError('לא נמצא דיווח אובדן פעיל', 404);
      if (!l.received_at) throw new ValidationError('הפריט לא סומן כהתקבל', 409);
      requirePassword(actor, password);
      const item = requireItem(l.item_id);
      return tx(db, () => {
        if (item.serialized) {
          const u = l.received_serial ? q('SELECT * FROM item_units WHERE item_id = ? AND serial = ?').get(item.id, l.received_serial) : null;
          if (!u) throw new ValidationError(`${item.name} (צ' ${l.received_serial ?? '?'}) כבר לא נמצא במלאי`, 409);
          if (q('SELECT 1 FROM assignments WHERE unit_id = ?').get(u.id)) {
            throw new ValidationError(`${item.name} (צ' ${l.received_serial}) כבר הוחתם על חייל – אי אפשר לבטל את הקבלה`, 409);
          }
          q('DELETE FROM item_units WHERE id = ?').run(u.id);
        } else {
          const avail = store.getItem(item.id).available;
          if (avail < l.quantity) throw new ValidationError(`במלאי זמינים רק ${avail} ${item.name} – אי אפשר לבטל את הקבלה`, 409);
          q('UPDATE items SET total_qty = MAX(total_qty - ?, 0) WHERE id = ?').run(l.quantity, item.id);
        }
        q(`UPDATE losses SET received_at = NULL, received_by = NULL, received_serial = NULL,
           returned_at = COALESCE(returned_at, strftime('%Y-%m-%d %H:%M:%f', 'now')), returned_by = COALESCE(returned_by, ?) WHERE id = ?`)
          .run(actor?.id ?? null, l.id);
        audit(actor, 'loss_unreceived', { soldier_id: l.soldier_id, item_id: l.item_id,
          details: `בוטלה קבלה – הפריט ירד שוב מהמלאי: ${item.name}${l.received_serial ? ` (צ' ${l.received_serial})` : ''}${l.quantity > 1 ? ` × ${l.quantity}` : ''} – אובדן של ${l.soldier_name}` });
        checkStock(actor);
        return store.getLoss(l.id);
      });
    },

    markLossReceived(actor, lossId, { serial } = {}) {
      const l = q('SELECT * FROM losses WHERE id = ?').get(Number(lossId));
      if (!l || l.found_at) throw new ValidationError('לא נמצא דיווח אובדן פעיל', 404);
      if (l.received_at) throw new ValidationError('הפריט כבר סומן כהתקבל', 409);
      const item = requireItem(l.item_id);
      return tx(db, () => {
        let back = l.serial;
        if (l.assignment_id) {
          // עדיין בחתימת החייל: זיכוי רגיל – היחידה חוזרת להיות זמינה במלאי
          const a = q('SELECT * FROM assignments WHERE id = ?').get(l.assignment_id);
          const trx = Number(q("INSERT INTO transactions (type, soldier_id, user_id, note) VALUES ('return', ?, ?, ?)")
            .run(a.soldier_id, actor?.id ?? null, 'פריט שאבד התקבל – חזר למלאי').lastInsertRowid);
          q('DELETE FROM assignments WHERE id = ?').run(a.id);
          q('INSERT INTO transaction_lines (transaction_id, item_id, quantity, serial) VALUES (?, ?, ?, ?)').run(trx, a.item_id, a.quantity, l.serial);
        } else if (item.serialized) {
          back = String(serial ?? l.serial ?? '').trim();
          if (!back) throw new ValidationError('יש לציין את המספר הסידורי של הפריט שהתקבל');
          store._addStock(actor, item.id, { add_serials: [back], note: `פריט שאבד התקבל (${l.soldier_name})` });
        } else {
          store._addStock(actor, item.id, { delta: l.quantity, note: `פריט שאבד התקבל (${l.soldier_name})` });
        }
        q(`UPDATE losses SET received_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), received_by = ?, received_serial = ?, assignment_id = NULL
           WHERE id = ?`).run(actor?.id ?? null, back ?? null, l.id);
        audit(actor, 'loss_received', { soldier_id: l.soldier_id, item_id: l.item_id,
          details: `התקבל וחזר למלאי: ${item.name}${back ? ` (צ' ${back})` : ''}${l.quantity > 1 ? ` × ${l.quantity}` : ''} – אובדן של ${l.soldier_name}` });
        checkStock(actor);
        return store.getLoss(l.id);
      });
    },

    /** נתוני דו"ח PDF על פריט שאבד: הפריט, החייל (פרטים מלאים), המחלקה ומפקדה. */
    lossReport(id) {
      const loss = store.getLoss(Number(id));
      if (!loss) throw new ValidationError('דיווח האובדן לא נמצא', 404);
      const cur = loss.soldier_id ? q(`SELECT ${SOLDIER_COLS}, p.name AS platoon_name FROM soldiers s JOIN platoons p ON p.id = s.platoon_id WHERE s.id = ?`).get(loss.soldier_id) : null;
      const platoonId = cur?.platoon_id ?? loss.platoon_id;
      const platoon = platoonId ? q('SELECT id, name FROM platoons WHERE id = ?').get(platoonId) ?? null : null;
      const item = loss.item_id ? q('SELECT id, name, category, serialized FROM items WHERE id = ?').get(loss.item_id) : null;
      return {
        loss, item: item && { ...item, serialized: !!item.serialized }, platoon,
        soldier: {
          exists: !!cur, name: cur ? `${cur.first_name} ${cur.last_name}` : loss.soldier_name,
          personal_number: cur?.personal_number ?? loss.personal_number, id_number: cur?.id_number ?? null,
          phone: cur?.phone ?? null, role: cur?.role ?? null, platoon_name: cur?.platoon_name ?? loss.platoon_name,
        },
        commander: platoon ? store.getPlatoon(platoon.id).commander : null,
      };
    },

    getLoss(id) {
      return store.listLosses({ lossId: id })[0] ?? null;
    },

    /** היסטוריית אובדן ציוד: לפי חייל או לפי מחלקה. */
    listLosses({ soldierId, platoonId, lossId } = {}) {
      const reset = lossResetAt();
      const where = lossId ? 'l.id = ?' : soldierId ? 'l.soldier_id = ?' : platoonId ? '(l.platoon_id = ? OR s.platoon_id = ?)' : '1 = 1';
      const args = lossId ? [lossId] : soldierId ? [soldierId] : platoonId ? [platoonId, platoonId] : [];
      return q(`
        SELECT l.*, COALESCE(s.first_name || ' ' || s.last_name, l.soldier_name) AS soldier_name,
               COALESCE(s.personal_number, l.personal_number) AS personal_number, s.id IS NOT NULL AS soldier_exists,
               COALESCE(ps.name, pl.name, l.platoon_name) AS platoon_name,
               ub.display_name AS reported_by, ur.display_name AS returned_by_name, uf.display_name AS found_by_name,
               uq.display_name AS received_by_name
        FROM losses l LEFT JOIN soldiers s ON s.id = l.soldier_id
        LEFT JOIN platoons ps ON ps.id = s.platoon_id LEFT JOIN platoons pl ON pl.id = l.platoon_id
        LEFT JOIN users ub ON ub.id = l.lost_by LEFT JOIN users ur ON ur.id = l.returned_by LEFT JOIN users uf ON uf.id = l.found_by LEFT JOIN users uq ON uq.id = l.received_by
        WHERE ${where} ORDER BY l.lost_at DESC, l.id DESC`).all(...args)
        .map((l) => ({ ...l, soldier_exists: !!l.soldier_exists, judged: !!l.judged, received: !!l.received_at,
          status: l.found_at ? 'found' : l.received_at ? 'received' : l.returned_at ? 'written_off' : 'held',
          reminder: lossReminder(l),
          // מסומן (אדום) רק בתקופת השירות הנוכחית; אחרי האיפוס – היסטוריה בלבד
          active: !l.found_at && (!reset || l.lost_at >= reset),
          // הסימון האדום ליד שם החייל: רק כל עוד לא נשפט
          marked: !l.found_at && !l.judged && (!reset || l.lost_at >= reset) }));
    },

    /** קביעת מפקד המחלקה (חייל מהמחלקה), שמקבל את דיווחי האובדן. */
    setCommander(actor, platoonId, soldierId) {
      const platoon = requirePlatoon(platoonId);
      const sid = soldierId ? Number(soldierId) : null;
      let name = 'ללא';
      if (sid) {
        const s = requireSoldier(sid);
        if (s.platoon_id !== platoon.id) throw new ValidationError('המפקד חייב להיות חייל במחלקה');
        name = `${s.first_name} ${s.last_name}`;
      }
      tx(db, () => {
        q('UPDATE platoons SET commander_id = ? WHERE id = ?').run(sid, platoon.id);
        audit(actor, 'platoon_update', { details: `מפקד ${platoon.name}: ${name}` });
      });
      return store.getPlatoon(platoon.id);
    },

    // ---------- יומנים ----------
    listTransactions(limit = 100) {
      const rows = q(`
        SELECT t.id, t.type, t.note, t.created_at, t.soldier_id, u.display_name AS user_name,
               s.first_name, s.last_name, s.personal_number, p.name AS platoon_name
        FROM transactions t LEFT JOIN soldiers s ON s.id = t.soldier_id
        LEFT JOIN users u ON u.id = t.user_id
        LEFT JOIN platoons p ON p.id = s.platoon_id
        ORDER BY t.id DESC LIMIT ?`).all(limit);
      const lines = q(`SELECT l.quantity, l.serial, i.name AS item_name FROM transaction_lines l
                       JOIN items i ON i.id = l.item_id WHERE l.transaction_id = ? ORDER BY l.id`);
      return rows.map((r) => ({ ...r, lines: lines.all(r.id) }));
    },

    listMessages(limit = 100) {
      return q(`SELECT m.*, s.first_name, s.last_name, u.display_name AS user_name FROM messages m
                JOIN soldiers s ON s.id = m.soldier_id LEFT JOIN users u ON u.id = m.user_id
                ORDER BY m.id DESC LIMIT ?`).all(limit);
    },

    /**
     * יומן הפעולות עם סינון: משתמש, קטגוריה, טווח זמן (UTC) וחיפוש חופשי.
     * userId = 'none' מחזיר פעולות שלא בוצעו ע"י משתמש (אישורי חיילים).
     */
    listAudit({ limit = 200, userId, category, from, to, text } = {}) {
      const where = [];
      const args = [];
      if (userId === 'none') where.push('l.user_id IS NULL');
      else if (userId) { where.push('l.user_id = ?'); args.push(Number(userId)); }
      const cat = AUDIT_CATEGORIES.find((c) => c.key === category);
      if (cat) { where.push(`l.action IN (${cat.actions.map(() => '?').join(', ')})`); args.push(...cat.actions); }
      if (from && UTC_STAMP.test(from)) { where.push('l.created_at >= ?'); args.push(from); }
      if (to && UTC_STAMP.test(to)) { where.push('l.created_at < ?'); args.push(to); }
      const t = String(text ?? '').trim();
      if (t) {
        where.push(`(l.details LIKE ? OR u.display_name LIKE ? OR s.first_name || ' ' || s.last_name LIKE ? OR s.personal_number LIKE ? OR i.name LIKE ?)`);
        args.push(...Array(5).fill(`%${t}%`));
      }
      return q(`${journalSql} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.id DESC LIMIT ?`).all(...args, limit);
    },

    // ---------- הודעות מערכת ----------
    alertStatus(userId) {
      const seen = q('SELECT alerts_seen_id FROM users WHERE id = ?').get(userId)?.alerts_seen_id ?? 0;
      const levels = q(`SELECT stock_level, COUNT(*) AS n FROM items WHERE deleted_at IS NULL GROUP BY stock_level`).all();
      const count = (l) => levels.find((r) => r.stock_level === l)?.n ?? 0;
      return {
        unread: q('SELECT COUNT(*) AS n FROM notifications WHERE id > ?').get(seen).n,
        reminders: q('SELECT COUNT(*) AS n FROM losses WHERE found_at IS NULL AND (judged = 0 OR received_at IS NULL)').get().n,
        out: count('out'), low: count('low'), threshold: LOW_STOCK,
      };
    },

    listAlerts(userId, limit = 200) {
      const seen = q('SELECT alerts_seen_id FROM users WHERE id = ?').get(userId)?.alerts_seen_id ?? 0;
      const items = store.listItems();
      const notifications = q(`
        SELECT n.*, i.name AS item_name, i.deleted_at AS item_deleted, u.display_name AS user_name,
               CASE WHEN n.id > ? THEN 1 ELSE 0 END AS unread
        FROM notifications n LEFT JOIN items i ON i.id = n.item_id LEFT JOIN users u ON u.id = n.user_id
        ORDER BY n.id DESC LIMIT ?`).all(seen, limit);
      return {
        threshold: LOW_STOCK,
        out_of_stock: items.filter((i) => i.stock_level === 'out'),
        low_stock: items.filter((i) => i.stock_level === 'low').sort((a, b) => a.available - b.available),
        // כל הפריטים שאבדו (בלי מה שנמצא), מכל המחלקות
        lost_items: store.listLosses().filter((l) => l.status !== 'found'),
        reminders: store.listLosses().filter((l) => l.reminder),
        // בלאי ממתין להחלפה, וסיכום לפי פריט (רשימה מוכנה לגדוד)
        wear: store.listWear(),
        wear_summary: store.wearSummary(),
        notifications,
      };
    },

    markAlertsSeen(userId) {
      const last = q('SELECT COALESCE(MAX(id), 0) AS id FROM notifications').get().id;
      q('UPDATE users SET alerts_seen_id = ? WHERE id = ?').run(last, userId);
    },

    /** סיכום פעולות לכל משתמש: כמה פעולות מכל קטגוריה ומתי הפעולה האחרונה. */
    auditSummary(userId) {
      const sums = AUDIT_CATEGORIES.map((c) =>
        `SUM(CASE WHEN l.action IN (${c.actions.map((a) => `'${a}'`).join(', ')}) THEN 1 ELSE 0 END) AS "${c.key}"`).join(',\n');
      const users = q(`
        SELECT u.id, u.display_name, u.username, u.role, u.active,
               COUNT(l.id) AS total, MAX(l.created_at) AS last_at, ${sums}
        FROM users u LEFT JOIN audit_log l ON l.user_id = u.id
        ${userId ? 'WHERE u.id = ?' : ''}
        GROUP BY u.id ORDER BY u.role = 'admin' DESC, u.display_name`).all(...(userId ? [userId] : []));
      const soldiers = userId ? null
        : q("SELECT COUNT(*) AS total, MAX(created_at) AS last_at FROM audit_log WHERE user_id IS NULL").get();
      return { categories: AUDIT_CATEGORIES.map(({ key, label }) => ({ key, label })), users, soldiers };
    },

    /** תיעוד זימון לחתימה ביומן (ההודעה עצמה נרשמת ב-logMessage). */
    auditSummon(actor, soldierId, status) {
      const soldier = requireSoldier(soldierId);
      audit(actor, 'summon', { soldier_id: soldier.id,
        details: `זימון לחתימה: ${soldierText(soldier)}${status === 'no_phone' ? ' – אין טלפון, לא נשלח' : ''}` });
    },

    logMessage(actor, { soldier_id, transaction_id, phone, body, channel, status, error, quiet = false }) {
      const id = Number(q(`INSERT INTO messages (soldier_id, transaction_id, phone, body, channel, status, error, user_id)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(soldier_id, transaction_id ?? null, phone, body, channel, status, error ?? null, actor?.id ?? null).lastInsertRowid);
      const statusText = { sent: 'נשלחה ב-SMS', simulated: 'נשמרה (מצב הדמיה)', failed: `נכשלה: ${error ?? ''}` }[status] ?? status;
      if (!quiet) audit(actor, 'message', { soldier_id, details: `הודעה עם רשימת הציוד לטלפון ${phone} – ${statusText}` });
      return q('SELECT * FROM messages WHERE id = ?').get(id);
    },

    // ---------- יום גיוס ויום שחרור ----------
    getSchedule() {
      const rows = q(`SELECT s.key, s.value, s.updated_at, u.display_name AS updated_by
                      FROM settings s LEFT JOIN users u ON u.id = s.updated_by
                      WHERE s.key IN ('enlist_date', 'enlist_time', 'release_date', 'release_time')`).all();
      const get = (k) => rows.find((r) => r.key === k)?.value ?? null;
      const last = rows.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))[0];
      return {
        enlist_date: get('enlist_date'), enlist_time: get('enlist_time') ?? '00:00',
        release_date: get('release_date'), release_time: get('release_time') ?? '00:00',
        updated_at: last?.updated_at ?? null, updated_by: last?.updated_by ?? null,
      };
    },

    /** עדכון יום הגיוס ויום השחרור (מנהל בלבד – נבדק בנתיב). */
    setSchedule(actor, input) {
      const isDate = (v) => /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'))
        && new Date(v + 'T00:00:00Z').toISOString().startsWith(v);
      const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
      const next = {
        enlist_date: String(input.enlist_date ?? '').trim(), enlist_time: String(input.enlist_time || '00:00').trim(),
        release_date: String(input.release_date ?? '').trim(), release_time: String(input.release_time || '00:00').trim(),
      };
      if (!isDate(next.enlist_date)) throw new ValidationError('תאריך יום הגיוס אינו תקין');
      if (!isDate(next.release_date)) throw new ValidationError('תאריך יום השחרור אינו תקין');
      if (!isTime(next.enlist_time) || !isTime(next.release_time)) throw new ValidationError('שעה אינה תקינה (HH:MM)');
      if (`${next.release_date} ${next.release_time}` <= `${next.enlist_date} ${next.enlist_time}`)
        throw new ValidationError('יום השחרור חייב להיות אחרי יום הגיוס');
      const current = store.getSchedule();
      const fmt = (d, t) => (d ? `${gregorianWithDay(d)} ${t}` : 'לא נקבע');
      const changes = [];
      if (current.enlist_date !== next.enlist_date || current.enlist_time !== next.enlist_time)
        changes.push(`יום גיוס: ${fmt(current.enlist_date, current.enlist_time)} ← ${fmt(next.enlist_date, next.enlist_time)}`);
      if (current.release_date !== next.release_date || current.release_time !== next.release_time)
        changes.push(`יום שחרור: ${fmt(current.release_date, current.release_time)} ← ${fmt(next.release_date, next.release_time)}`);
      if (!changes.length) return current;
      const resetNow = lossResetAt(); // שומרים את האיפוס שכבר עבר, כדי שתאריך שחרור חדש לא יחזיר סימונים ישנים
      tx(db, () => {
        if (resetNow) q(`INSERT INTO settings (key, value, updated_by) VALUES ('loss_marks_reset_at', ?, ?)
                         ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(resetNow, actor?.id ?? null);
        const up = q(`INSERT INTO settings (key, value, updated_by) VALUES (?, ?, ?)
                      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by,
                      updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now')`);
        for (const [k, v] of Object.entries(next)) up.run(k, v, actor?.id ?? null);
        audit(actor, 'schedule_update', { details: changes.join('; ') });
      });
      return store.getSchedule();
    },

    // ---------- ציוד לוחם מלא ----------
    /** רשימת הציוד שמוחתמת בלחיצה אחת. אם לא נשמרה רשימה – ברירת מחדל מתוך פריטי המלאי הקיימים. */
    // ---------- בלאי ----------
    /** סימון בלאי לפריט שנמצא שחוק במחסן (לא היה אצל חייל). פריט סדרתי: { serial }, כמותי: { quantity }. */
    reportWear(actor, itemId, { serial, quantity, note } = {}) {
      const item = requireItem(Number(itemId));
      const text = String(note ?? '').trim().slice(0, 300) || null;
      return tx(db, () => {
        let unitId = null, sn = null, qty = 1;
        if (item.serialized) {
          sn = String(serial ?? '').trim();
          if (!sn) throw new ValidationError('יש לבחור מספר סידורי');
          const unit = q('SELECT id FROM item_units WHERE item_id = ? AND serial = ?').get(item.id, sn);
          if (!unit) throw new ValidationError(`מספר סידורי ${sn} לא קיים במלאי`, 404);
          if (q('SELECT 1 FROM assignments WHERE unit_id = ?').get(unit.id)) throw new ValidationError(`${item.name} מס' ${sn} בחתימת חייל – סמנו בלאי בזיכוי`, 409);
          if (unitWorn(unit.id)) throw new ValidationError(`${item.name} מס' ${sn} כבר בבלאי`, 409);
          unitId = unit.id;
        } else {
          qty = positiveInt(quantity ?? 1, item.name);
          if (qty > item.available) throw new ValidationError(`${item.name}: במחסן זמינות רק ${item.available} יחידות`, 409);
        }
        const id = Number(q(`INSERT INTO wear (item_id, item_name, unit_id, serial, quantity, note, source, reported_by) VALUES (?, ?, ?, ?, ?, ?, 'stock', ?)`)
          .run(item.id, item.name, unitId, sn, qty, text, actor?.id ?? null).lastInsertRowid);
        audit(actor, 'wear', { item_id: item.id, details: `בלאי במחסן: ${lineText({ item_name: item.name, serial: sn, quantity: qty })}${text ? ` – ${text}` : ''} – ממתין להחלפה` });
        checkStock(actor);
        return store.getWear(id);
      });
    },

    getWear(id) {
      const w = store.listWear({ wearId: Number(id), all: true })[0];
      if (!w) throw new ValidationError('רשומת הבלאי לא נמצאה', 404);
      return w;
    },

    /** רשימת הבלאי. ברירת מחדל: רק מה שממתין להחלפה. */
    listWear({ itemId = null, wearId = null, soldierId = null, platoonId = null, all = false } = {}) {
      const cond = [];
      const args = [];
      if (wearId) { cond.push('w.id = ?'); args.push(wearId); }
      if (itemId) { cond.push('w.item_id = ?'); args.push(itemId); }
      if (soldierId) { cond.push('w.soldier_id = ?'); args.push(soldierId); }
      if (platoonId) { cond.push('w.platoon_id = ?'); args.push(platoonId); }
      if (!all && !wearId) cond.push(PENDING_WEAR);
      return q(`SELECT w.*, i.category, i.serialized, COALESCE(i.name, w.item_name) AS item_name,
                       ur.display_name AS reported_by_name, us.display_name AS sent_by_name,
                       up.display_name AS replaced_by_name, uw.display_name AS written_off_by_name
                FROM wear w LEFT JOIN items i ON i.id = w.item_id
                LEFT JOIN users ur ON ur.id = w.reported_by LEFT JOIN users us ON us.id = w.sent_by
                LEFT JOIN users up ON up.id = w.replaced_by LEFT JOIN users uw ON uw.id = w.written_off_by
                ${cond.length ? `WHERE ${cond.join(' AND ')}` : ''} ORDER BY w.reported_at DESC, w.id DESC`).all(...args)
        .map((w) => ({ ...w, serialized: !!w.serialized,
          status: w.replaced_at ? 'replaced' : w.written_off_at ? 'written_off' : w.sent_at ? 'sent' : 'pending',
          pending: !w.replaced_at && !w.written_off_at }));
    },

    /** סיכום הבלאי הממתין לפי פריט – רשימה מוכנה לשליחה לגדוד. */
    wearSummary() {
      return q(`SELECT w.item_id, COALESCE(i.name, w.item_name) AS item_name, i.category, SUM(w.quantity) AS quantity,
                       GROUP_CONCAT(w.serial, ', ') AS serials
                FROM wear w LEFT JOIN items i ON i.id = w.item_id WHERE ${PENDING_WEAR}
                GROUP BY w.item_id ORDER BY i.category, item_name`).all();
    },

    _pendingWear(id) {
      const w = q('SELECT * FROM wear WHERE id = ?').get(Number(id));
      if (!w) throw new ValidationError('רשומת הבלאי לא נמצאה', 404);
      if (w.replaced_at || w.written_off_at) throw new ValidationError('הפריט כבר טופל (הוחלף / נגרע)', 409);
      return w;
    },

    /**
     * טיפול בחלק מהכמות (לא תמיד מחליפים את כל הבלאי): הרשומה מתפצלת – הכמות שטופלה עוברת לרשומה חדשה,
     * והשאר נשאר ברשומה המקורית במצב הקודם. מחזיר את הרשומה שבה מטפלים עכשיו.
     */
    _splitWear(w, quantity) {
      if (quantity === undefined || quantity === null || quantity === '') return w;
      const n = Number(quantity);
      if (!Number.isInteger(n) || n < 1 || n > w.quantity) throw new ValidationError(`כמות לא תקינה – אפשר 1 עד ${w.quantity}`);
      if (n === w.quantity) return w;
      q('UPDATE wear SET quantity = quantity - ? WHERE id = ?').run(n, w.id);
      const id = Number(q(`INSERT INTO wear (item_id, item_name, unit_id, serial, quantity, note, source, soldier_id, soldier_name, platoon_id, platoon_name,
                                             reported_at, reported_by, sent_at, sent_by, sent_note)
                           SELECT item_id, item_name, unit_id, serial, ?, note, source, soldier_id, soldier_name, platoon_id, platoon_name,
                                  reported_at, reported_by, sent_at, sent_by, sent_note FROM wear WHERE id = ?`).run(n, w.id).lastInsertRowid);
      return q('SELECT * FROM wear WHERE id = ?').get(id);
    },

    /** נשלח להחלפה (לגדוד / לטכני). לא חובה – רק לתיעוד. quantity: חלק מהכמות. */
    markWearSent(actor, id, { note, quantity } = {}) {
      const orig = store._pendingWear(id);
      if (orig.sent_at) throw new ValidationError('כבר סומן שנשלח להחלפה', 409);
      const text = String(note ?? '').trim().slice(0, 200) || null;
      let w = orig;
      tx(db, () => {
        w = store._splitWear(orig, quantity);
        q(`UPDATE wear SET sent_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), sent_by = ?, sent_note = ? WHERE id = ?`).run(actor?.id ?? null, text, w.id);
        audit(actor, 'wear_sent', { item_id: w.item_id, soldier_id: w.soldier_id,
          details: `נשלח להחלפה: ${lineText(w)}${w.id !== orig.id ? ` (${w.quantity} מתוך ${orig.quantity} – השאר ממתין)` : ''}${text ? ` – ${text}` : ''}` });
      });
      return store.getWear(w.id);
    },

    /** הוחלף: הפריט השחוק יוצא, פריט חדש נכנס למלאי. סדרתי – מספר סידורי חדש (כמו "התקבל" באובדן). */
    markWearReplaced(actor, id, { serial, quantity } = {}) {
      const orig = store._pendingWear(id);
      const item = requireItem(orig.item_id);
      return tx(db, () => {
        const w = store._splitWear(orig, quantity);
        const part = w.id !== orig.id ? ` (${w.quantity} מתוך ${orig.quantity} – השאר ממתין להחלפה)` : '';
        let newSerial = null;
        if (item.serialized) {
          newSerial = String(serial ?? '').trim();
          if (!newSerial) throw new ValidationError('יש להזין את המספר הסידורי של הפריט החדש');
          if (w.unit_id) q('DELETE FROM item_units WHERE id = ?').run(w.unit_id);
          store._addStock(actor, item.id, { add_serials: [newSerial], note: `הוחלף פריט בבלאי (צ' ${w.serial ?? '?'})` });
        }
        // פריט כמותי: יחידה שחוקה יוצאת ויחידה חדשה נכנסת – הסה"כ לא משתנה, והיחידות חוזרות להיות זמינות
        q(`UPDATE wear SET replaced_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), replaced_by = ?, new_serial = ?, unit_id = NULL WHERE id = ?`)
          .run(actor?.id ?? null, newSerial, w.id);
        audit(actor, 'wear_replaced', { item_id: w.item_id,
          details: `בלאי הוחלף – פריט חדש נכנס למלאי: ${lineText(w)}${newSerial ? ` → צ' ${newSerial}` : ''}${part}` });
        checkStock(actor);
        return store.getWear(w.id);
      });
    },

    /** נגרע: לא תהיה החלפה – הפריט יורד סופית מהמלאי. */
    writeOffWear(actor, id, { note, quantity } = {}) {
      const orig = store._pendingWear(id);
      const text = String(note ?? '').trim().slice(0, 200) || null;
      return tx(db, () => {
        const w = store._splitWear(orig, quantity);
        const part = w.id !== orig.id ? ` (${w.quantity} מתוך ${orig.quantity} – השאר ממתין)` : '';
        if (w.unit_id) q('DELETE FROM item_units WHERE id = ?').run(w.unit_id);
        else q('UPDATE items SET total_qty = MAX(total_qty - ?, 0) WHERE id = ?').run(w.quantity, w.item_id);
        q(`UPDATE wear SET written_off_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), written_off_by = ?, unit_id = NULL,
             note = COALESCE(?, note) WHERE id = ?`).run(actor?.id ?? null, text, w.id);
        audit(actor, 'wear_written_off', { item_id: w.item_id,
          details: `בלאי נגרע סופית מהמלאי: ${lineText(w)}${part}${text ? ` – ${text}` : ''}` });
        checkStock(actor);
        return store.getWear(w.id);
      });
    },

    // ---------- מלא מחדש ----------
    /** מי מקבל את בקשת "מלא מחדש" כברירת מחדל: סמל המחלקה (לפי התפקיד), ואם אין – מפקד המחלקה. */
    refillRecipient(platoonId) {
      const p = store.getPlatoon(platoonId);
      const plain = (r) => String(r ?? '').replace(/["'״׳\s]/g, '');
      const sergeant = p.soldiers.find((s) => /^סמל/.test(plain(s.role)) && !/^סמפ/.test(plain(s.role)));
      return sergeant ?? (p.commander ? p.soldiers.find((s) => s.id === p.commander.id) ?? null : null);
    },

    /** פותח בקשת "מלא מחדש" חדשה למחלקה, עם קישור אישי לסמל. */
    createRefill(actor, platoonId, { soldier_id } = {}) {
      const platoon = requirePlatoon(Number(platoonId));
      const soldier = requireSoldier(Number(soldier_id));
      if (soldier.platoon_id !== platoon.id) throw new ValidationError('החייל לא שייך למחלקה');
      if (soldier.role === GUARDIAN_ROLE) throw new ValidationError('לא ניתן לשלוח למלאך שומר');
      return tx(db, () => {
        const token = crypto.randomBytes(12).toString('base64url');
        const id = Number(q(`INSERT INTO refill_requests (platoon_id, platoon_name, soldier_id, soldier_name, token, created_by)
                             VALUES (?, ?, ?, ?, ?, ?)`)
          .run(platoon.id, platoon.name, soldier.id, `${soldier.first_name} ${soldier.last_name}`, token, actor?.id ?? null).lastInsertRowid);
        audit(actor, 'refill_sent', { soldier_id: soldier.id,
          details: `🔄 מלא מחדש – ${platoon.name}: נשלחה בקשה ל${soldierText(soldier)} לכתוב מה המחלקה צריכה` });
        return { request: store.getRefill(id), soldier };
      });
    },

    _refillRow(id) {
      const r = q('SELECT * FROM refill_requests WHERE id = ?').get(Number(id));
      if (!r) throw new ValidationError('הבקשה לא נמצאה', 404);
      return r;
    },

    _refillLines(requestId) {
      return q(`SELECT l.*, i.name AS item_name, i.category, i.deleted_at AS item_deleted, u.display_name AS decided_by_name
                FROM refill_lines l LEFT JOIN items i ON i.id = l.item_id LEFT JOIN users u ON u.id = l.decided_by
                WHERE l.request_id = ? ORDER BY l.position, l.id`).all(requestId)
        .map((l) => {
          const stock = l.item_id && !l.item_deleted ? withAvailable(itemStock(l.item_id)) : null;
          const payment = q(`SELECT id, amount, paid_at, paid_source, purchased_at, delivered_at, soldier_id, soldier_name FROM payment_requests
                             WHERE refill_line_id = ? AND cancelled_at IS NULL ORDER BY id DESC LIMIT 1`).get(l.id) ?? null;
          return { ...l, item_id: stock ? l.item_id : null, item_deleted: undefined, category: stock ? l.category : null,
            available: stock?.available ?? null, serialized: stock ? stock.serialized : null, payment };
        });
    },

    getRefill(id) {
      const r = store._refillRow(id);
      const lines = store._refillLines(r.id);
      const users = (uid) => (uid ? q('SELECT display_name FROM users WHERE id = ?').get(uid)?.display_name ?? null : null);
      const counts = { give: 0, later: 0, open: 0 };
      for (const l of lines) counts[l.decision ?? 'open'] += 1;
      const win = logisticWindow();
      // דרישות מבצעיות שעוד לא הוחלט עליהן – קישור וואטסאפ למנהל המרכזי
      const op = r.closed_at ? [] : lines.filter((l) => l.kind === 'operational' && !l.decision);
      const urgent = op.length ? { name: REFILL_URGENT_CONTACT.name,
        url: whatsappLink(REFILL_URGENT_CONTACT.phone, buildRefillUrgentMessage(r.platoon_name, r.soldier_name, op)) } : null;
      // "בדרך אליך": משלוחים, ומה מוכן לצאת (יקבל, עוד לא יצא, ואם נקנה עבור חייל – רק אחרי שנקנה)
      const shipments = q(`SELECT s.*, u.display_name AS created_by_name FROM refill_shipments s LEFT JOIN users u ON u.id = s.created_by
                           WHERE s.request_id = ? ORDER BY s.id`).all(r.id)
        .map((s) => ({ ...s, lines: lines.filter((l) => l.shipment_id === s.id).map((l) => ({ id: l.id, name: l.name, quantity: l.quantity, for_soldier_name: l.for_soldier_name })) }));
      const unshipped = lines.filter((l) => l.decision === 'give' && !l.shipment_id);
      const toShip = unshipped.filter((l) => !l.payment || l.payment.purchased_at);
      return { ...r, lines, counts, urgent, shipments, to_ship: toShip.map((l) => l.id), waiting_purchase: unshipped.length - toShip.length,
        logistic_deadline: utcStamp(win.close), logistic_open: win.open, logistic_reopens: utcStamp(win.reopens),
        status: r.closed_at ? (r.answered_at ? 'closed' : 'cancelled') : r.answered_at ? 'answered' : 'waiting',
        created_by_name: users(r.created_by), answered_by_name: users(r.answered_by), closed_by_name: users(r.closed_by) };
    },

    /** כל בקשות "מלא מחדש" (של מחלקה / הפתוחות), מהחדשה לישנה. */
    listRefills({ platoonId = null, open = false } = {}) {
      const cond = [];
      const args = [];
      if (platoonId) { cond.push('platoon_id = ?'); args.push(Number(platoonId)); }
      if (open) cond.push('closed_at IS NULL');
      return q(`SELECT id FROM refill_requests ${cond.length ? `WHERE ${cond.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC`)
        .all(...args).map((r) => store.getRefill(r.id));
    },

    /** פריטי המלאי שהמחלקה יכולה לקבל: מלאי כללי + הציוד המחלקתי שלה. */
    _refillItems(platoonId) {
      return q('SELECT id, name, category FROM items WHERE deleted_at IS NULL AND (platoon_id IS NULL OR platoon_id = ?)').all(platoonId);
    },

    /** חיילי המחלקה, לזיהוי "פריט שחייל רוצה שיקנו לו" לפי שם מלא. */
    _refillSoldiers(platoonId) {
      return q('SELECT id, first_name, last_name FROM soldiers WHERE platoon_id = ? AND role <> ?').all(platoonId, GUARDIAN_ROLE);
    },

    /**
     * הסמל כתב מה המחלקה צריכה (בקישור, או שהוזן ידנית ע"י משתמש). הטקסט נשמר כמו שהוא ומפורק לשורות מסודרות.
     * אפשר להוסיף עוד דרישות כל עוד הבקשה פתוחה: פריט שכבר ברשימה (וטרם הוחלט עליו) – הכמות מתווספת.
     */
    answerRefill(actor, id, text, kindInput = null) {
      const r = store._refillRow(id);
      if (r.closed_at) throw new ValidationError('הבקשה כבר נסגרה', 409);
      // מבצעי – בכל שעה, והתראה לכל המשתמשים. לוגיסטי – רק עד 16:00 (לכולם: בקישור ובהזנה ידנית)
      const kind = kindInput === 'operational' ? 'operational' : 'logistic';
      if (kind === 'logistic' && !logisticWindow().open) {
        throw new ValidationError(`אחרי ${REFILL_LOGISTIC_HOUR} אי אפשר לדרוש פריטים לוגיסטיים – אפשר שוב מחר עד ${REFILL_LOGISTIC_HOUR}. דרישה מבצעית אפשר לשלוח בכל שעה.`, 409);
      }
      const clean = String(text ?? '').trim().slice(0, 4000);
      if (!clean) throw new ValidationError('לא נכתבו דרישות');
      const parsed = parseRefillText(clean, store._refillItems(r.platoon_id), store._refillSoldiers(r.platoon_id));
      if (!parsed.length) throw new ValidationError('לא זוהו פריטים בטקסט – כתבו פריט בכל שורה');
      return tx(db, () => {
        const existing = q('SELECT * FROM refill_lines WHERE request_id = ?').all(r.id);
        let pos = existing.reduce((m, l) => Math.max(m, l.position), 0);
        for (const l of parsed) {
          const same = existing.find((e) => !e.decision && (e.kind ?? 'logistic') === kind && (e.for_soldier_id ?? null) === l.for_soldier_id
            && (l.item_id ? e.item_id === l.item_id : !e.item_id && e.name === l.name));
          if (same) q('UPDATE refill_lines SET quantity = MIN(quantity + ?, 999), raw_text = raw_text || ? WHERE id = ?').run(l.quantity, ` · ${l.raw_text}`, same.id);
          else q('INSERT INTO refill_lines (request_id, position, raw_text, name, quantity, item_id, for_soldier_id, for_soldier_name, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(r.id, ++pos, l.raw_text, l.name, l.quantity, l.item_id, l.for_soldier_id, l.for_soldier_name, kind);
        }
        // סדר הגיוני: פריטים מהמלאי לפי קטגוריה ושם, ואחריהם מה שלא נמצא במלאי
        const all = q(`SELECT l.id, l.item_id, l.name, i.category FROM refill_lines l LEFT JOIN items i ON i.id = l.item_id WHERE l.request_id = ?`).all(r.id)
          .sort((a, b) => (a.item_id ? 0 : 1) - (b.item_id ? 0 : 1) || String(a.category ?? '').localeCompare(String(b.category ?? ''), 'he') || a.name.localeCompare(b.name, 'he'));
        all.forEach((l, k) => q('UPDATE refill_lines SET position = ? WHERE id = ?').run(k + 1, l.id));
        q(`UPDATE refill_requests SET request_text = CASE WHEN request_text IS NULL THEN ? ELSE request_text || char(10) || '—' || char(10) || ? END,
             answered_at = COALESCE(answered_at, strftime('%Y-%m-%d %H:%M:%f', 'now')), answered_by = COALESCE(answered_by, ?),
             kind = CASE WHEN kind = 'operational' OR ? = 'operational' THEN 'operational' ELSE 'logistic' END WHERE id = ?`)
          .run(clean, clean, r.answered_at ? r.answered_by : actor?.id ?? null, kind, r.id);
        audit(actor, 'refill_answered', { soldier_id: r.soldier_id,
          details: `🔄 מלא מחדש ${kind === 'operational' ? '🔴 מבצעי' : '📦 לוגיסטי'} – ${r.platoon_name}: ${actor ? `הוזנו ידנית הדרישות של ${r.soldier_name ?? 'הסמל'}` : `${r.soldier_name ?? 'הסמל'} מילא בקישור`}${r.answered_at ? ' (תוספת)' : ''} – ${parsed.map((l) => `${l.name}${l.quantity > 1 ? ` × ${l.quantity}` : ''}${l.for_soldier_name ? ` (ל${l.for_soldier_name})` : ''}`).join(', ')}` });
        return store.getRefill(r.id);
      });
    },

    _refillLine(lineId) {
      const l = q('SELECT * FROM refill_lines WHERE id = ?').get(Number(lineId));
      if (!l) throw new ValidationError('השורה לא נמצאה', 404);
      const r = store._refillRow(l.request_id);
      if (r.closed_at) throw new ValidationError('הבקשה כבר נסגרה', 409);
      return { l, r };
    },

    /** החלטה על שורה (give: יקבל · later: לא לבינתיים · null: טרם הוחלט), ותיקון שם / כמות / פריט. */
    updateRefillLine(actor, lineId, body = {}) {
      const { l, r } = store._refillLine(lineId);
      if (l.shipment_id) throw new ValidationError('הפריט כבר יצא למחלקה – אי אפשר לשנות אותו', 409);
      const sets = [];
      const args = [];
      if ('decision' in body) {
        const d = body.decision || null;
        if (d && !['give', 'later'].includes(d)) throw new ValidationError('החלטה לא תקינה');
        sets.push('decision = ?', 'decided_at = ?', 'decided_by = ?');
        args.push(d, d ? new Date().toISOString().replace('T', ' ').replace('Z', '') : null, d ? actor?.id ?? null : null);
      }
      if ('quantity' in body) { sets.push('quantity = ?'); args.push(Math.min(positiveInt(body.quantity, 'כמות'), 999)); }
      if ('item_id' in body) {
        const itemId = body.item_id ? Number(body.item_id) : null;
        if (itemId && !store._refillItems(r.platoon_id).some((i) => i.id === itemId)) throw new ValidationError('הפריט לא זמין למחלקה');
        sets.push('item_id = ?'); args.push(itemId);
        if (itemId && !('name' in body)) { sets.push('name = ?'); args.push(requireItem(itemId).name); }
      }
      if ('name' in body) {
        const name = String(body.name ?? '').trim().slice(0, 120);
        if (!name) throw new ValidationError('יש לכתוב שם פריט');
        sets.push('name = ?'); args.push(name);
      }
      if ('for_soldier_id' in body) {
        const sid = body.for_soldier_id ? Number(body.for_soldier_id) : null;
        const s = sid ? store._refillSoldiers(r.platoon_id).find((x) => x.id === sid) : null;
        if (sid && !s) throw new ValidationError('החייל לא שייך למחלקה');
        sets.push('for_soldier_id = ?', 'for_soldier_name = ?'); args.push(s?.id ?? null, s ? `${s.first_name} ${s.last_name}` : null);
      }
      if (!sets.length) return store.getRefill(r.id);
      tx(db, () => {
        q(`UPDATE refill_lines SET ${sets.join(', ')} WHERE id = ?`).run(...args, l.id);
        if ('decision' in body) {
          const n = q('SELECT name, quantity FROM refill_lines WHERE id = ?').get(l.id);
          audit(actor, 'refill_decision', { soldier_id: r.soldier_id,
            details: `🔄 מלא מחדש – ${r.platoon_name}: ${n.name}${n.quantity > 1 ? ` × ${n.quantity}` : ''} – ${{ give: '✓ יקבל', later: '⏸ לא לבינתיים' }[body.decision] ?? 'טרם הוחלט'}` });
        }
      });
      return store.getRefill(r.id);
    },

    /** "יקבל" / "לא לבינתיים" לכל השורות שטרם הוחלט עליהן. */
    decideAllRefill(actor, id, decision) {
      const r = store._refillRow(id);
      if (r.closed_at) throw new ValidationError('הבקשה כבר נסגרה', 409);
      if (!['give', 'later'].includes(decision)) throw new ValidationError('החלטה לא תקינה');
      tx(db, () => {
        const n = q(`UPDATE refill_lines SET decision = ?, decided_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), decided_by = ?
                     WHERE request_id = ? AND decision IS NULL`).run(decision, actor?.id ?? null, r.id).changes;
        if (n) audit(actor, 'refill_decision', { soldier_id: r.soldier_id,
          details: `🔄 מלא מחדש – ${r.platoon_name}: ${n} שורות סומנו ${decision === 'give' ? '✓ יקבל' : '⏸ לא לבינתיים'}` });
      });
      return store.getRefill(r.id);
    },

    deleteRefillLine(actor, lineId) {
      const { l, r } = store._refillLine(lineId);
      if (l.shipment_id) throw new ValidationError('הפריט כבר יצא למחלקה – אי אפשר להסיר אותו', 409);
      if (q('SELECT 1 FROM payment_requests WHERE refill_line_id = ? AND cancelled_at IS NULL').get(l.id))
        throw new ValidationError('יש דרישת תשלום על השורה – בטלו אותה קודם בעמוד החייל', 409);
      q('DELETE FROM refill_lines WHERE id = ?').run(l.id);
      return store.getRefill(r.id);
    },

    /**
     * מחיקת בקשת "מלא מחדש" מההיסטוריה – רק עם קוד הכניסה של המנהל המרכזי.
     * נמחקים הבקשה, השורות והמשלוחים. דרישות תשלום שעוד לא שולמו מבוטלות; דרישות ששולמו נשארות בעמוד החייל.
     */
    deleteRefill(actor, id, password) {
      requireAdminPassword(password);
      const r = store._refillRow(id);
      return tx(db, () => {
        const lines = q('SELECT COUNT(*) AS n FROM refill_lines WHERE request_id = ?').get(r.id).n;
        const now = new Date().toISOString().replace('T', ' ').replace('Z', '');
        const cancelled = Number(q(`UPDATE payment_requests SET cancelled_at = ?, cancelled_by = ?
                                    WHERE refill_id = ? AND paid_at IS NULL AND cancelled_at IS NULL`).run(now, actor?.id ?? null, r.id).changes);
        q('UPDATE payment_requests SET refill_id = NULL, refill_line_id = NULL WHERE refill_id = ?').run(r.id);
        q('DELETE FROM refill_shipments WHERE request_id = ?').run(r.id);
        q('DELETE FROM refill_lines WHERE request_id = ?').run(r.id);
        q('DELETE FROM notifications WHERE refill_id = ?').run(r.id);
        q('DELETE FROM refill_requests WHERE id = ?').run(r.id);
        const platoon = q('SELECT name FROM platoons WHERE id = ?').get(r.platoon_id)?.name ?? '';
        audit(actor, 'refill_deleted', { details: `נמחקה בקשת "מלא מחדש" של ${platoon} מ-${israelStamp(new Date(`${String(r.created_at).replace(' ', 'T')}Z`))}`
          + ` (${lines} שורות${cancelled ? `, ${cancelled} דרישות תשלום שלא שולמו בוטלו` : ''}) – באישור קוד המנהל המרכזי` });
        return { deleted: r.id, lines, cancelled_payments: cancelled };
      });
    },

    /** סגירת הבקשה (טופלה), או ביטול בקשה שעדיין לא נענתה. הקישור של הסמל מפסיק לקבל דרישות. */
    closeRefill(actor, id) {
      const r = store._refillRow(id);
      if (r.closed_at) throw new ValidationError('הבקשה כבר נסגרה', 409);
      tx(db, () => {
        q(`UPDATE refill_requests SET closed_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), closed_by = ? WHERE id = ?`).run(actor?.id ?? null, r.id);
        const c = store.getRefill(r.id).counts;
        audit(actor, 'refill_closed', { soldier_id: r.soldier_id,
          details: `🔄 מלא מחדש – ${r.platoon_name}: ${r.answered_at ? `הבקשה נסגרה (✓ ${c.give} יקבלו · ⏸ ${c.later} לא לבינתיים${c.open ? ` · ${c.open} בלי החלטה` : ''})` : 'הבקשה בוטלה לפני שנענתה'}` });
      });
      return store.getRefill(r.id);
    },

    /** העמוד שהסמל פותח מהקישור. */
    refillPage(token) {
      const r = token && q('SELECT id FROM refill_requests WHERE token = ?').get(String(token));
      if (!r) return null;
      const req = store.getRefill(r.id);
      const soldier = req.soldier_id ? q('SELECT first_name, last_name FROM soldiers WHERE id = ?').get(req.soldier_id) : null;
      return { state: req.closed_at ? 'closed' : req.answered_at ? 'answered' : 'open', platoon_name: req.platoon_name,
        kind: req.kind, logistic_deadline: req.logistic_deadline, logistic_open: req.logistic_open,
        first_name: soldier?.first_name ?? (req.soldier_name ?? '').split(' ')[0], answered_at: req.answered_at,
        lines: req.lines.map((l) => ({ name: l.name, quantity: l.quantity, decision: l.decision, for_soldier_name: l.for_soldier_name, kind: l.kind,
          ship: l.shipment_id ? (req.shipments.find((s) => s.id === l.shipment_id)?.received_at ? 'received' : 'shipped') : null,
          amount: l.payment ? Number(l.payment.amount) : null })),
        // דרישות התשלום של הבקשה – הסמל מאשר כאן שהחייל שילם
        payments: q('SELECT id FROM payment_requests WHERE refill_id = ? AND cancelled_at IS NULL ORDER BY id').all(req.id)
          .map((x) => store._payment(x.id)).map((p) => ({ id: p.id, soldier_name: p.soldier_name, item_name: p.item_name, quantity: p.quantity,
            amount: Number(p.amount), status: p.status, paid_source: p.paid_source, paid_at: p.paid_at })),
        // דרישה מבצעית שעוד לא טופלה: הסמל שולח אותה בוואטסאפ למנהל המרכזי
        urgent: req.urgent,
        // "בדרך אליך" – הסמל מאשר שהציוד הגיע
        shipments: req.shipments.map((s) => ({ id: s.id, created_at: s.created_at, received_at: s.received_at, lines: s.lines })) };
    },

    /** הסמל שלח את הדרישות מהקישור (בלי התחברות). */
    submitRefill(token, text, kind = null) {
      const r = token && q('SELECT id FROM refill_requests WHERE token = ?').get(String(token));
      if (!r) throw new ValidationError('הקישור אינו תקף', 404);
      store.answerRefill(null, r.id, text, kind);
      return store.refillPage(token);
    },

    /** תיעוד הודעה (בקשה / עדכון) שנשלחה לסמל. */
    logRefillMessage(actor, requestId, kind, status) {
      const r = store._refillRow(requestId);
      if (kind === 'update') audit(actor, 'refill_sent', { soldier_id: r.soldier_id,
        details: `🔄 מלא מחדש – ${r.platoon_name}: נשלח עדכון ל${r.soldier_name ?? 'הסמל'} – מה יקבלו ומה לא לבינתיים${status === 'no_phone' ? ' (אין טלפון)' : ''}` });
    },

    // ---------- דרישות תשלום (ביט) ----------
    /** למי מעבירים את התשלום בביט: { phone, name } או null. */
    getBitPayee() {
      const row = q(`SELECT s.value, s.updated_at, u.display_name AS updated_by FROM settings s LEFT JOIN users u ON u.id = s.updated_by
                     WHERE s.key = 'bit_payee'`).get();
      if (!row) return null;
      try { return { ...JSON.parse(row.value), updated_at: row.updated_at, updated_by: row.updated_by }; } catch { return null; }
    },

    /** הגדרת מספר הביט (מנהל מרכזי בלבד – נבדק בנתיב). */
    setBitPayee(actor, input = {}) {
      const phone = normalizePhone(input.phone);
      if (!phone) throw new ValidationError('מספר טלפון לביט אינו תקין');
      const name = String(input.name ?? '').trim().slice(0, 60);
      if (!name) throw new ValidationError('יש לכתוב את שם מקבל התשלום');
      const before = store.getBitPayee();
      if (before?.phone === phone && before?.name === name) return before;
      tx(db, () => {
        q(`INSERT INTO settings (key, value, updated_by) VALUES ('bit_payee', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now')`)
          .run(JSON.stringify({ phone, name }), actor?.id ?? null);
        audit(actor, 'bit_payee', { details: `💳 מספר הביט לתשלומים: ${before ? `${before.name} ${before.phone} ← ` : ''}${name} ${phone}` });
      });
      return store.getBitPayee();
    },

    _payment(id) {
      const p = q(`SELECT p.*, uc.display_name AS created_by_name, up.display_name AS paid_by_name, ux.display_name AS cancelled_by_name,
                          ub.display_name AS purchased_by_name, ud.display_name AS delivered_by_name,
                          rr.created_at AS refill_created_at, rr.soldier_name AS sergeant_name
                   FROM payment_requests p LEFT JOIN users uc ON uc.id = p.created_by LEFT JOIN users up ON up.id = p.paid_by
                   LEFT JOIN users ux ON ux.id = p.cancelled_by LEFT JOIN users ub ON ub.id = p.purchased_by LEFT JOIN users ud ON ud.id = p.delivered_by
                   LEFT JOIN refill_requests rr ON rr.id = p.refill_id WHERE p.id = ?`).get(Number(id));
      if (!p) throw new ValidationError('דרישת התשלום לא נמצאה', 404);
      // open → paid (הסמל אישר שהתשלום התקבל) → purchased (נקנה) → delivered (הועבר למחלקה)
      return { ...p, status: p.cancelled_at ? 'cancelled' : p.delivered_at ? 'delivered' : p.purchased_at ? 'purchased' : p.paid_at ? 'paid' : 'open' };
    },

    /** דרישות התשלום (של חייל / הפתוחות), מהחדשה לישנה. */
    listPayments({ soldierId = null, open = false, stage = null } = {}) {
      const cond = [];
      const args = [];
      if (soldierId) { cond.push('soldier_id = ?'); args.push(Number(soldierId)); }
      if (open) cond.push('paid_at IS NULL AND cancelled_at IS NULL');
      // לקנייה ולהעברה: שולם (באישור) ועוד לא הועבר למחלקה
      if (stage === 'fulfil') cond.push('paid_at IS NOT NULL AND delivered_at IS NULL AND cancelled_at IS NULL');
      return q(`SELECT id FROM payment_requests ${cond.length ? `WHERE ${cond.join(' AND ')}` : ''} ORDER BY id DESC`).all(...args)
        .map((r) => store._payment(r.id));
    },

    /**
     * דרישת תשלום על שורה ב"מלא מחדש": פריט שאין במלאי ונקנה עבור חייל. הדרישה עוברת לדף החייל,
     * והשורה מסומנת "יקבל" (אם טרם הוחלט) ומשויכת לחייל.
     */
    createPayment(actor, lineId, input = {}) {
      const { l, r } = store._refillLine(lineId);
      if (q('SELECT 1 FROM payment_requests WHERE refill_line_id = ? AND cancelled_at IS NULL').get(l.id))
        throw new ValidationError('כבר יש דרישת תשלום על השורה הזו', 409);
      const sid = Number(input.soldier_id || l.for_soldier_id) || null;
      if (!sid) throw new ValidationError('בחרו את החייל שמשלם');
      const soldier = requireSoldier(sid);
      if (soldier.platoon_id !== r.platoon_id) throw new ValidationError('החייל לא שייך למחלקה');
      const amount = Math.round(Number(String(input.amount ?? '').replace(/[₪,\s]/g, '')) * 100) / 100;
      if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new ValidationError('סכום לא תקין');
      const quantity = input.quantity ? Math.min(positiveInt(input.quantity, 'כמות'), 999) : l.quantity;
      const note = String(input.note ?? '').trim().slice(0, 300) || null;
      if (!store.getBitPayee()) throw new ValidationError('עדיין לא הוגדר מספר ביט לתשלומים – המנהל המרכזי מגדיר אותו בחלון דרישת התשלום', 409);
      const name = `${soldier.first_name} ${soldier.last_name}`;
      return tx(db, () => {
        const id = Number(q(`INSERT INTO payment_requests (soldier_id, soldier_name, platoon_id, platoon_name, refill_line_id, refill_id,
                               item_name, quantity, amount, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(soldier.id, name, r.platoon_id, r.platoon_name, l.id, r.id, l.name, quantity, amount, note, actor?.id ?? null).lastInsertRowid);
        q(`UPDATE refill_lines SET for_soldier_id = ?, for_soldier_name = ?,
             decided_at = CASE WHEN decision IS NULL THEN strftime('%Y-%m-%d %H:%M:%f', 'now') ELSE decided_at END,
             decided_by = CASE WHEN decision IS NULL THEN ? ELSE decided_by END, decision = COALESCE(decision, 'give') WHERE id = ?`)
          .run(soldier.id, name, actor?.id ?? null, l.id);
        audit(actor, 'payment_request', { soldier_id: soldier.id,
          details: `💳 דרישת תשלום ל${soldierText(soldier)}: ${l.name}${quantity > 1 ? ` × ${quantity}` : ''} – ${fmtShekel(amount)} (מלא מחדש – ${r.platoon_name})` });
        return { request: store.getRefill(r.id), payment: store._payment(id), soldier };
      });
    },

    /** סימון "שולם" / ביטול הסימון. */
    setPaymentPaid(actor, id, paid) {
      const p = store._payment(id);
      if (p.cancelled_at) throw new ValidationError('דרישת התשלום בוטלה', 409);
      if (!!paid === !!p.paid_at) return p;
      if (!paid && p.purchased_at) throw new ValidationError('הפריט כבר נקנה – בטלו קודם את הסימון "נקנה"', 409);
      tx(db, () => {
        q(`UPDATE payment_requests SET paid_at = ${paid ? "strftime('%Y-%m-%d %H:%M:%f', 'now')" : 'NULL'}, paid_by = ?, paid_source = ? WHERE id = ?`)
          .run(paid ? actor?.id ?? null : null, paid ? 'user' : null, p.id);
        audit(actor, paid ? 'payment_paid' : 'payment_unpaid', { soldier_id: p.soldier_id,
          details: `💳 ${p.item_name} – ${fmtShekel(p.amount)}: ${paid ? '✓ שולם' : 'בוטל הסימון "שולם"'} (${p.soldier_name})` });
      });
      return store._payment(p.id);
    },

    /**
     * פידבק מסמל המחלקה, מהקישור שלו (בלי התחברות): החייל שילם. רק אחרי האישור הזה אפשר לקנות את הפריט.
     * עובד גם אחרי שבקשת "מלא מחדש" נסגרה.
     */
    /** "בדרך אליך": כל מה שמוכן יוצא למחלקה במשלוח אחד. פריט שנקנה עבור חייל מסומן גם "הועבר למחלקה". */
    shipRefill(actor, id) {
      const r = store._refillRow(id);
      if (!r.answered_at) throw new ValidationError('הסמל עוד לא מילא דרישות', 409);
      const before = store.getRefill(r.id);
      if (!before.to_ship.length) {
        throw new ValidationError(before.waiting_purchase ? 'הפריטים שנשארו עוד לא נקנו – סמנו "נקנה" ואז שלחו' : 'אין פריטים מוכנים ליציאה (סמנו "✓ יקבל")', 409);
      }
      const shipmentId = tx(db, () => {
        const sid = Number(q('INSERT INTO refill_shipments (request_id, created_by) VALUES (?, ?)').run(r.id, actor?.id ?? null).lastInsertRowid);
        const now = utcStamp(new Date());
        for (const lid of before.to_ship) {
          q('UPDATE refill_lines SET shipment_id = ? WHERE id = ?').run(sid, lid);
          q(`UPDATE payment_requests SET delivered_at = ?, delivered_by = ? WHERE refill_line_id = ? AND cancelled_at IS NULL
               AND purchased_at IS NOT NULL AND delivered_at IS NULL`).run(now, actor?.id ?? null, lid);
        }
        const items = before.lines.filter((l) => before.to_ship.includes(l.id));
        audit(actor, 'refill_shipped', { soldier_id: r.soldier_id,
          details: `🚚 מלא מחדש – ${r.platoon_name}: יצא למחלקה – ${items.map((l) => `${l.name}${l.quantity > 1 ? ` × ${l.quantity}` : ''}`).join(', ')}. ממתין לאישור הגעה מ${r.soldier_name ?? 'הסמל'}` });
        return sid;
      });
      const request = store.getRefill(r.id);
      return { request, shipment: request.shipments.find((s) => s.id === shipmentId) };
    },

    /** שליחה חוזרת של "בדרך אליך" – אפשרית רק עד שהסמל מאשר שהציוד הגיע. */
    resendShipment(actor, shipmentId) {
      const s = q('SELECT * FROM refill_shipments WHERE id = ?').get(Number(shipmentId));
      if (!s) throw new ValidationError('המשלוח לא נמצא', 404);
      const r = store._refillRow(s.request_id);
      if (s.received_at) throw new ValidationError('הסמל כבר אישר שהציוד הגיע – אין צורך לשלוח שוב', 409);
      tx(db, () => {
        q(`UPDATE refill_shipments SET resent_count = resent_count + 1, last_resent_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ?`).run(s.id);
        audit(actor, 'refill_sent', { soldier_id: r.soldier_id,
          details: `🚚 מלא מחדש – ${r.platoon_name}: נשלחה שוב הודעת "בדרך אליך" ל${r.soldier_name ?? 'הסמל'} (פעם ${s.resent_count + 2}) – ממתין לאישור הגעה` });
      });
      const request = store.getRefill(r.id);
      return { request, shipment: request.shipments.find((x) => x.id === s.id) };
    },

    /** הסמל אישר בקישור שהציוד הגיע (כמו חייל שמאשר חתימה). */
    sergeantConfirmArrived(token, shipmentId) {
      const r = token && q('SELECT id, soldier_id, soldier_name, platoon_name FROM refill_requests WHERE token = ?').get(String(token));
      if (!r) throw new ValidationError('הקישור אינו תקף', 404);
      const s = q('SELECT * FROM refill_shipments WHERE id = ? AND request_id = ?').get(Number(shipmentId), r.id);
      if (!s) throw new ValidationError('המשלוח לא נמצא', 404);
      if (s.received_at) return store.refillPage(token);
      tx(db, () => {
        q(`UPDATE refill_shipments SET received_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ?`).run(s.id);
        const items = q('SELECT name, quantity FROM refill_lines WHERE shipment_id = ? ORDER BY position, id').all(s.id);
        audit(null, 'refill_received', { soldier_id: r.soldier_id,
          details: `✅ מלא מחדש – ${r.platoon_name}: ${r.soldier_name ?? 'סמל המחלקה'} אישר בקישור שהציוד הגיע – ${items.map((l) => `${l.name}${l.quantity > 1 ? ` × ${l.quantity}` : ''}`).join(', ')}` });
      });
      return store.refillPage(token);
    },

    sergeantConfirmPaid(token, paymentId) {
      const r = token && q('SELECT id, soldier_name, platoon_name FROM refill_requests WHERE token = ?').get(String(token));
      if (!r) throw new ValidationError('הקישור אינו תקף', 404);
      const row = q('SELECT id FROM payment_requests WHERE id = ? AND refill_id = ?').get(Number(paymentId), r.id);
      if (!row) throw new ValidationError('דרישת התשלום לא נמצאה', 404);
      const p = store._payment(row.id);
      if (p.cancelled_at) throw new ValidationError('דרישת התשלום בוטלה', 409);
      if (p.paid_at) return store.refillPage(token);
      tx(db, () => {
        q(`UPDATE payment_requests SET paid_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), paid_by = NULL, paid_source = 'sergeant' WHERE id = ?`).run(p.id);
        audit(null, 'payment_paid', { soldier_id: p.soldier_id,
          details: `💳 ${r.soldier_name ?? 'סמל המחלקה'} (${r.platoon_name}) אישר בקישור ש${p.soldier_name} שילם: ${p.item_name} – ${fmtShekel(p.amount)}. אפשר לקנות.` });
      });
      return store.refillPage(token);
    },

    /** שלב בטיפול בפריט ששולם: purchased (נקנה – רק אחרי אישור התשלום) / delivered (הועבר למחלקה). on=false מבטל. */
    setPaymentStage(actor, id, stage, on = true) {
      const p = store._payment(id);
      if (p.cancelled_at) throw new ValidationError('דרישת התשלום בוטלה', 409);
      const col = { purchased: 'purchased', delivered: 'delivered' }[stage];
      if (!col) throw new ValidationError('שלב לא תקין');
      if (on) {
        if (stage === 'purchased' && !p.paid_at) throw new ValidationError('אפשר לקנות רק אחרי שסמל המחלקה אישר שהחייל שילם', 409);
        if (stage === 'delivered' && !p.purchased_at) throw new ValidationError('יש לסמן קודם שהפריט נקנה', 409);
        if (p[`${col}_at`]) return p;
      } else {
        if (!p[`${col}_at`]) return p;
        if (stage === 'purchased' && p.delivered_at) throw new ValidationError('הפריט כבר הועבר למחלקה – בטלו קודם את ההעברה', 409);
      }
      tx(db, () => {
        q(`UPDATE payment_requests SET ${col}_at = ${on ? "strftime('%Y-%m-%d %H:%M:%f', 'now')" : 'NULL'}, ${col}_by = ? WHERE id = ?`)
          .run(on ? actor?.id ?? null : null, p.id);
        const label = { purchased: '🛒 נקנה', delivered: `📦 הועבר ל${p.platoon_name ?? 'מחלקה'}` }[stage];
        audit(actor, on ? `payment_${stage}` : 'payment_stage_undo', { soldier_id: p.soldier_id,
          details: `${on ? label : `בוטל הסימון "${label}"`}: ${p.item_name}${p.quantity > 1 ? ` × ${p.quantity}` : ''} עבור ${p.soldier_name}` });
      });
      return store._payment(p.id);
    },

    /** ביטול דרישת תשלום (למשל: החליטו לא לקנות). ההיסטוריה נשמרת. */
    cancelPayment(actor, id) {
      const p = store._payment(id);
      if (p.cancelled_at) return p;
      if (p.paid_at) throw new ValidationError('הדרישה כבר שולמה – בטלו קודם את הסימון "שולם"', 409);
      tx(db, () => {
        q(`UPDATE payment_requests SET cancelled_at = strftime('%Y-%m-%d %H:%M:%f', 'now'), cancelled_by = ? WHERE id = ?`).run(actor?.id ?? null, p.id);
        audit(actor, 'payment_cancel', { soldier_id: p.soldier_id,
          details: `💳 בוטלה דרישת תשלום: ${p.item_name} – ${fmtShekel(p.amount)} (${p.soldier_name})` });
      });
      return store._payment(p.id);
    },

    /** תיעוד הודעת תשלום שנשלחה לחייל. */
    logPaymentMessage(actor, soldierId, payments, status) {
      audit(actor, 'payment_message', { soldier_id: soldierId,
        details: `💳 נשלחה לחייל הודעת תשלום בביט: ${payments.map((p) => `${p.item_name} ${fmtShekel(p.amount)}`).join(', ')}${status === 'no_phone' ? ' (אין טלפון)' : ''}` });
    },

    // ---------- ערכות מחלקתיות ----------
    /** הערכות של מחלקה, עם פרטי כל רכיב וכמה ערכות שלמות אפשר להחתים עכשיו. */
    listPlatoonKits(platoonId) {
      return q(`SELECT k.*, u.display_name AS updated_by_name FROM platoon_kits k LEFT JOIN users u ON u.id = k.updated_by
                WHERE k.platoon_id = ? ORDER BY k.id`).all(platoonId).map(kitView);
    },

    createPlatoonKit(actor, platoonId, input) {
      const platoon = q('SELECT id, name FROM platoons WHERE id = ?').get(Number(platoonId));
      if (!platoon) throw new ValidationError('מחלקה לא נמצאה', 404);
      const { name, lines } = validateKit(platoon, input);
      return tx(db, () => {
        const id = Number(q('INSERT INTO platoon_kits (platoon_id, name, items, updated_by) VALUES (?, ?, ?, ?)')
          .run(platoon.id, name, JSON.stringify(lines.map(({ item_id, quantity }) => ({ item_id, quantity }))), actor?.id ?? null).lastInsertRowid);
        audit(actor, 'platoon_kit', { details: `ערכה חדשה ב${platoon.name}: ${name} – ${kitText(lines)}` });
        return store.getPlatoonKit(id);
      });
    },

    getPlatoonKit(id) {
      const k = q(`SELECT k.*, u.display_name AS updated_by_name FROM platoon_kits k LEFT JOIN users u ON u.id = k.updated_by WHERE k.id = ?`).get(Number(id));
      if (!k) throw new ValidationError('הערכה לא נמצאה', 404);
      return kitView(k);
    },

    updatePlatoonKit(actor, id, input) {
      const k = q('SELECT * FROM platoon_kits WHERE id = ?').get(Number(id));
      if (!k) throw new ValidationError('הערכה לא נמצאה', 404);
      const platoon = q('SELECT id, name FROM platoons WHERE id = ?').get(k.platoon_id);
      const { name, lines } = validateKit(platoon, input, k.id);
      return tx(db, () => {
        q(`UPDATE platoon_kits SET name = ?, items = ?, updated_by = ?, updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ?`)
          .run(name, JSON.stringify(lines.map(({ item_id, quantity }) => ({ item_id, quantity }))), actor?.id ?? null, k.id);
        // שינוי שם הערכה: גם הציוד שכבר חתום מתעדכן
        if (name !== k.name) q('UPDATE assignments SET kit_name = ? WHERE kit_name = ? AND soldier_id IN (SELECT id FROM soldiers WHERE platoon_id = ?)').run(name, k.name, k.platoon_id);
        audit(actor, 'platoon_kit', { details: `עדכון ${name !== k.name ? `${k.name} → ${name}` : name} (${platoon.name}): ${kitText(lines)}` });
        return store.getPlatoonKit(k.id);
      });
    },

    deletePlatoonKit(actor, id) {
      const k = q('SELECT k.*, p.name AS platoon_name FROM platoon_kits k JOIN platoons p ON p.id = k.platoon_id WHERE k.id = ?').get(Number(id));
      if (!k) throw new ValidationError('הערכה לא נמצאה', 404);
      tx(db, () => {
        // הציוד שכבר חתום נשאר אצל החיילים כפריטים רגילים
        q('DELETE FROM platoon_kits WHERE id = ?').run(k.id);
        audit(actor, 'platoon_kit', { details: `נמחקה ${k.name} (${k.platoon_name})` });
      });
    },

    getKit() {
      const row = q("SELECT s.value, s.updated_at, u.display_name AS updated_by FROM settings s LEFT JOIN users u ON u.id = s.updated_by WHERE s.key = 'fighter_kit'").get();
      let lines = [];
      if (row) {
        try { lines = JSON.parse(row.value); } catch { lines = []; }
      } else {
        const byName = new Map(q('SELECT id, name FROM items WHERE deleted_at IS NULL AND platoon_id IS NULL').all().map((i) => [i.name, i.id]));
        lines = DEFAULT_KIT.filter(([name]) => byName.has(name)).map(([name, quantity]) => ({ item_id: byName.get(name), quantity }));
      }
      const items = lines.map((l) => {
        const it = q('SELECT id FROM items WHERE id = ? AND deleted_at IS NULL').get(l.item_id);
        return it ? { ...withAvailable(itemStock(it.id)), item_id: it.id, quantity: l.quantity } : null;
      }).filter(Boolean);
      return { items, updated_at: row?.updated_at ?? null, updated_by: row?.updated_by ?? null };
    },

    /** שמירת רשימת "ציוד לוחם מלא" (כל משתמש – הרשאות מלאי זהות למנהל). */
    setKit(actor, input) {
      const raw = Array.isArray(input?.items) ? input.items : null;
      if (!raw) throw new ValidationError('רשימה לא תקינה');
      const seen = new Set();
      const lines = raw.map((l) => {
        const itemId = Number(l.item_id);
        const item = requireItem(itemId);
        const quantity = item.serialized ? Number(l.quantity) || 1 : Number(l.quantity);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) throw new ValidationError(`כמות לא תקינה עבור ${item.name}`);
        if (seen.has(itemId)) throw new ValidationError(`${item.name} מופיע ברשימה פעמיים`);
        seen.add(itemId);
        return { item_id: itemId, quantity, name: item.name };
      });
      tx(db, () => {
        q(`INSERT INTO settings (key, value, updated_by) VALUES ('fighter_kit', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by,
           updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now')`)
          .run(JSON.stringify(lines.map(({ item_id, quantity }) => ({ item_id, quantity }))), actor?.id ?? null);
        audit(actor, 'kit_update', { details: `ציוד לוחם מלא: ${lines.map((l) => (l.quantity > 1 ? `${l.name} × ${l.quantity}` : l.name)).join(', ') || 'רשימה ריקה'}` });
      });
      return store.getKit();
    },

    // ---------- הודעה לכל החיילים ----------
    /** מכין הודעה אישית לכל חייל (או לחיילי המחלקות שנבחרו). */
    broadcastRecipients(input, actor = null) {
      const text = String(input.text ?? '').trim();
      if (!text) throw new ValidationError('יש לכתוב את תוכן ההודעה');
      if (text.length > 1000) throw new ValidationError('ההודעה ארוכה מדי (עד 1000 תווים)');
      const ids = Array.isArray(input.platoon_ids) && input.platoon_ids.length ? input.platoon_ids.map(Number) : null;
      const soldiers = q(`SELECT ${SOLDIER_COLS}, p.name AS platoon_name FROM soldiers s JOIN platoons p ON p.id = s.platoon_id
                          WHERE ${COUNTED} ORDER BY s.platoon_id, s.id`).all().filter((s) => !ids || ids.includes(s.platoon_id));
      if (!soldiers.length) throw new ValidationError('לא נבחרו חיילים');
      // חיילים בלי טלפון במערכת – אי אפשר לשלוח להם
      const missing = soldiers.filter((s) => !s.phone);
      if (missing.length === soldiers.length) throw new ValidationError('לאף אחד מהחיילים שנבחרו אין מספר טלפון במערכת');
      const sch = store.getSchedule();
      const when = (d, t) => (d ? `${gregorianWithDay(d)}${t && t !== '00:00' ? ` בשעה ${t}` : ''} (${hebrewDate(d)})` : 'טרם נקבע');
      const fill = (s) => text
        .replaceAll('{שם מלא}', `${s.first_name} ${s.last_name}`).replaceAll('{שם}', s.first_name)
        .replaceAll('{מחלקה}', s.platoon_name).replaceAll('{תפקיד}', s.role || '')
        .replaceAll('{יום גיוס}', when(sch.enlist_date, sch.enlist_time)).replaceAll('{יום שחרור}', when(sch.release_date, sch.release_time));
      const platoons = ids ? q('SELECT name FROM platoons WHERE id IN (' + ids.map(() => '?').join(',') + ')').all(...ids).map((p) => p.name) : null;
      return { text, scope: platoons ? platoons.join(', ') : 'כל הקליינטים', missing_phone: missing.map((s) => `${s.first_name} ${s.last_name}`),
        recipients: soldiers.filter((s) => s.phone).map((s) => ({ soldier: s, body: `${GREETING}\n${fill(s)}\n\n${senderSignature(actor?.display_name)}` })) };
    },

    /** רישום הודעה כללית שנשלחה: הודעה לכל חייל ביומן ההודעות, ופעולה אחת ביומן הפעולות. */
    logBroadcast(actor, { text, scope, results, channel }) {
      const messages = results.map((r) => store.logMessage(actor, {
        soldier_id: r.soldier.id, phone: r.soldier.phone, body: r.body, channel, status: r.status, error: r.error, quiet: true,
      }));
      const count = (st) => results.filter((r) => r.status === st).length;
      const statusText = [count('sent') && `${count('sent')} נשלחו`, count('simulated') && `${count('simulated')} נשמרו לשליחה ידנית`,
        count('failed') && `${count('failed')} נכשלו`].filter(Boolean).join(', ');
      audit(actor, 'broadcast', { details: `הודעה כללית ל${scope} (${results.length} חיילים: ${statusText}): ${text}` });
      return messages;
    },

    summary() {
      const items = store.listItems();
      return {
        platoons: q('SELECT COUNT(*) AS n FROM platoons').get().n,
        soldiers: q(`SELECT COUNT(*) AS n FROM soldiers s WHERE ${COUNTED}`).get().n,
        item_types: items.length,
        total_units: items.reduce((s, i) => s + i.total, 0),
        assigned_units: items.reduce((s, i) => s + i.assigned, 0),
        available_units: items.reduce((s, i) => s + i.available, 0),
        out_of_stock: items.filter((i) => i.stock_level === 'out'),
        low_stock: items.filter((i) => i.stock_level === 'low'),
        loss_reminders: q('SELECT COUNT(*) AS n FROM losses WHERE found_at IS NULL AND (judged = 0 OR received_at IS NULL)').get().n,
        // בקשות "מלא מחדש" שהסמל כבר מילא ועדיין יש בהן שורות בלי החלטה
        // שולם (הסמל אישר) – לקנות / להעביר למחלקה
        payments_to_buy: q('SELECT COUNT(*) AS n FROM payment_requests WHERE paid_at IS NOT NULL AND purchased_at IS NULL AND cancelled_at IS NULL').get().n,
        payments_to_deliver: q('SELECT COUNT(*) AS n FROM payment_requests WHERE purchased_at IS NOT NULL AND delivered_at IS NULL AND cancelled_at IS NULL').get().n,
        refills_pending: q(`SELECT r.platoon_id, r.platoon_name, COUNT(*) AS n FROM refill_requests r JOIN refill_lines l ON l.request_id = r.id
          WHERE r.closed_at IS NULL AND r.answered_at IS NOT NULL AND l.decision IS NULL GROUP BY r.id ORDER BY r.answered_at`).all(),
      };
    },
  };

  return store;
}

function normalizeSerials(value) {
  if (value == null || value === '') return [];
  const list = Array.isArray(value) ? value : String(value).split(/[\s,]+/);
  const out = [...new Set(list.map((s) => String(s).trim()).filter(Boolean))];
  return out;
}


/** בונה את נוסח ההודעה הנשלחת לחייל לאחר חתימה / זיכוי.
 *  replyConfirm: כשאין קישור אישור, החייל מאשר בתשובה "מאשר" בוואטסאפ.
 *  sender: השם המלא של המשתמש ששולח – ההודעה נפתחת ונחתמת בשמו הפרטי. */
/** תשובה במקום הודעה, כשלחייל אין טלפון במערכת: ההודעה לא נשלחה ולא נרשמה. */
/** זימון חייל להגיע לחתום על ציוד – הודעה קצרה וקבועה. */
export function buildSummonMessage(soldier, { sender = null } = {}) {
  return `${GREETING}\n(${soldier.first_name} ${soldier.last_name}${soldier.personal_number ? `, מ.א. ${soldier.personal_number}` : ''})\n\n`
    + '📣 יש להגיע למפל"ג מסייעת לחתום על ציוד.'
    + `\n\n${senderSignature(sender)}`;
}

/** "בדרך אליך": הציוד יצא למחלקה – הסמל מאשר בקישור שהגיע. */
export function buildRefillShipMessage(request, shipment, url, { sender = null } = {}) {
  const first = (request.soldier_name ?? '').split(' ')[0];
  const item = (l) => `• ${l.name}${l.quantity > 1 ? ` × ${l.quantity}` : ''}${l.for_soldier_name ? ` (ל${l.for_soldier_name})` : ''}`;
  const rest = (request.lines ?? []).filter((l) => !l.shipment_id);
  const later = rest.filter((l) => l.decision === 'later');
  const pending = rest.filter((l) => l.decision !== 'later');
  return `${GREETING}${first ? ` (${first})` : ''}\n\n🚚 *בדרך אליך – ${request.platoon_name}*\nהציוד יצא אליכם:\n`
    + shipment.lines.map(item).join('\n')
    // משלוח חלקי: מה לא מגיע עכשיו, כדי שהסמל יידע
    + (later.length ? `\n\n⏸ *לא לבינתיים:*\n${later.map(item).join('\n')}` : '')
    + (pending.length ? `\n\n⏳ *עוד בטיפול – יגיע בהמשך:*\n${pending.map(item).join('\n')}` : '')
    + (url ? `\n\n✅ *נא אשר הגעת הציוד* – לחצו על הקישור כשהציוד אצלכם:\n${url}` : '\n\n✅ *נא אשר הגעת הציוד* – השיבו "הגיע" כשהציוד אצלכם.')
    + `\n\n${senderSignature(sender)}`;
}

/** הודעת "מלא מחדש" מבצעי – מהסמל למנהל המרכזי. */
export function buildRefillUrgentMessage(platoonName, sergeantName, lines) {
  return `🔴 *מלא מחדש מבצעי – ${platoonName}*\n${sergeantName ? `מאת ${sergeantName}\n` : ''}\n`
    + lines.map((l) => `• ${l.name}${l.quantity > 1 ? ` × ${l.quantity}` : ''}${l.for_soldier_name ? ` (ל${l.for_soldier_name})` : ''}`).join('\n')
    + '\n\nנשלח ממערכת ימ"ח מסייעת – הדרישות מחכות לטיפול בעמוד המחלקה.';
}

/** הודעת "מלא מחדש" לסמל המחלקה: דבר אליי, מה אתם צריכים? url: קישור אישי למילוי (או null – משיבים בוואטסאפ). */
export function buildRefillMessage(soldier, platoonName, url, { sender = null } = {}) {
  return `${GREETING}\n(${soldier.first_name} ${soldier.last_name}, ${platoonName})\n\n`
    + `🔄 מלא מחדש – ${platoonName}\n*דבר אליי, מה אתם צריכים?*\n`
    + `📦 *לוגיסטי* – עד ${REFILL_LOGISTIC_HOUR} בכל יום (אחרי ${REFILL_LOGISTIC_HOUR} – רק מבצעי)\n🔴 *מבצעי* – בכל שעה, ונשלח מיד למנהל המרכזי\n`
    + (url ? `כתבו בחופשיות כל מה שחסר למחלקה (פריט וכמות), ואנחנו נסדר את זה:\n${url}`
      : 'השיבו להודעה הזו בחופשיות עם כל מה שחסר למחלקה (פריט וכמות), ואנחנו נסדר את זה.')
    + `\n\n🛒 ${REFILL_FOR_SOLDIER_HINT}`
    + `\n\n${senderSignature(sender)}`;
}

/** ההנחיה לסמל: פריט שחייל רוצה שיקנו לו נרשם עם השם המלא של החייל. */
export const REFILL_FOR_SOLDIER_HINT = 'חייל רוצה שנקנה לו פריט? רשמו את הפריט ואת *השם המלא של החייל*, למשל: פנס ראש - יוסי כהן';

/** פרטי התשלום בביט, לשורה בהודעה. */
const bitLine = (payee) => (payee ? `בביט ל-${String(payee.phone).replace(/^(\d{3})(\d{7})$/, '$1-$2')} (${payee.name})` : 'בביט');

/** עדכון לסמל: מה יקבלו, מה לא לבינתיים ומה עדיין בבדיקה, ומי צריך להעביר תשלום בביט ועל כמה. */
export function buildRefillUpdateMessage(request, url, { sender = null, payee = null } = {}) {
  const fmt = (l) => `• ${l.name}${l.quantity > 1 ? ` × ${l.quantity}` : ''}${l.for_soldier_name ? ` – ל${l.for_soldier_name}` : ''}`
    + (l.payment ? ` (💳 ${fmtShekel(l.payment.amount)}${l.payment.delivered_at ? ' – הועבר למחלקה 📦' : l.payment.purchased_at ? ' – נקנה 🛒' : l.payment.paid_at ? ' – שולם ✓' : ''})` : '');
  const part = (title, list) => (list.length ? `\n\n${title}\n${list.map(fmt).join('\n')}` : '');
  // מי צריך לשלם: סכום לכל חייל, רק מה שעוד לא שולם
  const owed = new Map();
  for (const l of request.lines) {
    if (!l.payment || l.payment.paid_at) continue;
    const name = l.payment.soldier_name ?? l.for_soldier_name;
    const o = owed.get(name) ?? { total: 0, items: [] };
    o.total += Number(l.payment.amount);
    o.items.push(l.name);
    owed.set(name, o);
  }
  const pay = owed.size ? `\n\n💳 *להעברת תשלום ${bitLine(payee)}:*\n${[...owed].map(([n, o]) => `• ${n} – ${fmtShekel(o.total)} (${o.items.join(', ')})`).join('\n')}`
    + '\nבהעברה כתבו את השם המלא ואת הפריט.'
    + '\n✅ *כשהחייל שילם – סמנו בקישור "החייל שילם".* רק אחרי האישור שלכם נקנה את הפריט ונעביר אותו למחלקה.' : '';
  return `${GREETING}\n(${request.soldier_name ?? ''}, ${request.platoon_name})\n\n🔄 עדכון על הדרישות של ${request.platoon_name}:`
    + part('✅ תקבלו:', request.lines.filter((l) => l.decision === 'give'))
    + part('⏸ לא לבינתיים:', request.lines.filter((l) => l.decision === 'later'))
    + part('⏳ עדיין בבדיקה:', request.lines.filter((l) => !l.decision))
    + pay
    + (url && !request.closed_at ? `\n\nלהוספת דרישות ולאישור תשלומים:\n${url}` : url && owed.size ? `\n\nלאישור תשלומים:\n${url}` : '')
    + `\n\n${senderSignature(sender)}`;
}

/** הודעה לחייל: מה נקנה עבורו ועל כמה להעביר בביט. payments: הדרישות הפתוחות שלו. */
export function buildPaymentMessage(soldier, payments, payee, { sender = null } = {}) {
  const total = payments.reduce((t, p) => t + Number(p.amount), 0);
  return `${GREETING}\n(${soldier.first_name} ${soldier.last_name}${soldier.platoon_name ? `, ${soldier.platoon_name}` : ''})\n\n`
    + `💳 *דרישת תשלום – מלא מחדש*\nהפריטים שביקשת שנקנה עבורך (לא מהמלאי):\n`
    + payments.map((p) => `• ${p.item_name}${p.quantity > 1 ? ` × ${p.quantity}` : ''} – ${fmtShekel(p.amount)}${p.note ? ` (${p.note})` : ''}`).join('\n')
    + `\n\n*סה"כ לתשלום: ${fmtShekel(total)}*\nיש להעביר ${bitLine(payee)}.`
    + `\nבהעברה כתבו: ${soldier.first_name} ${soldier.last_name} – ${payments.map((p) => p.item_name).join(', ')}`
    + '\nאחרי ההעברה – עדכנו את סמל המחלקה. הפריט נקנה רק אחרי שהסמל מאשר שהתשלום התקבל.'
    + `\n\n${senderSignature(sender)}`;
}

export const noPhoneMessage = (soldier, body) => ({
  status: 'no_phone', phone: null, body, soldier_id: soldier.id, soldier_name: `${soldier.first_name} ${soldier.last_name}`,
});

/** תפקיד של מפקד מחלקה: "מפקד מחלקה", "מפקד המחלקה", מ"מ. */
export const isCommanderRole = (role) => {
  const r = String(role ?? '').replace(/["'״׳\s]/g, '');
  return r === 'ממ' || r.startsWith('מפקדמחלקה') || r.startsWith('מפקדהמחלקה');
};

/** תזכורת על פריט שאבד: ליצור קשר עם הסמג"ד כל עוד החייל לא נשפט, או שנשפט והפריט לא התקבל. */
export function lossReminder(l) {
  if (l.found_at) return null;
  if (!l.judged && !l.received_at) return 'ליצור קשר עם הסמג"ד – החייל טרם נשפט והפריט טרם התקבל';
  if (!l.judged) return 'ליצור קשר עם הסמג"ד – החייל טרם נשפט';
  if (!l.received_at) return 'ליצור קשר עם הסמג"ד – נשפט, הפריט טרם התקבל';
  return null;
}

/** תאריך ושעה בשעון ישראל, לתצוגה בהודעות. */
export const israelStamp = (d = new Date()) => d.toLocaleString('he-IL', {
  timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

/** הודעת "אובדן ציוד" למפקד המחלקה: פרטי החייל והציוד שאבד. */
export function buildLossMessage(soldier, platoonName, lines, note, { reporter = null, commander = null, when = null } = {}) {
  const fmt = (r) => `• ${r.item_name}${r.serial ? ` (צ' ${r.serial})` : ''}${r.quantity > 1 ? ` × ${r.quantity}` : ''}`;
  const details = [
    `שם: ${soldier.first_name} ${soldier.last_name}`,
    `מחלקה: ${platoonName}`,
    soldier.personal_number ? `מ.א.: ${soldier.personal_number}` : null,
    soldier.role ? `תפקיד: ${soldier.role}` : null,
    soldier.phone ? `טלפון: ${String(soldier.phone).replace(/^(\d{3})(\d{7})$/, '$1-$2')}` : null,
  ].filter(Boolean).join('\n');
  return `${GREETING}${commander ? `\n(למפקד ${platoonName}: ${commander.first_name} ${commander.last_name})` : ''}\n\n`
    + `🚫 דיווח אובדן ציוד\n\n${details}\n\nהציוד שאבד:\n${lines.map(fmt).join('\n')}`
    + `${note ? `\n\nהערה: ${note}` : ''}`
    + `\n\nהציוד נשאר רשום על החייל ולא ניתן לזכות עליו.${reporter ? `\nדווח ע"י ${reporter}` : ''}${when ? ` · ${when}` : ''}`
    + `\n\n${senderSignature()}`;
}

export function buildEquipmentMessage(soldier, action, equipment, confirmUrl, { replyConfirm = false, sender = null } = {}) {
  const fmt = (r) => `• ${r.item_name}${r.serial ? ` (צ' ${r.serial})` : ''}${r.quantity > 1 ? ` × ${r.quantity}` : ''}${r.lost_at ? ' – דווח כאבד' : ''}${r.wear ? ' (בלאי)' : ''}`;
  const head = `${GREETING}\n(${soldier.first_name} ${soldier.last_name}${soldier.personal_number ? `, מ.א. ${soldier.personal_number}` : ''})`;
  const actionText = {
    sign: `חתמת כעת בימ"ח מסייעת על:\n${action.lines.map(fmt).join('\n')}\n`,
    return: action.lines.some((r) => r.lost)
      ? `זוכית כעת בימ"ח מסייעת על הציוד הבא:\n${action.lines.map((r) => `${fmt(r)}${r.lost ? ' – אבד, לא הוחזר למחסן' : ''}`).join('\n')}\n`
      : `זוכית כעת בימ"ח מסייעת על הציוד הבא, והוא הוחזר למחסן:\n${action.lines.map(fmt).join('\n')}\n`,
  }[action.type] ?? '';
  const all = equipment.length
    ? `כלל הציוד החתום עליך כעת:\n${equipment.map(fmt).join('\n')}`
    : 'אין ציוד החתום עליך כעת.';
  const confirm = action.type === 'return' ? '\n\nהודעה זו לידיעתך בלבד, אין צורך באישור.'
    : confirmUrl ? `\n\nלאישור קבלת הציוד יש ללחוץ על הקישור:\n${confirmUrl}`
      : replyConfirm && equipment.length ? '\n\nלאישור קבלת הציוד יש להשיב להודעה זו במילה: מאשר' : '';
  return `${head}\n\n${actionText}\n${all}${confirm}\n\nבמקרה של אי-התאמה יש לפנות למפל"ג מסייעת.\n\n${senderSignature(sender)}`;
}
