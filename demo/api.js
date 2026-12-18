// "שרת" שרץ בתוך הדפדפן: אותם נתיבי API כמו server/app.js, מעל אותה לוגיקה (store / auth).
import { openDb } from '../server/db.js';
import { seedDatabase } from '../server/seed.js';
import { createStore, createAudit, buildEquipmentMessage, buildLossMessage, buildSummonMessage, buildRefillMessage, buildRefillUpdateMessage, buildRefillShipMessage, buildPaymentMessage, noPhoneMessage, israelStamp, GUARDIAN_ROLE } from '../server/store.js';
import { createAuth } from '../server/auth.js';
import { ValidationError } from '../server/validate.js';
import { whatsappLink } from '../server/notify.js';

// בתצוגות (מנהל / משתמש) הנתונים נשמרים בנפרד מהמערכת, וכל תצוגה מחוברת כמשתמש אחר
const PREVIEW = globalThis.MAFLAG_PREVIEW;
const TOKEN_KEY = PREVIEW ? `maflag-preview-session-${PREVIEW}` : 'maflag-demo-session';
const DB_KEY = PREVIEW ? 'maflag-preview-db-v1' : 'maflag-demo-db-v8'; // גרסה חדשה של נתוני הדוגמה: יום גיוס ויום שחרור
const storage = (() => { try { localStorage.setItem('__t', '1'); localStorage.removeItem('__t'); return localStorage; } catch { return null; } })();
const memory = {};
const getItem = (k) => (storage ? storage.getItem(k) : memory[k] ?? null);
const setItem = (k, v) => { try { storage ? storage.setItem(k, v) : (memory[k] = v); } catch { memory[k] = v; } };
const removeItem = (k) => { try { storage?.removeItem(k); } catch { /* ignore */ } delete memory[k]; };

/** הצופה בגרסת "תצוגה בלבד": רואה הכל, לא יכול לשנות דבר. */
export const VIEWER = { id: 0, username: 'viewer', display_name: 'תצוגה בלבד', role: 'viewer', active: 1, pending: 0 };
export const READ_ONLY_ERROR = 'זוהי גרסת תצוגה בלבד – אין אפשרות לשנות נתונים';

