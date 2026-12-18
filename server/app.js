import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore, createAudit, buildEquipmentMessage, buildLossMessage, buildSummonMessage, buildRefillMessage, buildRefillUpdateMessage, buildRefillShipMessage, buildPaymentMessage, noPhoneMessage, israelStamp, GUARDIAN_ROLE } from './store.js';
import { createAuth, parseCookies, SESSION_COOKIE } from './auth.js';
import { whatsappLink } from './notify.js';
import { ValidationError } from './validate.js';
import { confirmationHtml } from './confirm-page.js';
import { refillHtml } from './refill-page.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp({ db, notifier, secureCookies = false, publicUrl = '', trustProxy = false }) {
  const store = createStore(db);
  const auth = createAuth(db, createAudit(db));
  const app = express();
  app.disable('x-powered-by');
  // מאחורי שרת ביניים של שירות אירוח (Railway, Render וכו'): הכתובת והפרוטוקול האמיתיים מגיעים בכותרות X-Forwarded-*
  if (trustProxy) app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    next();
  });

  const setSession = (res, token, maxAge) => res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'strict', secure: secureCookies || (trustProxy && res.req.secure), maxAge, path: '/',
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
    if (!soldier.phone) return noPhoneMessage(soldier, buildEquipmentMessage(soldier, { type, lines: result.lines }, soldier.equipment, null, { sender: actor?.display_name }));
    // בזיכוי נשלחת הודעה לידיעה בלבד, בלי קישור אישור
    const confirmUrl = type !== 'return' && soldier.pending_token ? `${baseUrl(req)}/c/${soldier.pending_token}` : null;
    const body = buildEquipmentMessage(soldier, { type, lines: result.lines }, soldier.equipment, confirmUrl, { sender: actor?.display_name });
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
    res.json({ needs_setup: !auth.hasUsers(), user, pending_registrations: user?.role === 'admin' ? auth.pendingCount() : undefined });
  });

  // הרשמה עצמית: נכנסת לתור אישור של המנהל המרכזי
  api.post('/auth/register', (req, res) => res.status(201).json({ user: auth.register(req.body) }));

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
  api.post('/users/:id/approve', adminOnly, (req, res) => res.json(auth.approveUser(req.user, id(req))));
  api.delete('/users/:id', adminOnly, (req, res) => { auth.rejectUser(req.user, id(req)); res.status(204).end(); });
  api.get('/audit', (req, res) => {
    // כל המשתמשים רואים את הפעולות של כולם, ויכולים לסנן לפי משתמש.
    const userId = req.query.user_id === 'none' ? 'none' : Number(req.query.user_id) || undefined;
    res.json(store.listAudit({
      limit: Math.min(Number(req.query.limit) || 200, 1000), userId,
      category: req.query.category, from: req.query.from, to: req.query.to, text: req.query.q,
    }));
  });
  api.get('/schedule', (req, res) => res.json(store.getSchedule()));
  api.get('/kit', (req, res) => res.json(store.getKit()));
  api.put('/kit', (req, res) => res.json(store.setKit(req.user, req.body)));
  api.put('/schedule', adminOnly, (req, res) => res.json(store.setSchedule(req.user, req.body)));

  // הודעה כללית לחיילים (כל משתמש מורשה). נשלחת לכל חייל בנפרד, עם שמו.
  // הודעה לכל הקליינטים: כל משתמש מורשה (נשלחת מהוואטסאפ שלו)
  api.post('/broadcast', async (req, res) => {
    const { text, scope, recipients, missing_phone } = store.broadcastRecipients(req.body, req.user);
    const results = new Array(recipients.length);
    let next = 0;
    const worker = async () => {
      while (next < recipients.length) {
        const k = next++;
        const r = recipients[k];
        let outcome;
        try { outcome = await notifier.send(r.soldier.phone, r.body); } catch (err) { outcome = { status: 'failed', error: String(err.message || err) }; }
        results[k] = { ...r, ...outcome };
      }
    };
    await Promise.all(Array.from({ length: Math.min(5, recipients.length) }, worker));
    const messages = store.logBroadcast(req.user, { text, scope, results, channel: notifier.channel });
    res.status(201).json({
      scope, channel: notifier.channel, count: results.length, missing_phone,
      sent: results.filter((r) => r.status === 'sent').length,
      failed: results.filter((r) => r.status === 'failed').length,
      messages: messages.map((m, k) => ({
        ...m, soldier_name: `${results[k].soldier.first_name} ${results[k].soldier.last_name}`,
        platoon_name: results[k].soldier.platoon_name, whatsapp_url: whatsappLink(m.phone, m.body),
      })),
    });
  });

  api.get('/alerts/status', (req, res) => res.json(store.alertStatus(req.user.id)));
  api.get('/alerts', (req, res) => res.json(store.listAlerts(req.user.id)));
  api.post('/alerts/seen', (req, res) => { store.markAlertsSeen(req.user.id); res.status(204).end(); });
  api.get('/audit/summary', (req, res) => res.json(store.auditSummary()));

  api.get('/summary', (req, res) => res.json({ ...store.summary(), message_channel: notifier.channel }));

  api.get('/platoons', (req, res) => res.json(store.listPlatoons()));
  api.get('/platoons/:id', (req, res) => res.json(store.getPlatoon(id(req))));
  api.get('/platoons/:id/report', (req, res) => res.json(store.platoonReport(id(req))));

  api.get('/soldiers', (req, res) => res.json(store.searchSoldiers(req.query.q ?? '')));
  api.post('/soldiers', (req, res) => res.status(201).json(store.createSoldier(req.user, req.body)));
  api.post('/soldiers/import', adminOnly, (req, res) => res.json(store.importSoldiers(req.user, req.body)));
  api.get('/soldiers/:id', (req, res) => res.json(store.getSoldier(id(req))));
  api.put('/soldiers/:id', (req, res) => res.json(store.updateSoldier(req.user, id(req), req.body)));
  api.delete('/soldiers/:id', (req, res) => { store.deleteSoldier(req.user, id(req)); res.status(204).end(); });

  // אובדן ציוד: סימון ציוד שאבד + הודעה אוטומטית למפקד המחלקה
  api.post('/soldiers/:id/lost', async (req, res) => {
    const soldierId = id(req);
    const result = store.reportLoss(req.user, soldierId, req.body.lines, req.body.note);
    const soldier = store.getSoldier(soldierId);
    const platoon = store.getPlatoon(soldier.platoon_id);
    const c = platoon.commander;
    const body = buildLossMessage(soldier, platoon.name, result.lines, result.note,
      { reporter: req.user.display_name, commander: c, when: israelStamp() });
    let message;
    if (!c) message = { status: 'no_commander', phone: null, body };
    else if (!c.phone) message = { ...noPhoneMessage(c, body), status: 'no_phone' };
    else {
      let outcome;
      try { outcome = await notifier.send(c.phone, body); } catch (err) { outcome = { status: 'failed', error: String(err.message || err) }; }
      const m = store.logMessage(req.user, { soldier_id: c.id, transaction_id: null, phone: c.phone, body,
        channel: notifier.channel, status: outcome.status, error: outcome.error });
      message = { ...m, whatsapp_url: whatsappLink(c.phone, body) };
    }
    res.status(201).json({ ...result, commander: c, message, soldier: store.getSoldier(soldierId) });
  });
  api.post('/platoons/:id/kits', (req, res) => res.status(201).json(store.createPlatoonKit(req.user, id(req), req.body ?? {})));
  api.put('/kits/:id', (req, res) => res.json(store.updatePlatoonKit(req.user, id(req), req.body ?? {})));
  api.delete('/kits/:id', (req, res) => { store.deletePlatoonKit(req.user, id(req)); res.status(204).end(); });
  // בלאי
  api.get('/wear', (req, res) => res.json({ items: store.listWear({ all: req.query.all === '1' }), summary: store.wearSummary() }));
  api.post('/items/:id/wear', (req, res) => res.status(201).json(store.reportWear(req.user, id(req), req.body ?? {})));
  api.post('/wear/:id/sent', (req, res) => res.json(store.markWearSent(req.user, id(req), req.body ?? {})));
  api.post('/wear/:id/replaced', (req, res) => res.json(store.markWearReplaced(req.user, id(req), req.body ?? {})));
  api.post('/wear/:id/written-off', (req, res) => res.json(store.writeOffWear(req.user, id(req), req.body ?? {})));
  api.get('/losses/:id/report', (req, res) => res.json(store.lossReport(id(req))));
  api.put('/losses/:id', (req, res) => res.json(store.setLossJudged(req.user, id(req), req.body.judged, req.body.password)));
  api.post('/losses/:id/received', (req, res) => res.json(store.markLossReceived(req.user, id(req), req.body ?? {})));
  api.post('/losses/:id/unreceive', (req, res) => res.json(store.unmarkLossReceived(req.user, id(req), req.body?.password)));
  api.post('/losses/:id/found', (req, res) => res.json(store.cancelLoss(req.user, id(req))));
  api.put('/platoons/:id/commander', (req, res) => res.json(store.setCommander(req.user, id(req), req.body.soldier_id)));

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

  // החלפת חתימות – זיכוי מהחייל המוסר (הודעת זיכוי) והחתמה על המקבל (הודעת חתימה רגילה)
  api.post('/soldiers/:id/transfer', async (req, res) => {
    const fromId = id(req);
    const result = store.transferAssignments(req.user, fromId, req.body.to_soldier_id, req.body.lines, req.body.note);
    const from_message = await notifySoldier(req, fromId, 'return', result.returned);
    const to_message = await notifySoldier(req, result.to_soldier_id, 'sign', result.signed);
    res.status(201).json({ ...result, from_message, to_message,
      soldier: store.getSoldier(fromId), to_soldier: store.getSoldier(result.to_soldier_id) });
  });

  api.get('/items', (req, res) => res.json(store.listItems()));
  api.post('/items', (req, res) => res.status(201).json(store.createItem(req.user, req.body)));
  api.get('/items/:id', (req, res) => res.json(store.getItem(id(req))));
  api.get('/items/:id/available-serials', (req, res) => res.json(store.availableSerials(id(req))));
  api.delete('/items/:id', (req, res) => { store.deleteItem(req.user, id(req), req.body?.reason); res.status(204).end(); });
  api.post('/items/category', (req, res) => res.json(store.setItemsCategory(req.user, req.body?.ids, req.body?.category)));
  api.post('/categories/rename', (req, res) => res.json(store.renameCategory(req.user, req.body?.from, req.body?.to)));
  api.put('/items/:id', (req, res) => res.json(store.updateItem(req.user, id(req), req.body ?? {})));
  api.post('/items/:id/stock', (req, res) => res.json(store.adjustStock(req.user, id(req), req.body)));

  api.get('/transactions', (req, res) => res.json(store.listTransactions(Math.min(Number(req.query.limit) || 100, 500))));
  api.post('/soldiers/:id/notify', async (req, res) => {
    const soldierId = id(req);
    const message = await notifySoldier(req, soldierId, 'status', { transaction_id: null, lines: [] });
    res.status(201).json({ message });
  });
  // זימון החייל להגיע לחתום על ציוד – הודעת וואטסאפ / SMS
  api.post('/soldiers/:id/summon', async (req, res) => {
    const soldierId = id(req);
    const soldier = store.getSoldier(soldierId);
    if (soldier.role === GUARDIAN_ROLE) return res.status(400).json({ error: 'לא ניתן לזמן מלאך שומר' });
    const body = buildSummonMessage(soldier, { sender: req.user?.display_name });
    let message;
    if (!soldier.phone) message = noPhoneMessage(soldier, body);
    else {
      let outcome;
      try { outcome = await notifier.send(soldier.phone, body); } catch (err) { outcome = { status: 'failed', error: String(err.message || err) }; }
      const m = store.logMessage(req.user, { soldier_id: soldierId, transaction_id: null, phone: soldier.phone, body,
        channel: notifier.channel, status: outcome.status, error: outcome.error, quiet: true });
      message = { ...m, whatsapp_url: whatsappLink(soldier.phone, body) };
    }
    store.auditSummon(req.user, soldierId, message.status);
    res.status(201).json({ message });
  });
  // ---------- מלא מחדש ----------
  /** שליחת הודעה לסמל (וואטסאפ / SMS), כמו בזימון לחתימה. */
  async function sendToSoldier(req, soldier, body) {
    if (!soldier.phone) return noPhoneMessage(soldier, body);
    let outcome;
    try { outcome = await notifier.send(soldier.phone, body); } catch (err) { outcome = { status: 'failed', error: String(err.message || err) }; }
    const m = store.logMessage(req.user, { soldier_id: soldier.id, transaction_id: null, phone: soldier.phone, body,
      channel: notifier.channel, status: outcome.status, error: outcome.error, quiet: true });
    return { ...m, whatsapp_url: whatsappLink(soldier.phone, body) };
  }
  const refillUrl = (req, r) => `${baseUrl(req)}/r/${r.token}`;
  api.post('/platoons/:id/refill', async (req, res) => {
    const { request, soldier } = store.createRefill(req.user, id(req), req.body ?? {});
    const message = await sendToSoldier(req, soldier, buildRefillMessage(soldier, request.platoon_name, refillUrl(req, request), { sender: req.user?.display_name }));
    res.status(201).json({ request, message: { ...message, refill_url: refillUrl(req, request) } });
  });
  api.post('/refills/:id/message', async (req, res) => {
    const request = store.getRefill(id(req));
    if (!request.soldier_id) return res.status(400).json({ error: 'החייל שקיבל את הבקשה כבר לא במערכת' });
    const soldier = store.getSoldier(request.soldier_id);
    const kind = request.answered_at ? 'update' : 'request';
    const body = kind === 'update' ? buildRefillUpdateMessage(request, refillUrl(req, request), { sender: req.user?.display_name, payee: store.getBitPayee() })
      : buildRefillMessage(soldier, request.platoon_name, refillUrl(req, request), { sender: req.user?.display_name });
    const message = await sendToSoldier(req, soldier, body);
    store.logRefillMessage(req.user, request.id, kind, message.status);
    res.status(201).json({ message: { ...message, refill_url: refillUrl(req, request) } });
  });
  // "בדרך אליך": הציוד יצא למחלקה – הודעה לסמל עם קישור לאישור הגעה
  api.post('/refills/:id/ship', async (req, res) => {
    const { request, shipment } = store.shipRefill(req.user, id(req));
    const soldier = request.soldier_id ? store.getSoldier(request.soldier_id) : null;
    const body = buildRefillShipMessage(request, shipment, refillUrl(req, request), { sender: req.user?.display_name });
    const message = soldier ? await sendToSoldier(req, soldier, body) : null;
    res.status(201).json({ request, shipment, message: message ? { ...message, refill_url: refillUrl(req, request) } : null });
  });
  api.post('/refill-shipments/:id/resend', async (req, res) => {
    const { request, shipment } = store.resendShipment(req.user, id(req));
    if (!request.soldier_id) return res.status(400).json({ error: 'החייל שקיבל את הבקשה כבר לא במערכת' });
    const soldier = store.getSoldier(request.soldier_id);
    const message = await sendToSoldier(req, soldier, buildRefillShipMessage(request, shipment, refillUrl(req, request), { sender: req.user?.display_name }));
    res.status(201).json({ request, shipment, message: { ...message, refill_url: refillUrl(req, request) } });
  });
  api.get('/refills', (req, res) => res.json(store.listRefills({ open: req.query.open === '1' })));
  api.get('/refills/:id', (req, res) => res.json(store.getRefill(id(req))));
  api.post('/refills/:id/answer', (req, res) => res.json(store.answerRefill(req.user, id(req), req.body?.text, req.body?.kind)));
  api.post('/refills/:id/decide-all', (req, res) => res.json(store.decideAllRefill(req.user, id(req), req.body?.decision)));
  api.post('/refills/:id/delete', (req, res) => res.json(store.deleteRefill(req.user, id(req), req.body?.password)));
  api.post('/refills/:id/close', (req, res) => res.json(store.closeRefill(req.user, id(req))));
  api.put('/refill-lines/:id', (req, res) => res.json(store.updateRefillLine(req.user, id(req), req.body ?? {})));
  api.delete('/refill-lines/:id', (req, res) => res.json(store.deleteRefillLine(req.user, id(req))));
  // ---------- דרישות תשלום (ביט) ----------
  /** הודעת תשלום לחייל עם כל הדרישות הפתוחות שלו. */
  async function sendPaymentMessage(req, soldierId) {
    const soldier = store.getSoldier(soldierId);
    const open = soldier.payments.filter((p) => p.status === 'open');
    if (!open.length) throw new ValidationError('אין לחייל דרישות תשלום פתוחות');
    const message = await sendToSoldier(req, soldier, buildPaymentMessage(soldier, open, store.getBitPayee(), { sender: req.user?.display_name }));
    store.logPaymentMessage(req.user, soldier.id, open, message.status);
    return message;
  }
  api.get('/bit-payee', (req, res) => res.json(store.getBitPayee()));
  api.put('/bit-payee', adminOnly, (req, res) => res.json(store.setBitPayee(req.user, req.body ?? {})));
  api.get('/payments', (req, res) => res.json(store.listPayments({ open: req.query.open === '1', stage: req.query.stage || null })));
  api.post('/refill-lines/:id/payment', async (req, res) => {
    const out = store.createPayment(req.user, id(req), req.body ?? {});
    const message = req.body?.notify ? await sendPaymentMessage(req, out.soldier.id) : null;
    res.status(201).json({ request: out.request, payment: out.payment, message });
  });
  api.post('/payments/:id/paid', (req, res) => res.json(store.setPaymentPaid(req.user, id(req), req.body?.paid !== false)));
  api.post('/payments/:id/purchased', (req, res) => res.json(store.setPaymentStage(req.user, id(req), 'purchased', req.body?.on !== false)));
  api.post('/payments/:id/delivered', (req, res) => res.json(store.setPaymentStage(req.user, id(req), 'delivered', req.body?.on !== false)));
  api.post('/payments/:id/cancel', (req, res) => res.json(store.cancelPayment(req.user, id(req))));
  api.post('/soldiers/:id/payment-message', async (req, res) => res.status(201).json({ message: await sendPaymentMessage(req, id(req)) }));
  api.post('/soldiers/:id/confirm', (req, res) => res.json(store.confirmByReply(req.user, id(req))));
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
  // ---------- "מלא מחדש": העמוד של סמל המחלקה (ציבורי, נפתח מהקישור בהודעה) ----------
  app.get('/r/:token', (req, res) => {
    res.set('Cache-Control', 'no-store').type('html').send(refillHtml(store.refillPage(req.params.token), { sent: req.query.sent === '1', paid: req.query.paid === '1', urgent: req.query.op === '1', arrived: req.query.arrived === '1' }));
  });
  app.post('/r/:token', express.urlencoded({ extended: false, limit: '32kb' }), (req, res) => {
    const paid = req.body?.paid;
    const arrived = req.body?.arrived;
    try {
      if (arrived) store.sergeantConfirmArrived(req.params.token, arrived);
      else if (paid) store.sergeantConfirmPaid(req.params.token, paid);
      else store.submitRefill(req.params.token, req.body?.text, req.body?.kind);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      return res.status(err.status).type('html').send(refillHtml(store.refillPage(req.params.token)).replace('</h1>', `</h1><p style="color:#b3261e">${String(err.message).replace(/</g, '&lt;')}</p>`));
    }
    res.redirect(303, `/r/${encodeURIComponent(req.params.token)}?${arrived ? 'arrived=1' : paid ? 'paid=1' : `sent=1${req.body?.kind === 'operational' ? '&op=1' : ''}`}`);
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

