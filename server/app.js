import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore, createAudit, buildEquipmentMessage } from './store.js';
import { createAuth, parseCookies, SESSION_COOKIE } from './auth.js';
import { whatsappLink } from './notify.js';
import { ValidationError } from './validate.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp({ db, notifier, secureCookies = false, publicUrl = '' }) {
  const store = createStore(db);
  const auth = createAuth(db, createAudit(db));
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    next();
  });

  const setSession = (res, token, maxAge) => res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'strict', secure: secureCookies, maxAge, path: '/',
  });

  const id = (req) => {
    const n = Number(req.params.id);
    if (!Number.isInteger(n)) throw new ValidationError('מזהה לא תקין');
    return n;
  };

  /** שולח לחייל הודעה עם כלל הציוד שבחתימתו ושומר אותה ביומן ההודעות. */
  // כתובת הבסיס לקישורי האישור. עדיף להגדיר PUBLIC_URL לכתובת שנגישה מהטלפון של החייל.
  const baseUrl = (req) => (publicUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

  async function notifySoldier(req, soldierId, type, result) {
    const actor = req.user;
    const soldier = store.getSoldier(soldierId);
    const confirmUrl = soldier.pending_token ? `${baseUrl(req)}/c/${soldier.pending_token}` : null;
    const body = buildEquipmentMessage(soldier, { type, lines: result.lines }, soldier.equipment, confirmUrl);
    let outcome;
    try {
      outcome = await notifier.send(soldier.phone, body);
    } catch (err) {
      outcome = { status: 'failed', error: String(err.message || err) };
    }
    const message = store.logMessage(actor, {
      soldier_id: soldierId, transaction_id: result.transaction_id, phone: soldier.phone, body,
      channel: notifier.channel, status: outcome.status, error: outcome.error,
    });
    return { ...message, whatsapp_url: whatsappLink(soldier.phone, body), confirm_url: confirmUrl };
  }

  const api = express.Router();

  // ---------- כניסה והגדרה ראשונית (ללא התחברות) ----------
  api.get('/auth/status', (req, res) => {
    const user = auth.userForToken(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    res.json({ needs_setup: !auth.hasUsers(), user });
  });

  api.post('/auth/setup', (req, res) => {
    auth.setupAdmin(req.body);
    const { token, user, maxAge } = auth.login(req.body.username, req.body.password);
    setSession(res, token, maxAge);
    res.status(201).json({ user });
  });

  api.post('/auth/login', (req, res) => {
    const { token, user, maxAge } = auth.login(req.body.username, req.body.password);
    setSession(res, token, maxAge);
    res.json({ user });
  });

  api.post('/auth/logout', (req, res) => {
    auth.logout(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.status(204).end();
  });

  // ---------- מכאן והלאה נדרשת התחברות ----------
  api.use((req, res, next) => {
    const user = auth.userForToken(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    if (!user) return res.status(401).json({ error: 'נדרשת התחברות' });
    req.user = user;
    next();
  });
  const adminOnly = (req, res, next) =>
    req.user.role === 'admin' ? next() : res.status(403).json({ error: 'פעולה זו מותרת למנהל המרכזי בלבד' });

  api.post('/auth/password', (req, res) => {
    auth.changeOwnPassword(req.user, req.body.current_password, req.body.new_password);
    res.status(204).end();
  });

  api.get('/users', adminOnly, (req, res) => res.json(auth.listUsers()));
  api.post('/users', adminOnly, (req, res) => res.status(201).json(auth.createUser(req.user, req.body)));
  api.put('/users/:id', adminOnly, (req, res) => res.json(auth.updateUser(req.user, id(req), req.body)));
  api.get('/audit', (req, res) => {
    // משתמש רגיל רואה רק את הפעולות שלו; המנהל רואה הכל ויכול לסנן לפי משתמש.
    const userId = req.user.role === 'admin' ? (Number(req.query.user_id) || undefined) : req.user.id;
    res.json(store.listAudit({ limit: Math.min(Number(req.query.limit) || 200, 1000), userId }));
  });

  api.get('/summary', (req, res) => res.json({ ...store.summary(), message_channel: notifier.channel }));

  api.get('/platoons', (req, res) => res.json(store.listPlatoons()));
  api.get('/platoons/:id', (req, res) => res.json(store.getPlatoon(id(req))));

  api.get('/soldiers', (req, res) => res.json(store.searchSoldiers(req.query.q ?? '')));
  api.post('/soldiers', (req, res) => res.status(201).json(store.createSoldier(req.user, req.body)));
  api.get('/soldiers/:id', (req, res) => res.json(store.getSoldier(id(req))));
  api.put('/soldiers/:id', (req, res) => res.json(store.updateSoldier(req.user, id(req), req.body)));
  api.delete('/soldiers/:id', (req, res) => { store.deleteSoldier(req.user, id(req)); res.status(204).end(); });

  api.post('/soldiers/:id/sign', async (req, res) => {
    const soldierId = id(req);
    const result = store.sign(req.user, soldierId, req.body.lines, req.body.note);
    const message = await notifySoldier(req, soldierId, 'sign', result);
    res.status(201).json({ ...result, message, soldier: store.getSoldier(soldierId) });
  });

  api.post('/soldiers/:id/return', async (req, res) => {
    const soldierId = id(req);
    const result = store.returnItems(req.user, soldierId, req.body.lines, req.body.note);
    const message = req.body.notify === false ? null : await notifySoldier(req, soldierId, 'return', result);
    res.status(201).json({ ...result, message, soldier: store.getSoldier(soldierId) });
  });

  api.get('/items', (req, res) => res.json(store.listItems()));
  api.post('/items', (req, res) => res.status(201).json(store.createItem(req.user, req.body)));
  api.get('/items/:id', (req, res) => res.json(store.getItem(id(req))));
  api.get('/items/:id/available-serials', (req, res) => res.json(store.availableSerials(id(req))));
  api.post('/items/:id/stock', (req, res) => res.json(store.adjustStock(req.user, id(req), req.body)));

  api.get('/transactions', (req, res) => res.json(store.listTransactions(Math.min(Number(req.query.limit) || 100, 500))));
  api.post('/soldiers/:id/notify', async (req, res) => {
    const soldierId = id(req);
    const message = await notifySoldier(req, soldierId, 'status', { transaction_id: null, lines: [] });
    res.status(201).json({ message });
  });
  api.get('/messages', (req, res) => res.json(store.listMessages(Math.min(Number(req.query.limit) || 100, 500))));

  api.use((req, res) => res.status(404).json({ error: 'נתיב לא קיים' }));

  app.use('/api', api);

  // ---------- עמוד האישור של החייל (ציבורי, נפתח מהקישור בהודעה) ----------
  app.get('/c/:token', (req, res) => {
    res.set('Cache-Control', 'no-store').type('html').send(confirmationHtml(store.confirmationPage(req.params.token)));
  });
  app.post('/c/:token', (req, res) => {
    const page = store.confirmationPage(req.params.token);
    if (page) store.confirm(req.params.token);
    res.redirect(303, `/c/${encodeURIComponent(req.params.token)}`);
  });
  app.use(express.static(PUBLIC_DIR));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ValidationError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'גוף הבקשה אינו JSON תקין' });
    console.error(err);
    res.status(500).json({ error: 'שגיאת שרת' });
  });

  return app;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtIsrael = (s) => new Date(s.replace(' ', 'T') + 'Z').toLocaleString('he-IL', {
  timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

/** עמוד פשוט לטלפון, ללא JavaScript, שבו החייל מאשר את רשימת הציוד. */
function confirmationHtml(page) {
  let content;
  if (!page) {
    content = '<h1>הקישור אינו תקף</h1><p>יש לפנות למחסן הפלוגה.</p>';
  } else {
    const s = page.soldier;
    const list = page.equipment.length
      ? `<ul>${page.equipment.map((e) => `<li>${esc(e.item_name)}${e.serial ? ` <span class="ltr">(צ' ${esc(e.serial)})</span>` : ''}${e.quantity > 1 ? ` × ${e.quantity}` : ''}</li>`).join('')}</ul>`
      : '<p>אין ציוד בחתימתך כעת.</p>';
    const head = `<h1>שלום ${esc(s.first_name)} ${esc(s.last_name)}</h1><p class="muted">מ.א. ${esc(s.personal_number)}</p>`;
    if (page.state === 'confirmed') {
      content = `${head}<div class="ok">★ אישרת את קבלת הציוד<br><small>${esc(fmtIsrael(page.confirmed_at))}</small></div><h2>הציוד שבחתימתך</h2>${list}`;
    } else if (page.state === 'superseded') {
      content = `${head}<p class="warn">נשלחה אליך הודעה חדשה יותר. יש לאשר דרך הקישור שבהודעה האחרונה.</p>`;
    } else {
      content = `${head}<h2>הציוד שבחתימתך</h2>${list}
        <form method="post"><button type="submit">אני מאשר/ת שקיבלתי את הציוד</button></form>
        <p class="muted">במקרה של אי-התאמה אין לאשר, ויש לפנות למחסן הפלוגה.</p>`;
    }
  }
  return `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>אישור קבלת ציוד</title><style>
body{font-family:system-ui,Arial,sans-serif;background:#f4f5f0;color:#1f2a1f;margin:0;padding:20px}
main{max-width:480px;margin:0 auto;background:#fff;border:1px solid #d9ddd2;border-radius:10px;padding:20px}
h1{font-size:1.3rem;margin:0 0 4px}h2{font-size:1.05rem;margin:18px 0 8px}ul{padding-inline-start:20px;line-height:1.8}
.muted{color:#5d6b5d;font-size:.9rem}.ltr{direction:ltr;unicode-bidi:isolate}
button{width:100%;font:inherit;font-size:1.1rem;padding:14px;border:0;border-radius:8px;background:#4b5d3a;color:#fff;margin-top:12px}
.ok{background:#fff6cc;border:1px solid #e8c547;border-radius:8px;padding:14px;font-size:1.1rem;font-weight:600;text-align:center;margin-top:14px}
.warn{background:#efe8da;padding:12px;border-radius:8px}
</style></head><body><main><p class="muted">מחסן הפלוגה – אישור קבלת ציוד</p>${content}</main></body></html>`;
}