export function createDemoApi({ confirmBase, shared = false, persistLocal = true, confirmLinks = !shared, readOnly = false }) {
  // קישור אישור לחייל: בהדגמה – נפתח מעל המערכת; באתר העצמאי – כתובת האתר עם #/c/<token>
  const confirmPrefix = shared ? `${confirmBase}#/c/` : `${confirmBase}/c/`;
  const db = openDb(':memory:');
  seedDatabase(db);
  const store = createStore(db);
  const auth = createAuth(db, createAudit(db));

  function persist() {
    if (!persistLocal) return;
    try {
      const bytes = globalThis.__DEMO_DB.export();
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      setItem(DB_KEY, btoa(bin));
    } catch { /* אם האחסון מלא או חסום, ההדגמה ממשיכה לעבוד בזיכרון */ }
  }

  function notify(actor, soldierId, type, result) {
    const soldier = store.getSoldier(soldierId);
    if (!soldier.phone) return noPhoneMessage(soldier, buildEquipmentMessage(soldier, { type, lines: result.lines }, soldier.equipment, null, { replyConfirm: !confirmLinks, sender: actor?.display_name }));
    // בגרסה המשותפת אין קישור אישור: החייל משיב "מאשר" בוואטסאפ והמשתמש מסמן זאת במערכת
    const confirmUrl = confirmLinks && type !== 'return' && soldier.pending_token ? `${confirmPrefix}${soldier.pending_token}` : null;
    const body = buildEquipmentMessage(soldier, { type, lines: result.lines }, soldier.equipment, confirmUrl, { replyConfirm: !confirmLinks, sender: actor?.display_name });
    const message = store.logMessage(actor, {
      soldier_id: soldierId, transaction_id: result.transaction_id, phone: soldier.phone, body,
      channel: 'simulated', status: 'simulated',
    });
    return { ...message, confirm_url: confirmUrl, whatsapp_url: shared ? whatsappLink(soldier.phone, body) : '#' };
  }

  const routes = [];
  const add = (method, pattern, handler, { open = false, admin = false } = {}) =>
    routes.push({ method, re: new RegExp('^' + pattern.replace(/:id/g, '(\\d+)') + '$'), handler, open, admin });

  add('GET', '/auth/status', (ctx) => ({ needs_setup: !auth.hasUsers(), user: ctx.user,
    pending_registrations: ctx.user?.role === 'admin' ? auth.pendingCount() : undefined }), { open: true });
  add('POST', '/auth/register', (ctx, b) => [201, { user: auth.register(b) }], { open: true });
  add('POST', '/auth/setup', (ctx, b) => { auth.setupAdmin(b); const r = auth.login(b.username, b.password); setItem(TOKEN_KEY, r.token); return [201, { user: r.user }]; }, { open: true });
  add('POST', '/auth/login', (ctx, b) => { const r = auth.login(b.username, b.password); setItem(TOKEN_KEY, r.token); return { user: r.user }; }, { open: true });
  add('POST', '/auth/logout', (ctx) => { auth.logout(ctx.token); removeItem(TOKEN_KEY); return [204, null]; }, { open: true });
  add('POST', '/auth/password', (ctx, b) => { auth.changeOwnPassword(ctx.user, b.current_password, b.new_password); return [204, null]; });

  add('GET', '/users', () => auth.listUsers(), { admin: true });
  add('POST', '/users', (ctx, b) => [201, auth.createUser(ctx.user, b)], { admin: true });
  add('PUT', '/users/:id', (ctx, b, id) => auth.updateUser(ctx.user, id, b), { admin: true });
  add('POST', '/users/:id/approve', (ctx, b, id) => auth.approveUser(ctx.user, id), { admin: true });
  add('DELETE', '/users/:id', (ctx, b, id) => { auth.rejectUser(ctx.user, id); return [204, null]; }, { admin: true });
  add('GET', '/audit', (ctx, b, _, qs) => {
    const userId = qs.get('user_id') === 'none' ? 'none' : Number(qs.get('user_id')) || undefined;
    return store.listAudit({
      limit: Math.min(Number(qs.get('limit')) || 200, 1000), userId,
      category: qs.get('category'), from: qs.get('from'), to: qs.get('to'), text: qs.get('q'),
    });
  });
  add('GET', '/schedule', () => store.getSchedule());
  add('GET', '/kit', () => store.getKit());
  add('PUT', '/kit', (ctx, b) => store.setKit(ctx.user, b));
  add('PUT', '/schedule', (ctx, b) => store.setSchedule(ctx.user, b), { admin: true });
  add('POST', '/broadcast', (ctx, b) => {
    const { text, scope, recipients, missing_phone } = store.broadcastRecipients(b, ctx.user);
    const results = recipients.map((r) => ({ ...r, status: 'simulated' }));
    const messages = store.logBroadcast(ctx.user, { text, scope, results, channel: 'simulated' });
    return [201, { scope, channel: 'simulated', count: results.length, missing_phone, sent: 0, failed: 0,
      messages: messages.map((m, k) => ({ ...m, soldier_name: `${results[k].soldier.first_name} ${results[k].soldier.last_name}`,
        platoon_name: results[k].soldier.platoon_name, whatsapp_url: shared ? whatsappLink(m.phone, m.body) : '#' })) }];
  });
  add('GET', '/alerts/status', (ctx) => store.alertStatus(ctx.user.id));
  add('GET', '/alerts', (ctx) => store.listAlerts(ctx.user.id));
  add('POST', '/alerts/seen', (ctx) => { store.markAlertsSeen(ctx.user.id); return [204, null]; });
  add('GET', '/audit/summary', () => store.auditSummary());

  add('GET', '/summary', () => ({ ...store.summary(), message_channel: 'simulated' }));
  add('GET', '/platoons', () => store.listPlatoons());
  add('GET', '/platoons/:id', (ctx, b, id) => store.getPlatoon(id));
  add('GET', '/platoons/:id/report', (ctx, b, id) => store.platoonReport(id));
  add('GET', '/soldiers', (ctx, b, _, qs) => store.searchSoldiers(qs.get('q') ?? ''));
  add('POST', '/soldiers', (ctx, b) => [201, store.createSoldier(ctx.user, b)]);
  add('POST', '/soldiers/import', (ctx, b) => store.importSoldiers(ctx.user, b), { admin: true });
  add('GET', '/soldiers/:id', (ctx, b, id) => store.getSoldier(id));
  add('PUT', '/soldiers/:id', (ctx, b, id) => store.updateSoldier(ctx.user, id, b));
  add('DELETE', '/soldiers/:id', (ctx, b, id) => { store.deleteSoldier(ctx.user, id); return [204, null]; });
  add('POST', '/soldiers/:id/sign', (ctx, b, id) => {
    const result = store.sign(ctx.user, id, b.lines, b.note);
    return [201, { ...result, message: notify(ctx.user, id, 'sign', result), soldier: store.getSoldier(id) }];
  });
  add('POST', '/soldiers/:id/return', (ctx, b, id) => {
    const result = store.returnItems(ctx.user, id, b.lines, b.note);
    return [201, { ...result, message: notify(ctx.user, id, 'return', result), soldier: store.getSoldier(id) }];
  });
  add('POST', '/soldiers/:id/transfer', (ctx, b, id) => {
    const result = store.transferAssignments(ctx.user, id, b.to_soldier_id, b.lines, b.note);
    return [201, { ...result, from_message: notify(ctx.user, id, 'return', result.returned),
      to_message: notify(ctx.user, result.to_soldier_id, 'sign', result.signed),
      soldier: store.getSoldier(id), to_soldier: store.getSoldier(result.to_soldier_id) }];
  });
  add('POST', '/soldiers/:id/lost', (ctx, b, id) => {
    const result = store.reportLoss(ctx.user, id, b.lines, b.note);
    const soldier = store.getSoldier(id);
    const platoon = store.getPlatoon(soldier.platoon_id);
    const c = platoon.commander;
    const body = buildLossMessage(soldier, platoon.name, result.lines, result.note,
      { reporter: ctx.user.display_name, commander: c, when: israelStamp() });
    let message;
    if (!c) message = { status: 'no_commander', phone: null, body };
    else if (!c.phone) message = { ...noPhoneMessage(c, body), status: 'no_phone' };
    else {
      const m = store.logMessage(ctx.user, { soldier_id: c.id, transaction_id: null, phone: c.phone, body, channel: 'simulated', status: 'simulated' });
      message = { ...m, whatsapp_url: shared ? whatsappLink(c.phone, body) : '#' };
    }
    return [201, { ...result, commander: c, message, soldier: store.getSoldier(id) }];
  });
  add('POST', '/platoons/:id/kits', (ctx, b, id) => [201, store.createPlatoonKit(ctx.user, id, b ?? {})]);
  add('PUT', '/kits/:id', (ctx, b, id) => store.updatePlatoonKit(ctx.user, id, b ?? {}));
  add('DELETE', '/kits/:id', (ctx, b, id) => { store.deletePlatoonKit(ctx.user, id); return [204, null]; });
  add('GET', '/wear', (ctx, b, id, query) => ({ items: store.listWear({ all: query?.get?.('all') === '1' }), summary: store.wearSummary() }));
  add('POST', '/items/:id/wear', (ctx, b, id) => [201, store.reportWear(ctx.user, id, b ?? {})]);
  add('POST', '/wear/:id/sent', (ctx, b, id) => store.markWearSent(ctx.user, id, b ?? {}));
  add('POST', '/wear/:id/replaced', (ctx, b, id) => store.markWearReplaced(ctx.user, id, b ?? {}));
  add('POST', '/wear/:id/written-off', (ctx, b, id) => store.writeOffWear(ctx.user, id, b ?? {}));
  add('GET', '/losses/:id/report', (ctx, b, id) => store.lossReport(id));
  add('PUT', '/losses/:id', (ctx, b, id) => store.setLossJudged(ctx.user, id, b.judged, b.password));
  add('POST', '/losses/:id/received', (ctx, b, id) => store.markLossReceived(ctx.user, id, b ?? {}));
  add('POST', '/losses/:id/unreceive', (ctx, b, id) => store.unmarkLossReceived(ctx.user, id, b?.password));
  add('POST', '/losses/:id/found', (ctx, b, id) => store.cancelLoss(ctx.user, id));
  add('PUT', '/platoons/:id/commander', (ctx, b, id) => store.setCommander(ctx.user, id, b.soldier_id));
  add('POST', '/soldiers/:id/summon', (ctx, b, id) => {
    const soldier = store.getSoldier(id);
    if (soldier.role === GUARDIAN_ROLE) return [400, { error: 'לא ניתן לזמן מלאך שומר' }];
    const body = buildSummonMessage(soldier, { sender: ctx.user?.display_name });
    let message;
    if (!soldier.phone) message = noPhoneMessage(soldier, body);
    else {
      const m = store.logMessage(ctx.user, { soldier_id: id, transaction_id: null, phone: soldier.phone, body, channel: 'simulated', status: 'simulated', quiet: true });
      message = { ...m, whatsapp_url: shared ? whatsappLink(soldier.phone, body) : '#' };
    }
    store.auditSummon(ctx.user, id, message.status);
    return [201, { message }];
  });
  // ---------- מלא מחדש ----------
  const refillPrefix = shared ? `${confirmBase}#/r/` : `${confirmBase}/r/`;
  const refillUrl = (r) => (confirmLinks ? `${refillPrefix}${r.token}` : null);
  const sendToSoldier = (ctx, soldier, body) => {
    if (!soldier.phone) return noPhoneMessage(soldier, body);
    const m = store.logMessage(ctx.user, { soldier_id: soldier.id, transaction_id: null, phone: soldier.phone, body, channel: 'simulated', status: 'simulated', quiet: true });
    return { ...m, whatsapp_url: shared ? whatsappLink(soldier.phone, body) : '#' };
  };
  add('POST', '/platoons/:id/refill', (ctx, b, id) => {
    const { request, soldier } = store.createRefill(ctx.user, id, b ?? {});
    const message = sendToSoldier(ctx, soldier, buildRefillMessage(soldier, request.platoon_name, refillUrl(request), { sender: ctx.user?.display_name }));
    return [201, { request, message: { ...message, refill_url: refillUrl(request) } }];
  });
  add('POST', '/refills/:id/message', (ctx, b, id) => {
    const request = store.getRefill(id);
    if (!request.soldier_id) return [400, { error: 'החייל שקיבל את הבקשה כבר לא במערכת' }];
    const soldier = store.getSoldier(request.soldier_id);
    const kind = request.answered_at ? 'update' : 'request';
    const body = kind === 'update' ? buildRefillUpdateMessage(request, refillUrl(request), { sender: ctx.user?.display_name, payee: store.getBitPayee() })
      : buildRefillMessage(soldier, request.platoon_name, refillUrl(request), { sender: ctx.user?.display_name });
    const message = sendToSoldier(ctx, soldier, body);
    store.logRefillMessage(ctx.user, request.id, kind, message.status);
    return [201, { message: { ...message, refill_url: refillUrl(request) } }];
  });
  add('POST', '/refills/:id/ship', (ctx, b, id) => {
    const { request, shipment } = store.shipRefill(ctx.user, id);
    const soldier = request.soldier_id ? store.getSoldier(request.soldier_id) : null;
    const message = soldier ? sendToSoldier(ctx, soldier, buildRefillShipMessage(request, shipment, refillUrl(request), { sender: ctx.user?.display_name })) : null;
    return [201, { request, shipment, message: message ? { ...message, refill_url: refillUrl(request) } : null }];
  });
  add('POST', '/refill-shipments/:id/resend', (ctx, b, id) => {
    const { request, shipment } = store.resendShipment(ctx.user, id);
    if (!request.soldier_id) return [400, { error: 'החייל שקיבל את הבקשה כבר לא במערכת' }];
    const soldier = store.getSoldier(request.soldier_id);
    const message = sendToSoldier(ctx, soldier, buildRefillShipMessage(request, shipment, refillUrl(request), { sender: ctx.user?.display_name }));
    return [201, { request, shipment, message: { ...message, refill_url: refillUrl(request) } }];
  });
  add('GET', '/refills', (ctx, b, id, qs) => store.listRefills({ open: qs.get('open') === '1' }));
  add('GET', '/refills/:id', (ctx, b, id) => store.getRefill(id));
  add('POST', '/refills/:id/answer', (ctx, b, id) => store.answerRefill(ctx.user, id, b?.text, b?.kind));
  add('POST', '/refills/:id/decide-all', (ctx, b, id) => store.decideAllRefill(ctx.user, id, b?.decision));
  add('POST', '/refills/:id/delete', (ctx, b, id) => store.deleteRefill(ctx.user, id, b?.password));
  add('POST', '/refills/:id/close', (ctx, b, id) => store.closeRefill(ctx.user, id));
  add('PUT', '/refill-lines/:id', (ctx, b, id) => store.updateRefillLine(ctx.user, id, b ?? {}));
  add('DELETE', '/refill-lines/:id', (ctx, b, id) => store.deleteRefillLine(ctx.user, id));
  // ---------- דרישות תשלום (ביט) ----------
  const sendPaymentMessage = (ctx, soldierId) => {
    const soldier = store.getSoldier(soldierId);
    const open = soldier.payments.filter((p) => p.status === 'open');
    if (!open.length) throw new ValidationError('אין לחייל דרישות תשלום פתוחות');
    const message = sendToSoldier(ctx, soldier, buildPaymentMessage(soldier, open, store.getBitPayee(), { sender: ctx.user?.display_name }));
    store.logPaymentMessage(ctx.user, soldier.id, open, message.status);
    return message;
  };
  add('GET', '/bit-payee', () => store.getBitPayee());
  add('PUT', '/bit-payee', (ctx, b) => store.setBitPayee(ctx.user, b ?? {}), { admin: true });
  add('GET', '/payments', (ctx, b, id, qs) => store.listPayments({ open: qs.get('open') === '1', stage: qs.get('stage') }));
  add('POST', '/refill-lines/:id/payment', (ctx, b, id) => {
    const out = store.createPayment(ctx.user, id, b ?? {});
    const message = b?.notify ? sendPaymentMessage(ctx, out.soldier.id) : null;
    return [201, { request: out.request, payment: out.payment, message }];
  });
  add('POST', '/payments/:id/paid', (ctx, b, id) => store.setPaymentPaid(ctx.user, id, b?.paid !== false));
  add('POST', '/payments/:id/purchased', (ctx, b, id) => store.setPaymentStage(ctx.user, id, 'purchased', b?.on !== false));
  add('POST', '/payments/:id/delivered', (ctx, b, id) => store.setPaymentStage(ctx.user, id, 'delivered', b?.on !== false));
  add('POST', '/payments/:id/cancel', (ctx, b, id) => store.cancelPayment(ctx.user, id));
  add('POST', '/soldiers/:id/payment-message', (ctx, b, id) => [201, { message: sendPaymentMessage(ctx, id) }]);
  add('POST', '/soldiers/:id/confirm', (ctx, b, id) => store.confirmByReply(ctx.user, id));
  add('POST', '/soldiers/:id/notify', (ctx, b, id) => [201, { message: notify(ctx.user, id, 'status', { transaction_id: null, lines: [] }) }]);

  add('GET', '/items', () => store.listItems());
  add('POST', '/items', (ctx, b) => [201, store.createItem(ctx.user, b)]);
  add('GET', '/items/:id', (ctx, b, id) => store.getItem(id));
  add('GET', '/items/:id/available-serials', (ctx, b, id) => store.availableSerials(id));
  add('DELETE', '/items/:id', (ctx, b, id) => { store.deleteItem(ctx.user, id, b?.reason); return [204, null]; });
  add('PUT', '/items/:id', (ctx, b, id) => store.updateItem(ctx.user, id, b ?? {}));
  add('POST', '/items/category', (ctx, b) => store.setItemsCategory(ctx.user, b?.ids, b?.category));
  add('POST', '/categories/rename', (ctx, b) => store.renameCategory(ctx.user, b?.from, b?.to));
  add('POST', '/items/:id/stock', (ctx, b, id) => store.adjustStock(ctx.user, id, b));
  add('GET', '/transactions', (ctx, b, _, qs) => store.listTransactions(Math.min(Number(qs.get('limit')) || 100, 500)));
  add('GET', '/messages', (ctx, b, _, qs) => store.listMessages(Math.min(Number(qs.get('limit')) || 100, 500)));

  /** מטפל בבקשה בדיוק כמו השרת: מחזיר [status, data]. */
  function handle(method, url, body) {
    const [path, query = ''] = url.split('?');
    const qs = new URLSearchParams(query);
    if (readOnly && method !== 'GET') return [403, { error: READ_ONLY_ERROR }];
    const token = readOnly ? null : getItem(TOKEN_KEY);
    const user = readOnly ? VIEWER : auth.userForToken(token);
    for (const r of routes) {
      const m = r.method === method && path.match(r.re);
      if (!m) continue;
      if (!r.open && !user) return [401, { error: 'נדרשת התחברות' }];
      if (r.admin && user.role !== 'admin') return [403, { error: 'פעולה זו מותרת למנהל המרכזי בלבד' }];
      try {
        const out = r.handler({ user, token }, body ?? {}, m[1] ? Number(m[1]) : undefined, qs);
        if (method !== 'GET') persist();
        return Array.isArray(out) && out.length === 2 && typeof out[0] === 'number' ? out : [200, out];
      } catch (err) {
        if (err instanceof ValidationError) return [err.status, { error: err.message }];
        console.error(err);
        return [500, { error: 'שגיאה' }];
      }
    }
    return [404, { error: 'נתיב לא קיים' }];
  }

  return {
    handle,
    confirmationPage: (t) => store.confirmationPage(t),
    confirm: (t) => { const r = store.confirm(t); persist(); return r; },
    refillPage: (t) => store.refillPage(t),
    submitRefill: (t, text, kind) => { const r = store.submitRefill(t, text, kind); persist(); return r; },
    refillPaid: (t, paymentId) => { const r = store.sergeantConfirmPaid(t, paymentId); persist(); return r; },
    refillArrived: (t, shipmentId) => { const r = store.sergeantConfirmArrived(t, shipmentId); persist(); return r; },
  };
}

export function loadSavedDb() {
  const saved = getItem(DB_KEY);
  if (!saved) return null;
  const bin = atob(saved);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function resetDemo() {
  removeItem(DB_KEY);
  removeItem(TOKEN_KEY);
}
