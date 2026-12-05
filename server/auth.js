import crypto from 'node:crypto';
import { ValidationError } from './validate.js';

const SESSION_DAYS = 7;
export const SESSION_COOKIE = 'maflag_session';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

const PUBLIC_USER = 'id, username, display_name, role, active, pending, soldier_id, must_change_password, created_at';

function validatePassword(p) {
  if (typeof p !== 'string' || p.length < 8) throw new ValidationError('הסיסמה חייבת להכיל לפחות 8 תווים');
  return p;
}

function validateUsername(u) {
  const username = String(u ?? '').trim();
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(username))
    throw new ValidationError('שם משתמש: 3–32 תווים באנגלית, ספרות, נקודה, מקף או קו תחתון');
  return username;
}

export function createAuth(db, audit) {
  const q = (sql) => db.prepare(sql);

  const auth = {
    hasUsers() {
      return q('SELECT COUNT(*) AS n FROM users').get().n > 0;
    },

    /** יצירת המנהל המרכזי. אפשרי רק כשאין עדיין אף משתמש במערכת. */
    setupAdmin({ username, display_name, password }) {
      if (auth.hasUsers()) throw new ValidationError('המנהל כבר הוגדר', 409);
      const user = auth._insert({ username, display_name, password, role: 'admin' });
      audit(user, 'user_create', { details: `הגדרת מנהל מרכזי: ${user.display_name} (${user.username})` });
      return user;
    },

    _insert({ username, display_name, password, role, pending = 0, soldier_id = null, must_change_password = 0 }) {
      const u = validateUsername(username);
      const name = String(display_name ?? '').trim();
      if (!name) throw new ValidationError('חסר שם מלא');
      if (!pending) validatePassword(password);
      if (q('SELECT 1 FROM users WHERE username = ?').get(u)) throw new ValidationError('שם המשתמש תפוס', 409);
      const id = Number(q(`INSERT INTO users (username, display_name, password_hash, role, pending, soldier_id, must_change_password)
                           VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(u, name, hashPassword(password), role, pending, soldier_id, must_change_password).lastInsertRowid);
      return q(`SELECT ${PUBLIC_USER} FROM users WHERE id = ?`).get(id);
    },

    login(username, password) {
      const row = q('SELECT * FROM users WHERE username = ?').get(String(username ?? '').trim());
      if (!row || !row.active || !verifyPassword(password ?? '', row.password_hash))
        throw new ValidationError('שם משתמש או סיסמה שגויים', 401);
      if (row.pending) throw new ValidationError('בקשת ההרשמה שלך ממתינה לאישור המנהל המרכזי. אחרי האישור אפשר להיכנס.', 403);
      const token = crypto.randomBytes(32).toString('hex');
      const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
      q('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
      q('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, row.id, expires);
      const user = q(`SELECT ${PUBLIC_USER} FROM users WHERE id = ?`).get(row.id);
      audit(user, 'login', { details: 'כניסה למערכת' });
      return { token, user, maxAge: SESSION_DAYS * 864e5 };
    },

    logout(token) {
      const user = this.userForToken(token);
      q('DELETE FROM sessions WHERE token = ?').run(token);
      if (user) audit(user, 'logout', { details: 'יציאה מהמערכת' });
    },

    userForToken(token) {
      if (!token) return null;
      return q(`SELECT u.id, u.username, u.display_name, u.role, u.must_change_password FROM sessions s JOIN users u ON u.id = s.user_id
                WHERE s.token = ? AND s.expires_at > ? AND u.active = 1 AND u.pending = 0`).get(token, new Date().toISOString()) ?? null;
    },

    /**
     * הרשמה עצמית: שם מלא (כפי שמופיע ברשימת המחלקה) ושם משתמש.
     * הסיסמה הראשונית היא המספר האישי של החייל. אי אפשר להיכנס עד שהמנהל המרכזי מאשר.
     */
    register({ username, display_name }) {
      if (!auth.hasUsers()) throw new ValidationError('המערכת עדיין לא הוגדרה', 409);
      const name = String(display_name ?? '').trim().replace(/\s+/g, ' ');
      if (!name) throw new ValidationError('חסר שם מלא');
      validateUsername(username);
      const norm = (s) => String(s ?? '').replace(/["'״׳`\-]/g, '').replace(/\s+/g, ' ').trim();
      const matches = q("SELECT s.id, s.first_name, s.last_name, s.personal_number FROM soldiers s WHERE s.role <> 'מלאך שומר'").all()
        .filter((s) => [`${s.first_name} ${s.last_name}`, `${s.last_name} ${s.first_name}`].some((n) => norm(n) === norm(name)));
      if (!matches.length) throw new ValidationError('השם לא נמצא ברשימת החיילים. יש לכתוב שם פרטי ושם משפחה בדיוק כפי שהם מופיעים ברשימת המחלקה, או לפנות למנהל המרכזי.', 404);
      if (matches.length > 1) throw new ValidationError('נמצאו כמה חיילים בשם הזה. יש לפנות למנהל המרכזי.', 409);
      const soldier = matches[0];
      if (!soldier.personal_number) throw new ValidationError('לחייל בשם הזה אין מספר אישי במערכת. יש לפנות למנהל המרכזי.', 409);
      if (q('SELECT 1 FROM users WHERE soldier_id = ?').get(soldier.id)) throw new ValidationError('כבר קיים משתמש או בקשת הרשמה בשם הזה. יש לפנות למנהל המרכזי.', 409);
      const user = auth._insert({ username, display_name: `${soldier.first_name} ${soldier.last_name}`, password: soldier.personal_number,
        role: 'operator', pending: 1, soldier_id: soldier.id, must_change_password: 1 });
      audit(null, 'user_register', { soldier_id: soldier.id, details: `בקשת הרשמה: ${user.display_name} (${user.username}) – ממתינה לאישור המנהל המרכזי` });
      return user;
    },

    pendingCount() {
      return q('SELECT COUNT(*) AS n FROM users WHERE pending = 1').get().n;
    },

    /** אישור בקשת הרשמה (מנהל בלבד): מעכשיו המשתמש יכול להיכנס. */
    approveUser(actor, id) {
      const user = q('SELECT * FROM users WHERE id = ?').get(id);
      if (!user) throw new ValidationError('משתמש לא נמצא', 404);
      if (!user.pending) throw new ValidationError('המשתמש כבר מאושר', 409);
      q('UPDATE users SET pending = 0, active = 1 WHERE id = ?').run(id);
      audit(actor, 'user_approve', { soldier_id: user.soldier_id, details: `אושרה הרשמה: ${user.display_name} (${user.username})` });
      return q(`SELECT ${PUBLIC_USER} FROM users WHERE id = ?`).get(id);
    },

    /** דחיית בקשת הרשמה (מנהל בלבד): הבקשה נמחקת; הרישום ביומן נשמר. */
    rejectUser(actor, id) {
      const user = q('SELECT * FROM users WHERE id = ?').get(id);
      if (!user) throw new ValidationError('משתמש לא נמצא', 404);
      if (!user.pending) throw new ValidationError('אפשר לדחות רק בקשת הרשמה ממתינה', 409);
      q('UPDATE audit_log SET user_id = NULL WHERE user_id = ?').run(id);
      q('DELETE FROM sessions WHERE user_id = ?').run(id);
      q('DELETE FROM users WHERE id = ?').run(id);
      audit(actor, 'user_reject', { soldier_id: user.soldier_id, details: `נדחתה בקשת הרשמה: ${user.display_name} (${user.username})` });
    },

    // ---------- ניהול משתמשים (מנהל בלבד) ----------
    listUsers() {
      return q(`SELECT ${PUBLIC_USER} FROM users ORDER BY pending DESC, role, display_name`).all()
        .map((u) => (u.soldier_id ? { ...u, soldier: q(`SELECT s.id, s.personal_number, p.name AS platoon_name
             FROM soldiers s JOIN platoons p ON p.id = s.platoon_id WHERE s.id = ?`).get(u.soldier_id) ?? null } : u));
    },

    createUser(actor, input) {
      const user = auth._insert({ ...input, role: 'operator' });
      audit(actor, 'user_create', { details: `הוגדר משתמש: ${user.display_name} (${user.username})` });
      return user;
    },

    updateUser(actor, id, input) {
      const user = q('SELECT * FROM users WHERE id = ?').get(id);
      if (!user) throw new ValidationError('משתמש לא נמצא', 404);
      const changes = [];
      if (input.display_name !== undefined) {
        const name = String(input.display_name).trim();
        if (!name) throw new ValidationError('חסר שם מלא');
        q('UPDATE users SET display_name = ? WHERE id = ?').run(name, id);
        changes.push(`שם: ${name}`);
      }
      if (input.active !== undefined) {
        if (user.role === 'admin') throw new ValidationError('לא ניתן להשבית את המנהל המרכזי', 409);
        q('UPDATE users SET active = ? WHERE id = ?').run(input.active ? 1 : 0, id);
        if (!input.active) q('DELETE FROM sessions WHERE user_id = ?').run(id);
        changes.push(input.active ? 'הופעל' : 'הושבת (הגישה בוטלה)');
      }
      if (input.password !== undefined) {
        q('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(validatePassword(input.password)), id);
        q('DELETE FROM sessions WHERE user_id = ?').run(id);
        changes.push('סיסמה אופסה');
      }
      audit(actor, 'user_update', { details: `${user.display_name} (${user.username}): ${changes.join(', ')}` });
      return q(`SELECT ${PUBLIC_USER} FROM users WHERE id = ?`).get(id);
    },

    changeOwnPassword(actor, current, next) {
      const row = q('SELECT * FROM users WHERE id = ?').get(actor.id);
      if (!verifyPassword(current ?? '', row.password_hash)) throw new ValidationError('הסיסמה הנוכחית שגויה', 401);
      q('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(validatePassword(next)), actor.id);
      audit(actor, 'password_change', { details: 'שינוי סיסמה אישית' });
    },
  };
  return auth;
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
