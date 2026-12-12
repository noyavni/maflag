import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
-- משתמשי המערכת. admin = מנהל מרכזי (מגדיר משתמשים), operator = משתמש עם גישה לביצוע פעולות.
CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY,
  username       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name   TEXT NOT NULL,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('admin', 'operator')),
  active         INTEGER NOT NULL DEFAULT 1,
  alerts_seen_id INTEGER NOT NULL DEFAULT 0,  -- הודעת המערכת האחרונה שהמשתמש ראה
  pending        INTEGER NOT NULL DEFAULT 0,  -- נרשם לבד וממתין לאישור המנהל המרכזי
  soldier_id     INTEGER,                     -- החייל שהמשתמש נרשם בשמו (בהרשמה עצמית)
  must_change_password INTEGER NOT NULL DEFAULT 0, -- הסיסמה עדיין המספר האישי
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  expires_at  TEXT NOT NULL
);

-- יומן ביקורת: כל פעולה במערכת, מי ביצע אותה ומתי (UTC, עד אלפית שנייה).
CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER REFERENCES users(id),
  action      TEXT NOT NULL,
  soldier_id  INTEGER,
  item_id     INTEGER,
  details     TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);
CREATE INDEX IF NOT EXISTS ix_audit_soldier ON audit_log(soldier_id);

CREATE TABLE IF NOT EXISTS platoons (
  id    INTEGER PRIMARY KEY,
  name  TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS soldiers (
  id              INTEGER PRIMARY KEY,
  platoon_id      INTEGER NOT NULL REFERENCES platoons(id),
  first_name      TEXT NOT NULL,
  last_name       TEXT NOT NULL,
  personal_number TEXT UNIQUE,               -- לא חובה (חייל שמספרו יעודכן בהמשך)
  id_number       TEXT UNIQUE,               -- לא חובה (למשל בייבוא מאקסל בלי ת.ז.)
  phone           TEXT,                      -- לא חובה; בלי טלפון לא נשלחות הודעות לחייל
  role            TEXT NOT NULL DEFAULT '',  -- תפקיד ביחידה (מ"מ, צלף, מפעיל רחפן...)
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);

-- פריט קטלוגי במחסן. פריט "סריאלי" (נשק, אמצעי ראיית לילה, קשר) מנוהל לפי מספרי צ'
-- וכמותו הכוללת היא מספר היחידות בטבלת item_units. פריט כמותי מנוהל לפי total_qty.
CREATE TABLE IF NOT EXISTS items (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  category    TEXT NOT NULL DEFAULT 'כללי',
  serialized  INTEGER NOT NULL DEFAULT 0,
  total_qty   INTEGER NOT NULL DEFAULT 0 CHECK (total_qty >= 0),
  -- ציוד ייעודי: שייך ליחידה אחת ורק חייליה יכולים לחתום עליו. NULL = ציוד כללי של הפלוגה.
  platoon_id  INTEGER REFERENCES platoons(id),
  -- מחיקה "רכה": הפריט יורד מהמלאי אך נשאר בהיסטוריה (חתימות, זיכויים, יומנים).
  deleted_at  TEXT,
  -- מצב המלאי האחרון שנבדק (ok / low / out), כדי לשלוח התראה רק כשהמצב מחמיר
  stock_level TEXT NOT NULL DEFAULT 'ok'
);

CREATE TABLE IF NOT EXISTS item_units (
  id       INTEGER PRIMARY KEY,
  item_id  INTEGER NOT NULL REFERENCES items(id),
  serial   TEXT NOT NULL,
  UNIQUE (item_id, serial)
);

-- פעולה במחסן: חתימה, זיכוי או הוספת מלאי.
CREATE TABLE IF NOT EXISTS transactions (
  id          INTEGER PRIMARY KEY,
  type        TEXT NOT NULL CHECK (type IN ('sign', 'return', 'stock')),
  soldier_id  INTEGER REFERENCES soldiers(id),
  user_id     INTEGER REFERENCES users(id),
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  -- אישור החייל על קבלת הציוד (רק לחתימות): קוד הקישור שנשלח אליו ומועד האישור.
  confirm_token  TEXT,
  confirmed_at   TEXT
);

CREATE TABLE IF NOT EXISTS transaction_lines (
  id              INTEGER PRIMARY KEY,
  transaction_id  INTEGER NOT NULL REFERENCES transactions(id),
  item_id         INTEGER NOT NULL REFERENCES items(id),
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  serial          TEXT
);

-- ציוד שנמצא כרגע בחתימת חייל. שורה נמחקת/מוקטנת בעת זיכוי.
CREATE TABLE IF NOT EXISTS assignments (
  id              INTEGER PRIMARY KEY,
  soldier_id      INTEGER NOT NULL REFERENCES soldiers(id),
  item_id         INTEGER NOT NULL REFERENCES items(id),
  unit_id         INTEGER REFERENCES item_units(id),
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  transaction_id  INTEGER NOT NULL REFERENCES transactions(id),
  signed_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_assignments_unit ON assignments(unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_assignments_soldier ON assignments(soldier_id);
CREATE INDEX IF NOT EXISTS ix_assignments_item ON assignments(item_id);

-- הגדרות כלליות של המערכת (למשל יום גיוס ויום שחרור).
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  updated_by  INTEGER REFERENCES users(id)
);

-- הודעות מערכת: התראות על מלאי שעומד להיגמר או שנגמר.
CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('stock_low', 'stock_out', 'refill_urgent')),
  item_id     INTEGER REFERENCES items(id),
  available   INTEGER NOT NULL DEFAULT 0,
  total       INTEGER NOT NULL DEFAULT 0,
  user_id     INTEGER REFERENCES users(id),  -- מי ביצע את הפעולה שגרמה להתראה
  refill_id   INTEGER,                       -- refill_urgent: "מלא מחדש" מבצעי – לכל המשתמשים
  platoon_id  INTEGER,
  details     TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);

-- היסטוריית אובדן ציוד: נשמרת לתמיד, גם אחרי זיכוי החייל ואפילו אם החייל נמחק.
-- פרטי החייל, המחלקה והפריט נשמרים כפי שהיו ברגע הדיווח.
CREATE TABLE IF NOT EXISTS losses (
  id              INTEGER PRIMARY KEY,
  soldier_id      INTEGER,                     -- NULL אם החייל נמחק מהמערכת
  soldier_name    TEXT NOT NULL,
  personal_number TEXT,
  platoon_id      INTEGER,
  platoon_name    TEXT,
  item_id         INTEGER,
  item_name       TEXT NOT NULL,
  serial          TEXT,
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  note            TEXT,
  lost_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  lost_by         INTEGER,
  assignment_id   INTEGER,                     -- השורה בחתימת החייל, כל עוד לא זוכה
  returned_at     TEXT,                        -- זוכה: ירד מהחייל ונגרע מהמלאי (לא חזר למחסן)
  returned_by     INTEGER,
  found_at        TEXT,                        -- נמצא לפני הזיכוי: סימון האובדן בוטל
  found_by        INTEGER,
  judged          INTEGER NOT NULL DEFAULT 0,  -- החייל נשפט על האובדן
  judged_at       TEXT,
  received_at     TEXT,                        -- פריט חלופי התקבל וחזר למלאי
  received_by     INTEGER,
  received_serial TEXT
);
CREATE INDEX IF NOT EXISTS ix_losses_soldier ON losses(soldier_id);
CREATE INDEX IF NOT EXISTS ix_losses_platoon ON losses(platoon_id);

-- ערכות מחלקתיות: קבוצת פריטים שנחתמת כיחידה אחת (למשל "ערכת מרגמה").
-- items: JSON של [{ item_id, quantity }]
CREATE TABLE IF NOT EXISTS platoon_kits (
  id          INTEGER PRIMARY KEY,
  platoon_id  INTEGER NOT NULL REFERENCES platoons(id),
  name        TEXT NOT NULL,
  items       TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  updated_by  INTEGER
);
CREATE INDEX IF NOT EXISTS ix_platoon_kits_platoon ON platoon_kits(platoon_id);

-- בלאי: ציוד שחוק שממתין להחלפה. נפרד מאובדן ציוד (לא קשור לסימונים, לשיפוט או לאיפוס).
-- מחזור חיים: דווח (יוצא מהמלאי הזמין, לא נמחק) ← נשלח להחלפה (לא חובה) ← הוחלף (פריט חדש נכנס) / נגרע (יורד סופית).
CREATE TABLE IF NOT EXISTS wear (
  id              INTEGER PRIMARY KEY,
  item_id         INTEGER NOT NULL,
  item_name       TEXT NOT NULL,
  unit_id         INTEGER,                     -- פריט סדרתי: היחידה (נשארת במלאי עד החלפה / גריעה)
  serial          TEXT,
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  note            TEXT,
  source          TEXT NOT NULL DEFAULT 'stock', -- return: התגלה בזיכוי מחייל; stock: נמצא שחוק במחסן
  soldier_id      INTEGER,
  soldier_name    TEXT,
  platoon_id      INTEGER,
  platoon_name    TEXT,
  reported_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  reported_by     INTEGER,
  sent_at         TEXT,                        -- נמסר לגדוד / לטכני להחלפה
  sent_by         INTEGER,
  sent_note       TEXT,
  replaced_at     TEXT,                        -- פריט חדש נכנס למלאי
  replaced_by     INTEGER,
  new_serial      TEXT,
  written_off_at  TEXT,                        -- לא תהיה החלפה: ירד סופית מהמלאי
  written_off_by  INTEGER
);
CREATE INDEX IF NOT EXISTS ix_wear_item ON wear(item_id);

-- "מלא מחדש": בקשה לסמל המחלקה לכתוב בחופשיות מה המחלקה צריכה, ופירוק התשובה לשורות שאפשר לאשר
CREATE TABLE IF NOT EXISTS refill_requests (
  id              INTEGER PRIMARY KEY,
  platoon_id      INTEGER NOT NULL,
  platoon_name    TEXT NOT NULL,
  soldier_id      INTEGER,                     -- מי קיבל את הבקשה (סמל המחלקה)
  soldier_name    TEXT,
  token           TEXT NOT NULL UNIQUE,        -- הקישור האישי שנשלח בוואטסאפ
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  created_by      INTEGER,
  request_text    TEXT,                        -- מה שהסמל כתב, כמו שהוא
  answered_at     TEXT,
  answered_by     INTEGER,                     -- הוזן ידנית ע"י משתמש (NULL = הסמל בקישור)
  closed_at       TEXT,
  closed_by       INTEGER,
  kind            TEXT                         -- operational: מבצעי (24/7, התראה לכל המשתמשים) · logistic: לוגיסטי (ננעל כל יום ב-16:00)
);
CREATE INDEX IF NOT EXISTS ix_refill_platoon ON refill_requests(platoon_id);
CREATE TABLE IF NOT EXISTS refill_lines (
  id              INTEGER PRIMARY KEY,
  request_id      INTEGER NOT NULL,
  position        INTEGER NOT NULL DEFAULT 0,
  raw_text        TEXT NOT NULL,               -- השורה המקורית
  name            TEXT NOT NULL,               -- שם הפריט אחרי ניקוי
  quantity        INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  item_id         INTEGER,                     -- הפריט המתאים במלאי (אם נמצא)
  decision        TEXT,                        -- give: יקבל · later: לא לבינתיים · NULL: טרם הוחלט
  decided_at      TEXT,
  decided_by      INTEGER,
  kind            TEXT,                        -- operational / logistic – כפי שהסמל סימן בשליחה
  for_soldier_id  INTEGER,                     -- פריט שחייל רוצה שיקנו לו ("פנס ראש - יוסי כהן")
  for_soldier_name TEXT,
  shipment_id     INTEGER                      -- יצא למחלקה במשלוח הזה
);
CREATE INDEX IF NOT EXISTS ix_refill_lines_request ON refill_lines(request_id);
-- "בדרך אליך": הציוד יצא למחלקה, וסמל המחלקה מאשר בקישור שהגיע
CREATE TABLE IF NOT EXISTS refill_shipments (
  id              INTEGER PRIMARY KEY,
  request_id      INTEGER NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  created_by      INTEGER,
  received_at     TEXT,                        -- הסמל אישר בקישור שהציוד הגיע
  resent_count    INTEGER NOT NULL DEFAULT 0,  -- כמה פעמים נשלחה שוב ההודעה (עד שמתקבל אישור)
  last_resent_at  TEXT
);
CREATE INDEX IF NOT EXISTS ix_refill_ship_request ON refill_shipments(request_id);

-- דרישת תשלום: פריט שאין במלאי ונקנה עבור חייל – החייל מעביר את הסכום בביט
CREATE TABLE IF NOT EXISTS payment_requests (
  id              INTEGER PRIMARY KEY,
  soldier_id      INTEGER,                     -- NULL אם החייל נמחק מהמערכת
  soldier_name    TEXT NOT NULL,
  platoon_id      INTEGER,
  platoon_name    TEXT,
  refill_line_id  INTEGER,                     -- השורה ב"מלא מחדש" שממנה נוצרה הדרישה
  refill_id       INTEGER,
  item_name       TEXT NOT NULL,
  quantity        INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  amount          REAL NOT NULL CHECK (amount > 0),   -- בשקלים
  note            TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  created_by      INTEGER,
  paid_at         TEXT,
  paid_by         INTEGER,
  paid_source     TEXT,                        -- sergeant: סמל המחלקה אישר בקישור · user: סומן ידנית במערכת
  purchased_at    TEXT,                        -- נקנה (רק אחרי שהתשלום אושר)
  purchased_by    INTEGER,
  delivered_at    TEXT,                        -- הועבר למחלקה
  delivered_by    INTEGER,
  cancelled_at    TEXT,
  cancelled_by    INTEGER
);
CREATE INDEX IF NOT EXISTS ix_payments_soldier ON payment_requests(soldier_id);
CREATE INDEX IF NOT EXISTS ix_payments_line ON payment_requests(refill_line_id);

CREATE TABLE IF NOT EXISTS messages (
  id              INTEGER PRIMARY KEY,
  soldier_id      INTEGER NOT NULL REFERENCES soldiers(id),
  transaction_id  INTEGER REFERENCES transactions(id),
  phone           TEXT NOT NULL,
  body            TEXT NOT NULL,
  channel         TEXT NOT NULL,
  status          TEXT NOT NULL,
  error           TEXT,
  user_id         INTEGER REFERENCES users(id),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** עדכון מסדי נתונים שנוצרו בגרסה קודמת. */
function migrate(db) {
  const cols = db.prepare('PRAGMA table_info(transactions)').all().map((c) => c.name);
  if (!cols.includes('confirm_token')) db.exec('ALTER TABLE transactions ADD COLUMN confirm_token TEXT');
  if (!cols.includes('confirmed_at')) db.exec('ALTER TABLE transactions ADD COLUMN confirmed_at TEXT');
  const soldierCols = db.prepare('PRAGMA table_info(soldiers)').all().map((c) => c.name);
  if (!soldierCols.includes('role')) db.exec("ALTER TABLE soldiers ADD COLUMN role TEXT NOT NULL DEFAULT ''");
  // מספר אישי, ת.ז. וטלפון הפכו ללא-חובה: בונים את הטבלה מחדש (SQLite לא יודע להסיר NOT NULL)
  const strict = db.prepare('PRAGMA table_info(soldiers)').all()
    .some((c) => ['personal_number', 'id_number', 'phone'].includes(c.name) && c.notnull);
  if (strict) {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`BEGIN;
      CREATE TABLE soldiers_new (
        id              INTEGER PRIMARY KEY,
        platoon_id      INTEGER NOT NULL REFERENCES platoons(id),
        first_name      TEXT NOT NULL,
        last_name       TEXT NOT NULL,
        personal_number TEXT UNIQUE,
        id_number       TEXT UNIQUE,
        phone           TEXT,
        role            TEXT NOT NULL DEFAULT '',
        created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
      );
      INSERT INTO soldiers_new (id, platoon_id, first_name, last_name, personal_number, id_number, phone, role, created_at)
        SELECT id, platoon_id, first_name, last_name, personal_number, id_number, phone, role, created_at FROM soldiers;
      DROP TABLE soldiers;
      ALTER TABLE soldiers_new RENAME TO soldiers;
      COMMIT;`);
    db.exec('PRAGMA foreign_keys = ON');
  }
  const itemCols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
  if (!itemCols.includes('platoon_id')) db.exec('ALTER TABLE items ADD COLUMN platoon_id INTEGER REFERENCES platoons(id)');
  if (!itemCols.includes('deleted_at')) db.exec('ALTER TABLE items ADD COLUMN deleted_at TEXT');
  if (!itemCols.includes('stock_level')) db.exec("ALTER TABLE items ADD COLUMN stock_level TEXT NOT NULL DEFAULT 'ok'");
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userCols.includes('alerts_seen_id')) db.exec('ALTER TABLE users ADD COLUMN alerts_seen_id INTEGER NOT NULL DEFAULT 0');
  if (!userCols.includes('pending')) db.exec('ALTER TABLE users ADD COLUMN pending INTEGER NOT NULL DEFAULT 0');
  if (!userCols.includes('soldier_id')) db.exec('ALTER TABLE users ADD COLUMN soldier_id INTEGER');
  const asgCols = db.prepare('PRAGMA table_info(assignments)').all().map((c) => c.name);
  // "אובדן ציוד": ציוד שהחייל איבד – נשאר בחתימתו, לא ניתן לזיכוי
  if (!asgCols.includes('lost_at')) db.exec('ALTER TABLE assignments ADD COLUMN lost_at TEXT');
  if (!asgCols.includes('lost_by')) db.exec('ALTER TABLE assignments ADD COLUMN lost_by INTEGER');
  if (!asgCols.includes('lost_note')) db.exec('ALTER TABLE assignments ADD COLUMN lost_note TEXT');
  // פריט שהוחתם כחלק מערכה מחלקתית – שם הערכה (לתצוגה ולזיכוי של כל הערכה)
  if (!asgCols.includes('kit_name')) db.exec('ALTER TABLE assignments ADD COLUMN kit_name TEXT');
  const refillLineCols = db.prepare('PRAGMA table_info(refill_lines)').all().map((c) => c.name);
  if (!refillLineCols.includes('for_soldier_id')) db.exec('ALTER TABLE refill_lines ADD COLUMN for_soldier_id INTEGER');
  if (!refillLineCols.includes('for_soldier_name')) db.exec('ALTER TABLE refill_lines ADD COLUMN for_soldier_name TEXT');
  if (!refillLineCols.includes('kind')) db.exec('ALTER TABLE refill_lines ADD COLUMN kind TEXT');
  if (!refillLineCols.includes('shipment_id')) db.exec('ALTER TABLE refill_lines ADD COLUMN shipment_id INTEGER');
  const shipCols = db.prepare('PRAGMA table_info(refill_shipments)').all().map((c) => c.name);
  if (!shipCols.includes('resent_count')) db.exec('ALTER TABLE refill_shipments ADD COLUMN resent_count INTEGER NOT NULL DEFAULT 0');
  if (!shipCols.includes('last_resent_at')) db.exec('ALTER TABLE refill_shipments ADD COLUMN last_resent_at TEXT');
  const refillCols = db.prepare('PRAGMA table_info(refill_requests)').all().map((c) => c.name);
  if (!refillCols.includes('kind')) db.exec('ALTER TABLE refill_requests ADD COLUMN kind TEXT');
  // התראות: סוג חדש (מלא מחדש מבצעי) – SQLite לא משנה CHECK קיים, לכן בונים את הטבלה מחדש ושומרים את ההיסטוריה
  const notifSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'").get()?.sql ?? '';
  if (!notifSql.includes('refill_urgent')) {
    db.exec(`BEGIN;
      CREATE TABLE notifications_new (
        id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('stock_low', 'stock_out', 'refill_urgent')),
        item_id INTEGER REFERENCES items(id), available INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
        user_id INTEGER REFERENCES users(id), refill_id INTEGER, platoon_id INTEGER, details TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')));
      INSERT INTO notifications_new (id, kind, item_id, available, total, user_id, created_at)
        SELECT id, kind, item_id, available, total, user_id, created_at FROM notifications;
      DROP TABLE notifications;
      ALTER TABLE notifications_new RENAME TO notifications;
      COMMIT;`);
  }
  // דרישת תשלום: מי אישר שהתשלום התקבל, ואחר כך קנייה והעברה למחלקה
  const payCols = db.prepare('PRAGMA table_info(payment_requests)').all().map((c) => c.name);
  for (const [col, type] of [['paid_source', 'TEXT'], ['purchased_at', 'TEXT'], ['purchased_by', 'INTEGER'], ['delivered_at', 'TEXT'], ['delivered_by', 'INTEGER']]) {
    if (!payCols.includes(col)) db.exec(`ALTER TABLE payment_requests ADD COLUMN ${col} ${type}`);
  }
  const platoonCols = db.prepare('PRAGMA table_info(platoons)').all().map((c) => c.name);
  // מפקד המחלקה (חייל מהמחלקה) – מקבל דיווחי אובדן ציוד בוואטסאפ
  if (!platoonCols.includes('commander_id')) db.exec('ALTER TABLE platoons ADD COLUMN commander_id INTEGER');
  const lossCols = db.prepare('PRAGMA table_info(losses)').all().map((c) => c.name);
  if (!lossCols.includes('judged')) db.exec('ALTER TABLE losses ADD COLUMN judged INTEGER NOT NULL DEFAULT 0');
  if (!lossCols.includes('judged_at')) db.exec('ALTER TABLE losses ADD COLUMN judged_at TEXT');
  if (!lossCols.includes('received_at')) db.exec('ALTER TABLE losses ADD COLUMN received_at TEXT');
  if (!lossCols.includes('received_by')) db.exec('ALTER TABLE losses ADD COLUMN received_by INTEGER');
  if (!lossCols.includes('received_serial')) db.exec('ALTER TABLE losses ADD COLUMN received_serial TEXT');
  // ציוד שסומן כאבד לפני שנוספה טבלת ההיסטוריה
  db.exec(`INSERT INTO losses (soldier_id, soldier_name, personal_number, platoon_id, platoon_name, item_id, item_name, serial,
             quantity, note, lost_at, lost_by, assignment_id)
           SELECT s.id, s.first_name || ' ' || s.last_name, s.personal_number, p.id, p.name, i.id, i.name, u.serial,
             a.quantity, a.lost_note, a.lost_at, a.lost_by, a.id
           FROM assignments a JOIN soldiers s ON s.id = a.soldier_id JOIN platoons p ON p.id = s.platoon_id
           JOIN items i ON i.id = a.item_id LEFT JOIN item_units u ON u.id = a.unit_id
           WHERE a.lost_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM losses l WHERE l.assignment_id = a.id)`);
  if (!userCols.includes('must_change_password')) db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
  // שינוי שם: מחלקת "האמרים" נקראת מעכשיו פת"ן
  db.prepare('UPDATE platoons SET name = ? WHERE name = ?').run('פת"ן', 'האמרים');
  seedPlatoonKits(db);
  db.exec('CREATE INDEX IF NOT EXISTS ix_audit_user ON audit_log(user_id, id)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_transactions_token ON transactions(confirm_token) WHERE confirm_token IS NOT NULL');
}

/** שם ברירת המחדל לערכה הייעודית של כל מחלקה. */
export function defaultKitName(platoonName) {
  const n = String(platoonName ?? '');
  if (n.includes('מרגמ')) return 'ערכת מרגמה';
  if (n.includes('רחפ')) return 'ערכת רחפן';
  if (n.includes('צלפ')) return 'ערכת צלף';
  return `ערכת ${n}`;
}

/**
 * פעם אחת: לכל מחלקה ערכה ייעודית משלה, עם הציוד המחלקתי שלה (אם יש). אפשר לערוך ולמחוק –
 * ההגדרה platoon_kits_seeded מבטיחה שלא תיווצר מחדש.
 */
export function seedPlatoonKits(db) {
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'platoon_kits_seeded'").get()) return;
  const platoons = db.prepare("SELECT id, name FROM platoons WHERE name <> 'לא משובץ' ORDER BY id").all();
  if (!platoons.length) return; // מאגר חדש – המחלקות עוד לא נוצרו
  for (const p of platoons) {
    if (db.prepare('SELECT 1 FROM platoon_kits WHERE platoon_id = ?').get(p.id)) continue;
    const items = db.prepare('SELECT id FROM items WHERE platoon_id = ? AND deleted_at IS NULL ORDER BY id').all(p.id)
      .map((i) => ({ item_id: i.id, quantity: 1 }));
    db.prepare('INSERT INTO platoon_kits (platoon_id, name, items) VALUES (?, ?, ?)').run(p.id, defaultKitName(p.name), JSON.stringify(items));
  }
  db.prepare("INSERT INTO settings (key, value) VALUES ('platoon_kits_seeded', '1')").run();
}

/** מריץ פונקציה בתוך טרנזקציה: הכל או כלום. */
const openTx = new WeakSet();
/** טרנזקציה. קריאה מקוננת (פעולה שקוראת לפעולה אחרת) רצה בתוך הטרנזקציה החיצונית. */
export function tx(db, fn) {
  if (openTx.has(db)) return fn();
  db.exec('BEGIN IMMEDIATE');
  openTx.add(db);
  try {
    const result = fn();
    openTx.delete(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    openTx.delete(db);
    db.exec('ROLLBACK');
    throw err;
  }
}
