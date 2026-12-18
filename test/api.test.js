import { israelLocalToDate } from '../public/calendar.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { seedDatabase } from '../server/seed.js';
import { createApp } from '../server/app.js';
import { isValidIsraeliId, normalizePhone } from '../server/validate.js';

let server, base, testDb;
const sent = [];
const notifier = { channel: 'sms', async send(phone, body) { sent.push({ phone, body }); return { status: 'sent' }; } };

// חלון הלוגיסטי של "מלא מחדש" (עד 16:00) – הבדיקות רצות בשעון קבוע של 10:00 בבוקר, לא בשעה האמיתית
const MORNING = israelLocalToDate(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }), '10:00').getTime();
before(async () => {
  globalThis.__maflagNow = MORNING;
  const db = openDb(':memory:');
  seedDatabase(db);
  testDb = db;
  server = createApp({ db, notifier }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

function client() {
  let cookie = '';
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = res.status === 204 ? null : await res.json();
    return { status: res.status, data };
  };
}

const admin = client();
const operator = client();
const stranger = client();

test('validation helpers', () => {
  assert.equal(isValidIsraeliId('000000018'), true);
  assert.equal(isValidIsraeliId('123456789'), false);
  assert.equal(normalizePhone('+972-52-123-4567'), '0521234567');
  assert.equal(normalizePhone('03-1234567'), null);
});

test('seed: 7 units with 10 soldiers each', async () => {
  await admin('/auth/setup', { method: 'POST', body: { username: 'admin', display_name: 'מנהל המחסן', password: 'admin-pass-1' } });
  const { data } = await admin('/platoons');
  assert.deepEqual(data.map((p) => p.name), ['חפ"ק', 'מפל"ג', 'רחפנים', 'פת"ן', 'מרגמות', 'גיל', 'צלפים']);
  assert.ok(data.every((p) => p.soldier_count === 10));
  assert.ok(data.every((p) => p.dedicated_items === 3), 'כל מחלקה מתחילה עם 3 פריטי ציוד מחלקתי');
  const items = (await admin('/items')).data;
  assert.equal(items.filter((i) => i.platoon_id).length, 21);
  assert.ok(items.filter((i) => !i.platoon_id).length > 0);
  const { data: p1 } = await admin('/platoons/1');
  for (const s of p1.soldiers) {
    assert.match(s.personal_number, /^\d{7}$/);
    assert.ok(isValidIsraeliId(s.id_number));
    assert.match(s.phone, /^05\d{8}$/);
  }
});

test('only one admin; access requires login; operators cannot manage users', async () => {
  const again = await stranger('/auth/setup', { method: 'POST', body: { username: 'evil', display_name: 'x', password: 'whatever1' } });
  assert.equal(again.status, 409);
  assert.equal((await stranger('/platoons')).status, 401);

  const created = await admin('/users', { method: 'POST', body: { username: 'david', display_name: 'רס"פ דוד', password: 'david-pass' } });
  assert.equal(created.status, 201);
  assert.equal((await operator('/auth/login', { method: 'POST', body: { username: 'david', password: 'wrong-pass' } })).status, 401);
  assert.equal((await operator('/auth/login', { method: 'POST', body: { username: 'david', password: 'david-pass' } })).status, 200);
  assert.equal((await operator('/users')).status, 403);
  assert.equal((await operator('/users', { method: 'POST', body: { username: 'x1', display_name: 'x', password: 'xxxxxxxx' } })).status, 403);
});

test('signing updates stock, sends full equipment list, and journals who signed and when', async () => {
  const before = (await operator('/items')).data;
  const rifle = before.find((i) => i.serialized);
  const helmet = before.find((i) => i.name === 'קסדה');
  const [serial] = (await operator(`/items/${rifle.id}/available-serials`)).data;

  sent.length = 0;
  const res = await operator('/soldiers/1/sign', {
    method: 'POST', body: { lines: [{ item_id: rifle.id, serial }, { item_id: helmet.id, quantity: 2 }] },
  });
  assert.equal(res.status, 201);
  assert.equal(res.data.message.status, 'sent');
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, new RegExp(serial));
  assert.match(sent[0].body, /כלל הציוד החתום עליך/);

  const after = (await operator('/items')).data;
  assert.equal(after.find((i) => i.id === rifle.id).available, rifle.available - 1);
  assert.equal(after.find((i) => i.id === helmet.id).available, helmet.available - 2);

  const soldier = (await operator('/soldiers/1')).data;
  const entry = soldier.journal.find((j) => j.action === 'sign');
  assert.equal(entry.user_name, 'רס"פ דוד');
  assert.match(entry.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/);

  // אותו נשק אינו יכול להיות חתום על שני חיילים
  const dup = await operator('/soldiers/2/sign', { method: 'POST', body: { lines: [{ item_id: rifle.id, serial }] } });
  assert.equal(dup.status, 409);
});

test('signing is all-or-nothing when stock is insufficient', async () => {
  const items = (await operator('/items')).data;
  const helmet = items.find((i) => i.name === 'קסדה');
  const stretcher = items.find((i) => i.name === 'אלונקה');
  const res = await operator('/soldiers/3/sign', {
    method: 'POST', body: { lines: [{ item_id: helmet.id, quantity: 1 }, { item_id: stretcher.id, quantity: stretcher.available + 1 }] },
  });
  assert.equal(res.status, 409);
  const again = (await operator('/items')).data.find((i) => i.id === helmet.id);
  assert.equal(again.available, helmet.available);
});

test('partial return restores stock and is journaled', async () => {
  const soldier = (await operator('/soldiers/1')).data;
  const helmet = soldier.equipment.find((e) => e.item_name === 'קסדה');
  const before = (await operator(`/items/${helmet.item_id}`)).data.available;
  const res = await operator('/soldiers/1/return', { method: 'POST', body: { lines: [{ assignment_id: helmet.assignment_id, quantity: 1 }] } });
  assert.equal(res.status, 201);
  assert.equal(res.data.soldier.equipment.find((e) => e.item_name === 'קסדה').quantity, 1);
  assert.equal((await operator(`/items/${helmet.item_id}`)).data.available, before + 1);
  assert.ok(res.data.soldier.journal.some((j) => j.action === 'return' && j.user_name === 'רס"פ דוד'));
});

test('soldier with equipment cannot be deleted; invalid soldier rejected', async () => {
  assert.equal((await operator('/soldiers/1', { method: 'DELETE' })).status, 409);
  const bad = await operator('/soldiers', { method: 'POST', body: { platoon_id: 1, first_name: 'א', last_name: 'ב', personal_number: '1234567', id_number: '123456789', phone: '0521234567' } });
  assert.equal(bad.status, 400);
});

test('admin sees everyone in audit; deactivated user loses access immediately', async () => {
  const audit = (await admin('/audit')).data;
  assert.ok(audit.some((a) => a.user_name === 'רס"פ דוד' && a.action === 'sign'));
  // כל המשתמשים רואים את הפעולות של כולם
  const seenByOperator = (await operator('/audit')).data;
  assert.ok(seenByOperator.some((a) => a.user_name === 'רס"פ דוד') && seenByOperator.some((a) => a.user_name !== 'רס"פ דוד'));

  const users = (await admin('/users')).data;
  const david = users.find((u) => u.username === 'david');
  await admin(`/users/${david.id}`, { method: 'PUT', body: { active: false } });
  assert.equal((await operator('/platoons')).status, 401);
  const adminRow = users.find((u) => u.role === 'admin');
  assert.equal((await admin(`/users/${adminRow.id}`, { method: 'PUT', body: { active: false } })).status, 409);
});

test('soldier confirms equipment via the link in the message; star status follows', async () => {
  await admin(`/users/${(await admin('/users')).data.find((u) => u.username === 'david').id}`, { method: 'PUT', body: { active: true } });
  await operator('/auth/login', { method: 'POST', body: { username: 'david', password: 'david-pass' } });
  const items = (await operator('/items')).data;
  const canteen = items.find((i) => i.name === 'מימייה');

  sent.length = 0;
  const first = await operator('/soldiers/5/sign', { method: 'POST', body: { lines: [{ item_id: canteen.id, quantity: 1 }] } });
  const url1 = sent[0].body.match(/http\S+\/c\/\S+/)[0];
  assert.equal(first.data.message.confirm_url, url1);
  assert.equal(first.data.soldier.confirm_status, 'pending');

  // חתימה נוספת לפני אישור: הקישור הקודם מוחלף בחדש
  sent.length = 0;
  await operator('/soldiers/5/sign', { method: 'POST', body: { lines: [{ item_id: canteen.id, quantity: 1 }] } });
  const url2 = sent[0].body.match(/http\S+\/c\/\S+/)[0];
  assert.notEqual(url1, url2);
  const pageOld = await (await fetch(url1)).text();
  assert.match(pageOld, /הודעה חדשה יותר/);

  const page = await (await fetch(url2)).text();
  assert.match(page, /מימייה/);
  assert.match(page, /אני מאשר/);

  // עמוד האישור ציבורי, אבל רק עם קישור תקף
  assert.match(await (await fetch(url2.replace(/\/c\/.*/, '/c/not-a-real-token'))).text(), /אינו תקף/);

  const post = await fetch(url2, { method: 'POST', redirect: 'manual' });
  assert.equal(post.status, 303);
  assert.match(await (await fetch(url2)).text(), /אישרת את קבלת הציוד/);

  const soldier = (await operator('/soldiers/5')).data;
  assert.equal(soldier.confirm_status, 'confirmed');
  assert.ok(soldier.confirmed_at);
  const entry = soldier.journal.find((j) => j.action === 'confirm');
  assert.equal(entry.user_name, null);
  assert.match(entry.details, /מימייה × 2/);
  const row = (await operator(`/platoons/${soldier.platoon_id}`)).data.soldiers.find((x) => x.id === 5);
  assert.equal(row.confirm_status, 'confirmed');

  // אישור כפול לא יוצר רשומה נוספת
  await fetch(url2, { method: 'POST', redirect: 'manual' });
  assert.equal((await operator('/soldiers/5')).data.journal.filter((j) => j.action === 'confirm').length, 1);

  // חתימה חדשה מחזירה את החייל למצב "ממתין"
  await operator('/soldiers/5/sign', { method: 'POST', body: { lines: [{ item_id: canteen.id, quantity: 1 }] } });
  assert.equal((await operator('/soldiers/5')).data.confirm_status, 'pending');
});

test('dedicated equipment belongs to one unit and only its soldiers can sign it', async () => {
  const { data: units } = await admin('/platoons');
  const drones = units.find((p) => p.name === 'רחפנים');
  const snipers = units.find((p) => p.name === 'צלפים');
  assert.ok(drones.dedicated_items >= 1);

  const page = (await operator(`/platoons/${drones.id}`)).data;
  assert.ok(page.equipment.some((i) => i.name === 'רחפן'));
  assert.ok(page.equipment.every((i) => i.platoon_id === drones.id));

  const battery = page.equipment.find((i) => i.name === 'סוללת רחפן');
  const droneSoldier = page.soldiers[0];
  const sniperSoldier = (await operator(`/platoons/${snipers.id}`)).data.soldiers[0];

  const wrong = await operator(`/soldiers/${sniperSoldier.id}/sign`, { method: 'POST', body: { lines: [{ item_id: battery.id, quantity: 1 }] } });
  assert.equal(wrong.status, 409);
  assert.match(wrong.data.error, /ציוד ייעודי של רחפנים/);
  const ok = await operator(`/soldiers/${droneSoldier.id}/sign`, { method: 'POST', body: { lines: [{ item_id: battery.id, quantity: 2 }] } });
  assert.equal(ok.status, 201);

  // הוספת ציוד ייעודי חדש מתוך היחידה
  const created = await operator('/items', { method: 'POST', body: { name: 'מצלמה תרמית לרחפן', category: 'רחפנים', quantity: 3, platoon_id: drones.id } });
  assert.equal(created.status, 201);
  assert.ok((await operator(`/platoons/${drones.id}`)).data.equipment.some((i) => i.name === 'מצלמה תרמית לרחפן'));

  // גם משתמש רגיל משנה שיוך (במלאי לכולם אותן הרשאות); פריט כללי פתוח לכולם
  assert.equal((await operator(`/items/${battery.id}`, { method: 'PUT', body: { platoon_id: null } })).status, 200);
  const nowGeneral = await operator(`/soldiers/${sniperSoldier.id}/sign`, { method: 'POST', body: { lines: [{ item_id: battery.id, quantity: 1 }] } });
  assert.equal(nowGeneral.status, 201);
  assert.ok((await admin('/audit')).data.some((a) => a.action === 'item_update'));
});

test('soldiers have a role: seeded, created, edited, journaled and searchable', async () => {
  const unit = (await admin('/platoons')).data.find((p) => p.name === 'צלפים');
  const page = (await admin(`/platoons/${unit.id}`)).data;
  assert.equal(page.soldiers[0].role, 'מפקד צלפים');
  assert.ok(page.soldiers.every((s) => s.role));

  const created = await admin('/soldiers', { method: 'POST', body: {
    platoon_id: unit.id, first_name: 'יואב', last_name: 'שגיא', personal_number: '7654321', id_number: '000000018', phone: '0529876543', role: 'צלף',
  } });
  assert.equal(created.status, 201);
  assert.equal(created.data.role, 'צלף');
  const edited = await admin(`/soldiers/${created.data.id}`, { method: 'PUT', body: { role: 'מכוון צלף' } });
  assert.equal(edited.data.role, 'מכוון צלף');
  const journal = (await admin(`/soldiers/${created.data.id}`)).data.journal;
  assert.ok(journal.some((j) => j.action === 'soldier_update' && /תפקיד: צלף ← מכוון צלף/.test(j.details)));
  assert.ok((await admin('/soldiers?q=' + encodeURIComponent('מכוון צלף'))).data.some((s) => s.id === created.data.id));
  assert.equal((await admin('/soldiers', { method: 'POST', body: { ...created.data, personal_number: '7654322', id_number: '000000026', role: 'x'.repeat(41) } })).status, 400);

  // החתמת ציוד ייעודי של היחידה על החייל
  const rifle = page.equipment.find((i) => i.name === 'רובה צלפים');
  const [serial] = (await admin(`/items/${rifle.id}/available-serials`)).data;
  const signed = await admin(`/soldiers/${created.data.id}/sign`, { method: 'POST', body: { lines: [{ item_id: rifle.id, serial }] } });
  assert.equal(signed.status, 201);
  assert.ok(signed.data.soldier.equipment.some((e) => e.item_name === 'רובה צלפים' && e.serial === serial));
});

test('return sends an informational message without a confirmation link', async () => {
  const soldier = (await admin('/soldiers/5')).data;
  assert.equal(soldier.confirm_status, 'pending');
  sent.length = 0;
  const partial = await admin('/soldiers/5/return', { method: 'POST', body: { lines: [{ assignment_id: soldier.equipment[0].assignment_id, quantity: 1 }] } });
  assert.equal(partial.status, 201);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /זוכית כעת/);
  assert.match(sent[0].body, /אין צורך באישור/);
  assert.doesNotMatch(sent[0].body, /\/c\//);
  assert.equal(partial.data.message.confirm_url, null);

  // זיכוי כל הציוד
  sent.length = 0;
  const left = partial.data.soldier.equipment;
  const all = await admin('/soldiers/5/return', { method: 'POST', body: { lines: left.map((e) => ({ assignment_id: e.assignment_id, quantity: e.quantity })) } });
  assert.equal(all.data.soldier.equipment.length, 0);
  assert.equal(all.data.soldier.confirm_status, 'none');
  assert.match(sent[0].body, /אין ציוד החתום עליך כעת/);
  assert.doesNotMatch(sent[0].body, /\/c\//);
});

test('admin can delete an item that nobody holds; it leaves stock but history stays', async () => {
  const items = (await admin('/items')).data;
  const stretcher = items.find((i) => i.name === 'אלונקה');

  // פריט בחתימה אינו ניתן למחיקה
  const canteen = items.find((i) => i.name === 'מימייה');
  await admin('/soldiers/7/sign', { method: 'POST', body: { lines: [{ item_id: canteen.id, quantity: 1 }] } });
  const blocked = await admin(`/items/${canteen.id}`, { method: 'DELETE' });
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /יש לזכות/);

  assert.equal((await admin(`/items/${stretcher.id}`, { method: 'DELETE', body: { reason: 'הועבר לגדוד' } })).status, 204);
  assert.ok(!(await admin('/items')).data.some((i) => i.id === stretcher.id));
  assert.equal((await admin(`/items/${stretcher.id}`)).status, 404);
  assert.equal((await admin('/soldiers/7/sign', { method: 'POST', body: { lines: [{ item_id: stretcher.id, quantity: 1 }] } })).status, 404);
  // אפשר ליצור מחדש פריט באותו שם
  assert.equal((await admin('/items', { method: 'POST', body: { name: 'אלונקה', category: 'רפואה', quantity: 4 } })).status, 201);

  const entry = (await admin('/audit?category=delete')).data.find((a) => a.action === 'item_delete');
  assert.equal(entry.user_name, 'מנהל המחסן');
  assert.equal(entry.user_role, 'admin');
  assert.match(entry.details, /אלונקה.*סיבה: הועבר לגדוד/);
  assert.ok(entry.item_deleted);
});

test('activity log: filters by user, action type, date and text; per-user summary; logout recorded', async () => {
  const users = (await admin('/users')).data;
  const david = users.find((u) => u.username === 'david');

  const signs = (await admin(`/audit?user_id=${david.id}&category=sign`)).data;
  assert.ok(signs.length > 0);
  assert.ok(signs.every((a) => a.action === 'sign' && a.user_name === 'רס"פ דוד'));

  const adds = (await admin('/audit?category=add')).data;
  assert.ok(adds.every((a) => ['soldier_create', 'item_create', 'user_create'].includes(a.action)));
  assert.ok((await admin('/audit?user_id=none')).data.every((a) => a.action === 'confirm'));
  assert.ok((await admin('/audit?q=' + encodeURIComponent('הועבר לגדוד'))).data.length === 1);

  const now = new Date();
  const future = new Date(now.getTime() + 864e5).toISOString().replace('T', ' ').replace('Z', '');
  assert.equal((await admin('/audit?from=' + encodeURIComponent(future))).data.length, 0);
  assert.ok((await admin('/audit?to=' + encodeURIComponent(future))).data.length > 0);

  const summary = (await admin('/audit/summary')).data;
  const row = summary.users.find((u) => u.id === david.id);
  assert.equal(row.sign, (await admin(`/audit?user_id=${david.id}&category=sign&limit=1000`)).data.length);
  assert.ok(summary.categories.some((c) => c.key === 'delete'));
  assert.ok(summary.soldiers.total >= 1);

  // משתמש רגיל רואה את כולם, בסיכום ובסינון לפי משתמש
  await operator('/auth/login', { method: 'POST', body: { username: 'david', password: 'david-pass' } });
  const all = (await operator('/audit/summary')).data;
  assert.ok(all.users.length > 1 && all.users.some((u) => u.id === david.id));
  const adminId = users.find((u) => u.role === 'admin').id;
  const adminOnlyLog = (await operator(`/audit?user_id=${adminId}`)).data;
  assert.ok(adminOnlyLog.length && adminOnlyLog.every((a) => a.user_name === 'מנהל המחסן'));

  await operator('/auth/logout', { method: 'POST' });
  assert.ok((await admin(`/audit?user_id=${david.id}&category=session`)).data.some((a) => a.action === 'logout'));
});

test('stock alerts: 5 or fewer available = low (orange), 0 = out (red), with system notifications', async () => {
  const created = (await admin('/items', { method: 'POST', body: { name: 'מצפן', category: 'ניווט', quantity: 8 } })).data;
  assert.equal(created.stock_level, 'ok');
  const before = (await admin('/alerts/status')).data;

  // 8 → 5 זמינות: מלאי נמוך
  let r = await admin('/soldiers/8/sign', { method: 'POST', body: { lines: [{ item_id: created.id, quantity: 3 }] } });
  assert.equal(r.status, 201);
  let alerts = (await admin('/alerts')).data;
  assert.ok(alerts.low_stock.some((i) => i.id === created.id && i.available === 5));
  assert.equal(alerts.notifications[0].kind, 'stock_low');
  assert.equal(alerts.notifications[0].item_name, 'מצפן');
  assert.equal(alerts.notifications[0].available, 5);
  assert.equal(alerts.notifications[0].user_name, 'מנהל המחסן');
  assert.equal((await admin('/alerts/status')).data.unread, before.unread + 1);

  // ירידה נוספת בתוך "נמוך" לא שולחת התראה חוזרת
  await admin('/soldiers/8/sign', { method: 'POST', body: { lines: [{ item_id: created.id, quantity: 1 }] } });
  assert.equal((await admin('/alerts/status')).data.unread, before.unread + 1);

  // 4 → 0: אזל
  await admin('/soldiers/9/sign', { method: 'POST', body: { lines: [{ item_id: created.id, quantity: 4 }] } });
  alerts = (await admin('/alerts')).data;
  assert.ok(alerts.out_of_stock.some((i) => i.id === created.id));
  assert.equal(alerts.notifications[0].kind, 'stock_out');
  const summary = (await admin('/summary')).data;
  assert.ok(summary.out_of_stock.some((i) => i.id === created.id));

  // כל משתמש מסמן כנקרא בנפרד
  await admin('/alerts/seen', { method: 'POST' });
  assert.equal((await admin('/alerts/status')).data.unread, 0);
  await operator('/auth/login', { method: 'POST', body: { username: 'david', password: 'david-pass' } });
  assert.ok((await operator('/alerts/status')).data.unread > 0);

  // החזרת מלאי מעדכנת את המצב, וירידה חוזרת מתריעה שוב
  const soldier9 = (await admin('/soldiers/9')).data;
  const held = soldier9.equipment.find((e) => e.item_id === created.id);
  await admin('/soldiers/9/return', { method: 'POST', body: { lines: [{ assignment_id: held.assignment_id }] } });
  await admin(`/items/${created.id}/stock`, { method: 'POST', body: { delta: 10 } });
  assert.equal((await admin(`/items/${created.id}`)).data.stock_level, 'ok');
  assert.equal((await admin('/alerts/status')).data.unread, 0);
  await admin(`/items/${created.id}/stock`, { method: 'POST', body: { delta: -9 } });
  assert.equal((await admin('/alerts/status')).data.unread, 1);
});

test('enlistment and release days: everyone sees them, only the admin edits; journaled', async () => {
  await operator('/auth/login', { method: 'POST', body: { username: 'david', password: 'david-pass' } });
  const seeded = (await operator('/schedule')).data;
  assert.match(seeded.enlist_date, /^\d{4}-\d\d-\d\d$/);
  assert.ok(seeded.release_date > seeded.enlist_date);

  const body = { enlist_date: '2027-01-03', enlist_time: '08:00', release_date: '2027-04-01', release_time: '16:30' };
  assert.equal((await operator('/schedule', { method: 'PUT', body })).status, 403);
  const saved = await admin('/schedule', { method: 'PUT', body });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.release_time, '16:30');
  assert.equal(saved.data.updated_by, 'מנהל המחסן');
  assert.deepEqual(
    (({ enlist_date, enlist_time, release_date, release_time }) => ({ enlist_date, enlist_time, release_date, release_time }))((await operator('/schedule')).data),
    body);

  const entry = (await admin('/audit?category=update')).data.find((a) => a.action === 'schedule_update');
  assert.match(entry.details, /יום גיוס: .* ← יום ראשון, 03\.01\.2027 08:00/);
  assert.equal((await admin('/schedule', { method: 'PUT', body: { ...body, release_date: '2026-12-31' } })).status, 400);
  assert.equal((await admin('/schedule', { method: 'PUT', body: { ...body, enlist_date: '2027-02-30' } })).status, 400);
});

test('broadcast: any signed-in user sends a personal message to all (or selected units) soldiers', async () => {
  sent.length = 0;
  assert.equal((await stranger('/broadcast', { method: 'POST', body: { text: 'שלום' } })).status, 401, 'רק משתמש מחובר');
  assert.equal((await admin('/broadcast', { method: 'POST', body: { text: '   ' } })).status, 400);

  const all = await admin('/broadcast', { method: 'POST', body: { text: 'שלום {שם}, יום הגיוס: {יום גיוס}. מחלקה: {מחלקה}' } });
  assert.equal(all.status, 201);
  const soldiers = (await admin('/platoons')).data.reduce((n, p) => n + p.soldier_count, 0);
  assert.equal(all.data.count, soldiers);
  assert.equal(sent.length, soldiers);
  assert.match(sent[0].body, /^היי אלוף 👋\nשלום \S+, יום הגיוס: יום ראשון, 03\.01\.2027 בשעה 08:00 \(.+ב?טבת תשפ״ז\)\. מחלקה: חפ"ק\n\nבשבילכם ולמענכם מפל"ג מסייעת$/);

  sent.length = 0;
  const snipers = (await admin('/platoons')).data.find((p) => p.name === 'צלפים');
  // גם משתמש רגיל (לא מנהל) שולח הודעה לכל הקליינטים
  const some = await operator('/broadcast', { method: 'POST', body: { text: 'תדריך צלפים מחר', platoon_ids: [snipers.id] } });
  assert.equal(some.status, 201);
  assert.equal(some.data.count, snipers.soldier_count);
  assert.ok(some.data.messages.every((m) => m.platoon_name === 'צלפים'));

  const log = (await admin('/audit?category=message')).data.filter((a) => a.action === 'broadcast');
  assert.equal(log.length, 2);
  assert.match(log[0].details, /הודעה כללית לצלפים/);
  assert.ok((await admin('/messages?limit=500')).data.some((m) => m.body.includes('תדריך צלפים מחר')));
});

test('admin edits any item (name, category, assignment); conflicts blocked; full history', async () => {
  const items = (await admin('/items')).data;
  const helmet = items.find((i) => i.name === 'קסדה');

  // שינוי שם וקטגוריה
  const renamed = await admin(`/items/${helmet.id}`, { method: 'PUT', body: { name: 'קסדת לוחם', category: 'מיגון אישי' } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.name, 'קסדת לוחם');
  assert.equal((await admin(`/items/${helmet.id}`, { method: 'PUT', body: { name: 'מימייה' } })).status, 409);
  assert.equal((await admin(`/items/${helmet.id}`, { method: 'PUT', body: { name: '  ' } })).status, 400);

  // קסדות חתומות אצל חיילים מכמה מחלקות → לא ניתן להפוך לציוד מחלקתי של מחלקה אחת
  const units = (await admin('/platoons')).data;
  const holders = (await admin(`/items/${helmet.id}`)).data.holders;
  assert.ok(holders.length > 0);
  const other = units.find((p) => !holders.every((h) => h.platoon_name === p.name));
  const blocked = await admin(`/items/${helmet.id}`, { method: 'PUT', body: { platoon_id: other.id } });
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /יש לזכות/);

  // פריט שאינו חתום – אפשר להעביר לכל מקום ובחזרה
  const bag = items.find((i) => i.name === 'שק שינה');
  const mortars = units.find((p) => p.name === 'מרגמות');
  assert.equal((await admin(`/items/${bag.id}`, { method: 'PUT', body: { platoon_id: mortars.id } })).data.platoon_name, 'מרגמות');
  assert.ok((await admin(`/platoons/${mortars.id}`)).data.equipment.some((i) => i.id === bag.id));
  assert.equal((await admin(`/items/${bag.id}`, { method: 'PUT', body: { platoon_id: null } })).data.platoon_id, null);

  const audit = (await admin('/audit?category=update')).data.filter((a) => a.action === 'item_update');
  assert.ok(audit.some((a) => /שם: קסדה ← קסדת לוחם; קטגוריה: מיגון ← מיגון אישי/.test(a.details)));
  assert.ok(audit.some((a) => /שק שינה: שיוך: מלאי כללי ← ציוד מחלקתי של מרגמות/.test(a.details)));

  const history = (await admin(`/items/${helmet.id}`)).data.history;
  assert.ok(history.some((h) => h.action === 'item_update'));
  assert.ok(history.some((h) => h.action === 'sign' && /חתם על/.test(h.details) && h.user_name));
  assert.ok(history.some((h) => h.action === 'return'));
  assert.ok(history.every((h, k) => k === 0 || history[k - 1].created_at >= h.created_at));
});

test('messages open and are signed with the sender first name; a WhatsApp reply "מאשר" can be marked by a user and is journaled', async () => {
  const items = (await operator('/items')).data;
  const helmet = items.find((i) => !i.serialized && !i.platoon_id && i.available > 0);
  const r = await operator('/soldiers/12/sign', { method: 'POST', body: { lines: [{ item_id: helmet.id, quantity: 1 }] } });
  assert.equal(r.status, 201);
  assert.match(r.data.message.body, /^היי אלוף 👋\n/);
  assert.match(r.data.message.body, /\n\nבשבילכם ולמענכם מפל"ג מסייעת$/);
  assert.equal(r.data.soldier.confirm_status, 'pending');

  const c = await operator('/soldiers/12/confirm', { method: 'POST' });
  assert.equal(c.status, 200);
  assert.equal(c.data.confirm_status, 'confirmed');
  const again = await operator('/soldiers/12/confirm', { method: 'POST' });
  assert.equal(again.status, 400);
  const log = (await admin('/audit?category=confirm')).data;
  assert.ok(log.some((a) => a.soldier_id === 12 && a.user_name && /אישר בוואטסאפ/.test(a.details)));
});

test('sender first name: rank and titles are skipped', async () => {
  const { senderFirstName } = await import('../public/sender.js');
  assert.equal(senderFirstName('מור כהן'), 'מור');
  assert.equal(senderFirstName('סרן נועה לוי'), 'נועה');
  assert.equal(senderFirstName('רס״פ דוד'), 'דוד');
  assert.equal(senderFirstName(''), 'צוות ימ"ח');
});

test('old databases: ID number and phone become optional without losing soldiers', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'maflag-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE platoons (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    CREATE TABLE soldiers (id INTEGER PRIMARY KEY, platoon_id INTEGER NOT NULL REFERENCES platoons(id), first_name TEXT NOT NULL,
      last_name TEXT NOT NULL, personal_number TEXT NOT NULL UNIQUE, id_number TEXT NOT NULL UNIQUE, phone TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '2026-01-01');
    INSERT INTO platoons VALUES (1, 'גיל');
    INSERT INTO soldiers (id, platoon_id, first_name, last_name, personal_number, id_number, phone) VALUES (7, 1, 'א', 'ב', '1234567', '000000018', '0521234567');`);
  old.close();
  const db = openDb(file);
  const cols = db.prepare('PRAGMA table_info(soldiers)').all();
  assert.equal(cols.find((c) => c.name === 'id_number').notnull, 0);
  assert.equal(cols.find((c) => c.name === 'phone').notnull, 0);
  assert.equal(cols.find((c) => c.name === 'personal_number').notnull, 0);
  assert.equal(db.prepare('SELECT phone FROM soldiers WHERE id = 7').get().phone, '0521234567');
  db.close();
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('roster from Excel rows: platoon numbers map to unit names; bad rows are reported', async () => {
  const { rosterFromRows, platoonFor } = await import('../public/roster.js');
  assert.equal(platoonFor('5'), 'רחפנים');
  assert.equal(platoonFor('9'), 'צלפים');
  assert.equal(platoonFor('מפלג'), 'מפל"ג');
  assert.equal(platoonFor('חפק סמפ'), 'חפ"ק');
  const r = rosterFromRows([
    ['מחלקה', 'מספר אישי', 'תפקיד', 'שם פרטי', 'שם משפחה'],
    ['6', '1111111', 'מאג', 'נועם', 'לוי'],
    ['חפק מפ', '2222222', '', 'דנה', 'כהן'],
    ['9', '', '', 'בלי', 'מספר'],
    ['מפלג', '33333333', '', 'ארוך', 'מדי'],
  ]);
  assert.deepEqual(r.soldiers.map((s) => [s.platoon, s.personal_number, s.first_name]), [['פת"ן', '1111111', 'נועם'], ['חפ"ק', '2222222', 'דנה'], ['צלפים', '', 'בלי']]);
  assert.equal(r.soldiers[0].role, undefined, 'תפקיד לא מיובא');
  assert.deepEqual(r.problems.map((p) => p.line), [5], 'רק מספר אישי לא תקין נדחה; בלי מספר – מיובא');
  assert.equal(r.hasPhone, false);
});

test('import replaces all soldiers (admin only); soldiers without a phone get no message', async () => {
  const rows = [
    { platoon: 'רחפנים', first_name: 'נועם', last_name: 'אביעד', personal_number: '8581865' },
    { platoon: 'חפ"ק', first_name: 'דנה', last_name: 'כהן', personal_number: '7000001', phone: '052-7654321' },
    { platoon: 'צלפים', first_name: 'דניאל', last_name: 'בן לולו', personal_number: '' },
  ];
  assert.equal((await operator('/soldiers/import', { method: 'POST', body: { rows, replace: true } })).status, 403);
  const before = (await admin('/summary')).data;
  const r = await admin('/soldiers/import', { method: 'POST', body: { rows, replace: true } });
  assert.equal(r.status, 200);
  assert.equal(r.data.added, 3, 'גם חייל בלי מספר אישי מיובא');
  assert.equal(r.data.removed, before.soldiers);
  assert.ok(r.data.returned_units > 0, 'ציוד של החיילים שנמחקו חזר למחסן');
  assert.equal(r.data.skipped.length, 0);
  assert.equal(r.data.without_phone, 2);
  const after = (await admin('/summary')).data;
  assert.equal(after.soldiers, 3);
  const daniel = (await admin('/soldiers?q=לולו')).data[0];
  assert.equal(daniel.personal_number, null);
  assert.equal((await admin(`/soldiers/${daniel.id}`, { method: 'PUT', body: { personal_number: '7000002' } })).data.personal_number, '7000002');
  assert.equal(after.assigned_units, 0);
  const platoons = (await admin('/platoons')).data;
  assert.equal(platoons.find((p) => p.name === 'רחפנים').soldier_count, 1);

  const noPhone = (await admin('/soldiers?q=8581865')).data[0];
  assert.equal(noPhone.phone, null);
  assert.equal(noPhone.id_number, null);
  const item = (await admin('/items')).data.find((i) => !i.serialized && !i.platoon_id && i.available > 0);
  const messagesBefore = (await admin('/messages')).data.length;
  const signed = await admin(`/soldiers/${noPhone.id}/sign`, { method: 'POST', body: { lines: [{ item_id: item.id, quantity: 1 }] } });
  assert.equal(signed.status, 201);
  assert.equal(signed.data.message.status, 'no_phone');
  assert.equal((await admin('/messages')).data.length, messagesBefore);

  const b = await admin('/broadcast', { method: 'POST', body: { text: 'בדיקה' } });
  assert.equal(b.data.count, 1);
  assert.deepEqual(b.data.missing_phone.sort(), ['דניאל בן לולו', 'נועם אביעד']);
  const onlyMissing = await admin('/broadcast', { method: 'POST', body: { text: 'בדיקה', platoon_ids: [platoons.find((p) => p.name === 'רחפנים').id] } });
  assert.equal(onlyMissing.status, 400);

  // ייבוא נוסף במצב "הוספה ועדכון" משלים טלפון לחייל קיים
  const merge = await admin('/soldiers/import', { method: 'POST', body: { rows: [{ ...rows[0], phone: '0501234567' }] } });
  assert.equal(merge.data.updated, 1);
  assert.equal(merge.data.removed, 0);
  assert.equal((await admin(`/soldiers/${noPhone.id}`)).data.phone, '0501234567');
});

test('"מלאך שומר": listed in the platoon, not counted, no broadcast messages', async () => {
  const platoons = (await admin('/platoons')).data;
  const unit = platoons.find((p) => p.name === 'חפ"ק');
  const before = (await admin('/summary')).data.soldiers;
  const s = (await admin(`/platoons/${unit.id}`)).data.soldiers[0];
  await admin(`/soldiers/${s.id}`, { method: 'PUT', body: { role: 'מלאך שומר' } });
  assert.equal((await admin('/summary')).data.soldiers, before - 1);
  const after = (await admin('/platoons')).data.find((p) => p.id === unit.id);
  assert.equal(after.soldier_count, unit.soldier_count - 1);
  assert.equal(after.guardian_count, 1);
  assert.ok((await admin(`/platoons/${unit.id}`)).data.soldiers.some((x) => x.id === s.id), 'עדיין ברשימת המחלקה');
  const b = await admin('/broadcast', { method: 'POST', body: { text: 'בדיקה' } });
  assert.ok(b.data.messages.every((m) => m.soldier_id !== s.id));
});

test('guardian angels cannot be signed on equipment', async () => {
  const platoons = (await admin('/platoons')).data;
  const unit = platoons.find((p) => p.name === 'חפ"ק');
  const g = (await admin(`/platoons/${unit.id}`)).data.soldiers.find((x) => x.role === 'מלאך שומר');
  const item = (await admin('/items')).data.find((i) => !i.serialized && !i.platoon_id && i.available > 0);
  const r = await admin(`/soldiers/${g.id}/sign`, { method: 'POST', body: { lines: [{ item_id: item.id, quantity: 1 }] } });
  assert.equal(r.status, 400);
  const rep = await admin(`/platoons/${unit.id}/report`);
  assert.equal(rep.status, 200);
  assert.ok(rep.data.soldiers.every((s) => Array.isArray(s.equipment)));
});

test('self registration: password is the personal number; login only after the central admin approves', async () => {
  await admin('/soldiers', { method: 'POST', body: { platoon_id: 1, first_name: 'דנה', last_name: 'כהנא', personal_number: '7000011' } });
  const newbie = client();
  const notFound = await newbie('/auth/register', { method: 'POST', body: { display_name: 'מישהו שלא קיים', username: 'ghost' } });
  assert.equal(notFound.status, 404);
  const r = await newbie('/auth/register', { method: 'POST', body: { display_name: ' דנה   כהנא ', username: 'dana' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.pending, 1);
  assert.equal((await newbie('/auth/register', { method: 'POST', body: { display_name: 'דנה כהנא', username: 'dana2' } })).status, 409, 'אותו חייל פעמיים');

  const early = await newbie('/auth/login', { method: 'POST', body: { username: 'dana', password: '7000011' } });
  assert.equal(early.status, 403, 'לפני אישור אי אפשר להיכנס');
  assert.equal((await admin('/auth/status')).data.pending_registrations, 1);
  assert.equal((await operator('/users/99/approve', { method: 'POST' })).status, 403, 'רק המנהל המרכזי מאשר');

  const pendingUser = (await admin('/users')).data.find((u) => u.username === 'dana');
  assert.equal(pendingUser.soldier.personal_number, '7000011');
  assert.equal((await operator(`/users/${pendingUser.id}/approve`, { method: 'POST' })).status, 403);
  assert.equal((await admin(`/users/${pendingUser.id}/approve`, { method: 'POST' })).status, 200);

  assert.equal((await newbie('/auth/login', { method: 'POST', body: { username: 'dana', password: 'wrong-pass' } })).status, 401);
  const ok = await newbie('/auth/login', { method: 'POST', body: { username: 'dana', password: '7000011' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.must_change_password, 1);
  assert.equal((await newbie('/auth/password', { method: 'POST', body: { current_password: '7000011', new_password: 'my-own-pass' } })).status, 204);
  assert.equal((await newbie('/auth/status')).data.user.must_change_password, 0);

  // דחייה: הבקשה נמחקת
  const other = client();
  await admin('/soldiers', { method: 'POST', body: { platoon_id: 1, first_name: 'רון', last_name: 'לוי', personal_number: '7000009' } });
  await other('/auth/register', { method: 'POST', body: { display_name: 'רון לוי', username: 'ron' } });
  const ron = (await admin('/users')).data.find((u) => u.username === 'ron');
  assert.equal((await admin(`/users/${ron.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await other('/auth/login', { method: 'POST', body: { username: 'ron', password: '7000009' } })).status, 401);
  const log = (await admin('/audit?q=הרשמה')).data;
  assert.ok(log.some((a) => a.action === 'user_approve') && log.some((a) => a.action === 'user_reject'));
});

test('inventory: a regular user can edit and delete items like the admin', async () => {
  const created = await operator('/items', { method: 'POST', body: { name: 'פריט בדיקה למשתמש', category: 'כללי', quantity: 2 } });
  assert.equal(created.status, 201);
  const renamed = await operator(`/items/${created.data.id}`, { method: 'PUT', body: { name: 'פריט בדיקה – שונה' } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.name, 'פריט בדיקה – שונה');
  assert.equal((await operator(`/items/${created.data.id}`, { method: 'DELETE', body: { reason: 'בדיקה' } })).status, 204);
  assert.ok((await admin('/audit?category=delete')).data.some((a) => a.action === 'item_delete' && /פריט בדיקה/.test(a.details) && a.user_role === 'operator'));
});

test('fighter kit: default list from inventory, editable by any user, invalid input rejected', async () => {
  const kit = (await operator('/kit')).data;
  const names = kit.items.map((i) => i.name);
  assert.ok(names.includes('רובה M4') && names.includes('מחסנית'), names.join());
  assert.equal(kit.items.find((i) => i.name === 'מחסנית').quantity, 7);
  const helmet = kit.items.find((i) => i.name === 'מחסנית');
  const rifle = kit.items.find((i) => i.name === 'רובה M4');
  const saved = await operator('/kit', { method: 'PUT', body: { items: [{ item_id: rifle.item_id, quantity: 1 }, { item_id: helmet.item_id, quantity: 2 }] } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.items.map((i) => [i.name, i.quantity]), [['רובה M4', 1], ['מחסנית', 2]]);
  assert.equal((await admin('/kit')).data.items.length, 2);
  assert.equal((await operator('/kit', { method: 'PUT', body: { items: [{ item_id: helmet.item_id, quantity: 0 }] } })).status, 400);
  assert.equal((await operator('/kit', { method: 'PUT', body: { items: [{ item_id: helmet.item_id, quantity: 1 }, { item_id: helmet.item_id, quantity: 1 }] } })).status, 400);
  assert.equal((await operator('/kit', { method: 'PUT', body: { items: [{ item_id: 99999, quantity: 1 }] } })).status, 404);
  assert.ok((await admin('/audit')).data.some((a) => a.action === 'kit_update'));
});

test('migration: platoon "האמרים" is renamed to פת"ן on load', () => {
  const db = openDb(':memory:');
  seedDatabase(db);
  db.prepare('UPDATE platoons SET name = ? WHERE name = ?').run('האמרים', 'פת"ן');
  db.close?.();
  const file = `/tmp/maflag-mig-${process.pid}.db`;
  const d1 = openDb(file); seedDatabase(d1);
  d1.prepare('UPDATE platoons SET name = ? WHERE name = ?').run('האמרים', 'פת"ן'); d1.close();
  const d2 = openDb(file);
  assert.ok(d2.prepare('SELECT 1 FROM platoons WHERE name = ?').get('פת"ן'));
  assert.equal(d2.prepare('SELECT 1 FROM platoons WHERE name = ?').get('האמרים'), undefined);
  d2.close();
});

test('replace import keeps "מלאך שומר" soldiers (they are not in the roster file)', async () => {
  const platoon = (await admin('/platoons')).data[0];
  const g = await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'מלאך', last_name: 'בדיקה', personal_number: '7000099', role: 'מלאך שומר' } });
  assert.equal(g.status, 201);
  const r = await admin('/soldiers/import', { method: 'POST', body: { replace: true, rows: [{ line: 2, platoon: platoon.name, first_name: 'חדש', last_name: 'בקובץ', personal_number: '7000098', phone: '0521112233' }] } });
  assert.equal(r.status, 200);
  assert.equal((await admin(`/soldiers/${g.data.id}`)).status, 200);
  const all = (await admin(`/platoons/${platoon.id}`)).data.soldiers;
  assert.deepEqual(all.filter((s) => s.role !== 'מלאך שומר').map((s) => `${s.first_name} ${s.last_name}`), ['חדש בקובץ']);
  assert.ok(all.some((s) => s.first_name === 'מלאך' && s.role === 'מלאך שומר'));
});

test('"אובדן ציוד": lost items stay on the soldier, cannot be returned, show in the platoon, and the commander gets a message', async () => {
  const platoon = (await admin('/platoons')).data[3];
  const mk = async (first, pn, phone) => (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: first, last_name: 'אובדן', personal_number: pn, phone } })).data;
  const soldier = await mk('מאבד', '7000201', '0521000201');
  const cmd = await mk('מפקד', '7000202', '0521000202');
  const items = (await admin('/items')).data;
  const bulk = items.find((i) => !i.serialized && !i.platoon_id && i.available >= 3);
  const ser = items.find((i) => i.serialized && !i.platoon_id && i.available > 0);
  const serial = (await admin(`/items/${ser.id}/available-serials`)).data[0];
  await admin(`/soldiers/${soldier.id}/sign`, { method: 'POST', body: { lines: [{ item_id: bulk.id, quantity: 3 }, { item_id: ser.id, serial }] } });
  const eq = (await admin(`/soldiers/${soldier.id}`)).data.equipment;
  const aBulk = eq.find((e) => e.item_id === bulk.id);
  const aSer = eq.find((e) => e.item_id === ser.id);

  // בלי מפקד: הסימון נשמר, ומוחזרת הודעה שאין מפקד
  const noCmd = await operator(`/soldiers/${soldier.id}/lost`, { method: 'POST', body: { lines: [{ assignment_id: aSer.assignment_id }] } });
  assert.equal(noCmd.status, 201);
  assert.equal(noCmd.data.message.status, 'no_commander');

  const outsider = (await admin(`/platoons/${(await admin('/platoons')).data[0].id}`)).data.soldiers[0];
  assert.equal((await operator(`/platoons/${platoon.id}/commander`, { method: 'PUT', body: { soldier_id: outsider.id } })).status, 400);
  const set = await operator(`/platoons/${platoon.id}/commander`, { method: 'PUT', body: { soldier_id: cmd.id } });
  assert.equal(set.status, 200);
  assert.equal(set.data.commander.id, cmd.id);

  sent.length = 0;
  const r = await operator(`/soldiers/${soldier.id}/lost`, { method: 'POST', body: { lines: [{ assignment_id: aBulk.assignment_id, quantity: 2 }], note: 'נשכח בשטח' } });
  assert.equal(r.status, 201);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].phone, '0521000202');
  assert.match(sent[0].body, /אובדן ציוד/);
  assert.match(sent[0].body, /מאבד אובדן/);
  assert.match(sent[0].body, /7000201/);
  assert.match(sent[0].body, new RegExp(`${bulk.name} × 2`));
  assert.match(sent[0].body, /נשכח בשטח/);

  const after = (await admin(`/soldiers/${soldier.id}`)).data.equipment;
  assert.equal(after.filter((e) => e.lost_at).reduce((n, e) => n + e.quantity, 0), 3); // 2 + 1 סריאלי
  assert.equal(after.find((e) => e.item_id === bulk.id && !e.lost_at).quantity, 1);
  const lostBulk = after.find((e) => e.item_id === bulk.id && e.lost_at);
  assert.equal((await operator(`/soldiers/${soldier.id}/lost`, { method: 'POST', body: { lines: [{ assignment_id: lostBulk.assignment_id }] } })).status, 409);

  const p = (await admin(`/platoons/${platoon.id}`)).data;
  assert.equal(p.losses.length, 2);
  assert.equal(p.soldiers.find((s) => s.id === soldier.id).items_lost, 3);
  assert.equal((await admin('/platoons')).data.find((x) => x.id === platoon.id).lost_soldiers, 1);
  assert.ok((await admin('/audit?category=loss')).data.some((a) => a.action === 'loss'));
  const alerts = (await operator('/alerts')).data;
  assert.ok(alerts.lost_items.some((l) => l.soldier_id === soldier.id && l.item_name === bulk.name && l.quantity === 2 && l.platoon_name === platoon.name));

  // נמצא (לפני זיכוי): הסימון מבוטל והפריט חוזר להיות ציוד רגיל
  const bulkLoss = p.losses.find((l) => l.item_id === bulk.id);
  assert.equal((await operator(`/losses/${bulkLoss.id}/found`, { method: 'POST' })).status, 200);
  assert.equal((await admin(`/platoons/${platoon.id}`)).data.losses.length, 1);

  // זיכוי פריט שאבד: יורד מהחייל, לא חוזר למחסן (נגרע מהמלאי), וההיסטוריה והסימון נשארים
  const serBefore = (await admin(`/items/${ser.id}`)).data;
  const lostSer = (await admin(`/soldiers/${soldier.id}`)).data.equipment.find((e) => e.lost_at);
  sent.length = 0;
  const ret = await operator(`/soldiers/${soldier.id}/return`, { method: 'POST', body: { lines: [{ assignment_id: lostSer.assignment_id }] } });
  assert.equal(ret.status, 201);
  assert.match(ret.data.message.body, /אבד, לא הוחזר למחסן/);
  const serAfter = (await admin(`/items/${ser.id}`)).data;
  assert.equal(serAfter.total, serBefore.total - 1);
  assert.equal(serAfter.available, serBefore.available);
  assert.ok(!(await admin(`/items/${ser.id}/available-serials`)).data.includes(serial));
  const sol = (await admin(`/soldiers/${soldier.id}`)).data;
  assert.ok(!sol.equipment.some((e) => e.lost_at));
  assert.equal(sol.losses.filter((l) => l.status === 'written_off').length, 1);
  const p2 = (await admin(`/platoons/${platoon.id}`)).data;
  assert.equal(p2.losses.length, 1);
  assert.equal(p2.losses[0].status, 'written_off');
  assert.equal(p2.soldiers.find((x) => x.id === soldier.id).items_lost, 1); // הסימון האדום נשאר
  assert.equal((await operator(`/losses/${p2.losses[0].id}/found`, { method: 'POST' })).status, 409);

  // זיכוי שאר הציוד ומחיקת החייל: ההיסטוריה נשארת בעמוד המחלקה
  const rest = (await admin(`/soldiers/${soldier.id}`)).data.equipment.map((e) => ({ assignment_id: e.assignment_id }));
  await operator(`/soldiers/${soldier.id}/return`, { method: 'POST', body: { lines: rest } });
  assert.equal((await admin(`/soldiers/${soldier.id}`, { method: 'DELETE' })).status, 204);
  const p3 = (await admin(`/platoons/${platoon.id}`)).data;
  assert.equal(p3.losses.length, 1);
  assert.equal(p3.losses[0].soldier_name, 'מאבד אובדן');
  assert.equal(p3.losses[0].soldier_exists, false);
});

test('platoon commander: a soldier whose role is "מפקד מחלקה" is the commander when none was chosen', async () => {
  const platoon = (await admin('/platoons')).data[5];
  assert.equal((await admin(`/platoons/${platoon.id}`)).data.commander, null);
  const s = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'ממ', last_name: 'בתפקיד', personal_number: '7000301', phone: '0521000301', role: 'מפקד מחלקה' } })).data;
  const c = (await admin(`/platoons/${platoon.id}`)).data.commander;
  assert.equal(c.id, s.id);
  assert.equal(c.by_role, true);
  const other = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'אחר', last_name: 'נבחר', personal_number: '7000302' } })).data;
  await admin(`/platoons/${platoon.id}/commander`, { method: 'PUT', body: { soldier_id: other.id } });
  assert.equal((await admin(`/platoons/${platoon.id}`)).data.commander.id, other.id); // בחירה מפורשת גוברת
});

test('loss marks reset the day after the release date; history stays; a new release date does not bring them back', async () => {
  const { createStore } = await import('../server/store.js');
  const db = openDb(':memory:');
  seedDatabase(db);
  const st = createStore(db);
  const platoon = st.listPlatoons()[0];
  const soldier = st.getPlatoon(platoon.id).soldiers[0];
  const item = st.listItems().find((i) => !i.serialized && !i.platoon_id && i.available >= 2);
  st.sign(null, soldier.id, [{ item_id: item.id, quantity: 2 }]);
  const lose = () => st.reportLoss(null, soldier.id, [{ assignment_id: st.getSoldier(soldier.id).equipment.find((e) => !e.lost_at).assignment_id, quantity: 1 }]);
  const marked = () => st.getPlatoon(platoon.id).soldiers.find((x) => x.id === soldier.id).items_lost;
  const today = new Date().toISOString().slice(0, 10);
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

  st.setSchedule(null, { enlist_date: daysAgo(60), release_date: '2099-01-01' });
  lose();
  db.prepare(`UPDATE losses SET lost_at = ?`).run(`${daysAgo(10)} 10:00:00.000`); // דווח לפני 10 ימים
  assert.equal(marked(), 1);
  // ביום השחרור עצמו הסימון עדיין קיים (האיפוס רק ביום שאחרי)
  st.setSchedule(null, { enlist_date: daysAgo(60), release_date: today });
  assert.equal(marked(), 1);

  // יום השחרור היה לפני 3 ימים: הסימונים מתאפסים, ההיסטוריה נשארת
  st.setSchedule(null, { enlist_date: daysAgo(60), release_date: daysAgo(3) });
  assert.equal(marked(), 0);
  assert.equal(st.listPlatoons().find((x) => x.id === platoon.id).lost_soldiers, 0);
  assert.deepEqual(st.getSoldier(soldier.id).losses.map((l) => l.active), [false]);

  // יום השחרור היום: האיפוס רק מחר
  st.setSchedule(null, { enlist_date: daysAgo(60), release_date: today });
  // (האיפוס שכבר עבר נשמר, ולכן הסימון הישן לא חוזר)
  assert.equal(marked(), 0);

  // תקופה חדשה: הסימון הישן לא חוזר, אובדן חדש מסומן
  st.setSchedule(null, { enlist_date: today, release_date: '2099-01-01' });
  assert.equal(marked(), 0);
  lose();
  assert.equal(marked(), 1);
  assert.deepEqual(st.getSoldier(soldier.id).losses.map((l) => l.active), [true, false]);
});

test('lost items: judged / received, reminders to contact the סמג"ד, and received returns to stock automatically', async () => {
  const platoon = (await admin('/platoons')).data[4];
  const soldier = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'שיפוט', last_name: 'בדיקה', personal_number: '7000501' } })).data;
  const items = (await admin('/items')).data;
  const bulk = items.find((i) => !i.serialized && !i.platoon_id && i.available >= 3);
  const ser = items.find((i) => i.serialized && !i.platoon_id && i.available > 0);
  const serial = (await admin(`/items/${ser.id}/available-serials`)).data[0];
  await admin(`/soldiers/${soldier.id}/sign`, { method: 'POST', body: { lines: [{ item_id: bulk.id, quantity: 3 }, { item_id: ser.id, serial }] } });
  const eq = (await admin(`/soldiers/${soldier.id}`)).data.equipment;
  await admin(`/soldiers/${soldier.id}/lost`, { method: 'POST', body: { lines: eq.map((e) => ({ assignment_id: e.assignment_id, quantity: e.serialized ? 1 : 2 })) } });
  let losses = (await admin(`/soldiers/${soldier.id}`)).data.losses;
  const lb = losses.find((l) => l.item_id === bulk.id);
  const ls = losses.find((l) => l.item_id === ser.id);
  assert.equal(lb.judged, false);
  assert.equal(lb.received, false);
  assert.match(lb.reminder, /סמג"ד.*טרם נשפט/);
  assert.ok((await operator('/alerts')).data.reminders.some((r) => r.id === lb.id));
  assert.ok((await operator('/alerts/status')).data.reminders >= 2);

  // נשפט: החייל מזוכה אוטומטית (נגרע מהמלאי) והסימון האדום יורד; עדיין תזכורת כי טרם התקבל
  const before = (await admin(`/items/${bulk.id}`)).data;
  const j = await operator(`/losses/${lb.id}`, { method: 'PUT', body: { judged: true } });
  assert.equal(j.status, 200);
  assert.equal(j.data.judged, true);
  assert.equal(j.data.status, 'written_off');
  assert.equal(j.data.marked, false);
  assert.match(j.data.reminder, /נשפט, הפריט טרם התקבל/);
  const sj = (await admin(`/soldiers/${soldier.id}`)).data;
  assert.deepEqual(sj.equipment.filter((e) => e.item_id === bulk.id).map((e) => [e.quantity, !!e.lost_at]), [[1, false]]);
  assert.deepEqual(sj.losses.filter((l) => l.marked).map((l) => l.item_id), [ser.id]); // רק הסדרתי שטרם נשפט עדיין מסומן
  assert.equal((await admin(`/platoons/${platoon.id}`)).data.soldiers.find((x) => x.id === soldier.id).items_lost, 1);
  assert.equal((await admin(`/items/${bulk.id}`)).data.total, before.total - 2);

  // התקבל אחרי שנשפט וזוכה: חוזר מיד למלאי
  const r1 = await operator(`/losses/${lb.id}/received`, { method: 'POST' });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.status, 'received');
  assert.equal(r1.data.reminder, null);
  const after = (await admin(`/items/${bulk.id}`)).data;
  assert.equal(after.total, before.total);
  assert.equal(after.available, before.available + 2);
  assert.equal((await operator(`/losses/${lb.id}/received`, { method: 'POST' })).status, 409);

  // לא נשפט, זוכה ונגרע מהמלאי ואז התקבל: נוסף מחדש למלאי (ועדיין תזכורת כי לא נשפט)
  const lostSer = (await admin(`/soldiers/${soldier.id}`)).data.equipment.find((e) => e.item_id === ser.id);
  await operator(`/soldiers/${soldier.id}/return`, { method: 'POST', body: { lines: [{ assignment_id: lostSer.assignment_id }] } });
  const s1 = (await admin(`/items/${ser.id}`)).data;
  const r2 = await operator(`/losses/${ls.id}/received`, { method: 'POST', body: { serial: `${serial}-N` } });
  assert.equal(r2.status, 200);
  assert.equal((await admin(`/items/${ser.id}`)).data.total, s1.total + 1);
  assert.ok((await admin(`/items/${ser.id}/available-serials`)).data.includes(`${serial}-N`));
  assert.match(r2.data.reminder, /טרם נשפט/);
  await operator(`/losses/${ls.id}`, { method: 'PUT', body: { judged: true } });
  losses = (await admin(`/soldiers/${soldier.id}`)).data.losses;
  assert.ok(losses.every((l) => !l.reminder));
  assert.ok((await admin('/audit?category=loss')).data.some((a) => a.action === 'loss_received'));

  // נעילה: אחרי "נשפט" – חזרה ל"לא נשפט" רק עם סיסמת המשתמש המחובר
  assert.equal((await admin(`/losses/${ls.id}`, { method: 'PUT', body: { judged: false } })).status, 403);
  assert.equal((await admin(`/losses/${ls.id}`, { method: 'PUT', body: { judged: false, password: 'wrong-pass' } })).status, 403);
  const unj = await admin(`/losses/${ls.id}`, { method: 'PUT', body: { judged: false, password: 'admin-pass-1' } });
  assert.equal(unj.status, 200);
  assert.equal(unj.data.judged, false);
  await admin(`/losses/${ls.id}`, { method: 'PUT', body: { judged: true } });
  // שיפוט חוזר לא גורע שוב מהמלאי
  const sTotal = (await admin(`/items/${ser.id}`)).data.total;
  await admin(`/losses/${ls.id}`, { method: 'PUT', body: { judged: false, password: 'admin-pass-1' } });
  await admin(`/losses/${ls.id}`, { method: 'PUT', body: { judged: true } });
  assert.equal((await admin(`/items/${ser.id}`)).data.total, sTotal);

  // "התקבל" לא נספר פעמיים, וביטול (נעול) מוריד שוב מהמלאי
  assert.equal((await admin(`/losses/${ls.id}/received`, { method: 'POST', body: { serial: `${serial}-N` } })).status, 409);
  assert.equal((await admin(`/items/${ser.id}`)).data.total, sTotal);
  assert.equal((await admin(`/losses/${ls.id}/unreceive`, { method: 'POST', body: {} })).status, 403);
  assert.equal((await admin(`/losses/${ls.id}/unreceive`, { method: 'POST', body: { password: 'nope-nope' } })).status, 403);
  const ur = await admin(`/losses/${ls.id}/unreceive`, { method: 'POST', body: { password: 'admin-pass-1' } });
  assert.equal(ur.status, 200);
  assert.equal(ur.data.received, false);
  assert.equal(ur.data.status, 'written_off');
  assert.equal((await admin(`/items/${ser.id}`)).data.total, sTotal - 1);
  assert.ok(!(await admin(`/items/${ser.id}/available-serials`)).data.includes(`${serial}-N`));
  assert.equal((await admin(`/losses/${ls.id}/unreceive`, { method: 'POST', body: { password: 'admin-pass-1' } })).status, 409);
  // שוב התקבל – נכנס פעם אחת בלבד; מספר סידורי שכבר קיים במלאי נדחה
  const other = (await admin(`/items/${ser.id}/available-serials`)).data[0];
  assert.equal((await admin(`/losses/${ls.id}/received`, { method: 'POST', body: { serial: other } })).status, 409);
  assert.equal((await admin(`/losses/${ls.id}/received`, { method: 'POST', body: { serial: `${serial}-N` } })).status, 200);
  assert.equal((await admin(`/items/${ser.id}`)).data.total, sTotal);
  // ביטול קבלה של פריט שכבר הוחתם על חייל – נחסם
  await admin(`/soldiers/${soldier.id}/sign`, { method: 'POST', body: { lines: [{ item_id: ser.id, serial: `${serial}-N` }] } });
  assert.equal((await admin(`/losses/${ls.id}/unreceive`, { method: 'POST', body: { password: 'admin-pass-1' } })).status, 409);
  // פריט כמותי: ביטול קבלה ושוב קבלה – המלאי חוזר בדיוק למקום
  const bt = (await admin(`/items/${bulk.id}`)).data.total;
  assert.equal((await admin(`/losses/${lb.id}/unreceive`, { method: 'POST', body: { password: 'admin-pass-1' } })).status, 200);
  assert.equal((await admin(`/items/${bulk.id}`)).data.total, bt - 2);
  assert.equal((await admin(`/losses/${lb.id}/received`, { method: 'POST' })).status, 200);
  assert.equal((await admin(`/losses/${lb.id}/received`, { method: 'POST' })).status, 409);
  assert.equal((await admin(`/items/${bulk.id}`)).data.total, bt);
  assert.ok((await admin('/audit?category=loss')).data.some((a) => a.action === 'loss_unreceived'));

  // דו"ח PDF: נתוני הפריט, החייל המלאים, המחלקה והמפקד
  const rep = await operator(`/losses/${ls.id}/report`);
  assert.equal(rep.status, 200);
  assert.equal(rep.data.loss.id, ls.id);
  assert.equal(rep.data.soldier.exists, true);
  assert.equal(rep.data.soldier.personal_number, soldier.personal_number);
  assert.ok(rep.data.platoon.name);
  assert.ok('commander' in rep.data);
  assert.equal(rep.data.item.serialized, true);
  assert.equal((await operator('/losses/999999/report')).status, 404);
});

test('platoon kits: each platoon gets its own kit; edit/create/delete; signed as one unit, returned item by item', async () => {
  const platoons = (await admin('/platoons')).data;
  const mortar = platoons.find((p) => p.name.includes('מרגמ')) ?? platoons[0];
  let p = (await admin('/platoons/' + mortar.id)).data;
  assert.ok(p.kits.length >= 1, 'ערכה ייעודית נוצרה למחלקה');
  const kit = p.kits[0];
  // רכיב מחלקתי חדש + רכיב מהמלאי הכללי
  const barrel = (await admin('/items', { method: 'POST', body: { name: 'קנה מרגמה בדיקה', category: 'מרגמה', serialized: true, serials: ['MB-1', 'MB-2'], platoon_id: mortar.id } })).data;
  const general = (await admin('/items')).data.find((i) => !i.platoon_id && !i.serialized && i.available >= 5);
  const other = platoons.find((x) => x.id !== mortar.id);
  const foreign = (await admin('/items', { method: 'POST', body: { name: 'ציוד זר בדיקה', category: 'x', quantity: 2, platoon_id: other.id } })).data;
  assert.equal((await admin('/kits/' + kit.id, { method: 'PUT', body: { name: kit.name, items: [{ item_id: foreign.id, quantity: 1 }] } })).status, 409);
  assert.equal((await admin('/kits/' + kit.id, { method: 'PUT', body: { name: '', items: [] } })).status, 400);
  const upd = await operator('/kits/' + kit.id, { method: 'PUT', body: { name: 'ערכת מרגמה', items: [{ item_id: barrel.id, quantity: 1 }, { item_id: general.id, quantity: 2 }] } });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.items.length, 2);
  assert.equal(upd.data.complete_available, 2);
  // ערכה נוספת, שם כפול נחסם, מחיקה
  const extra = await operator(`/platoons/${mortar.id}/kits`, { method: 'POST', body: { name: 'ערכת תצפית', items: [{ item_id: general.id, quantity: 1 }] } });
  assert.equal(extra.status, 201);
  assert.equal((await operator(`/platoons/${mortar.id}/kits`, { method: 'POST', body: { name: 'ערכת תצפית', items: [] } })).status, 409);
  assert.equal((await operator('/kits/' + extra.data.id, { method: 'DELETE' })).status, 204);
  // החתמה כיחידה אחת: השורות מסומנות בשם הערכה, ועוד פריט רגיל באותה חתימה
  const soldier = (await admin('/soldiers', { method: 'POST', body: { platoon_id: mortar.id, first_name: 'ערכה', last_name: 'בדיקה', personal_number: '7000901' } })).data;
  const r = await operator(`/soldiers/${soldier.id}/sign`, { method: 'POST', body: { notify: false, lines: [
    { item_id: barrel.id, serial: 'MB-1', kit_name: 'ערכת מרגמה' }, { item_id: general.id, quantity: 2, kit_name: 'ערכת מרגמה' }, { item_id: general.id, quantity: 1 }] } });
  assert.equal(r.status, 201);
  let eq = (await admin('/soldiers/' + soldier.id)).data.equipment;
  assert.equal(eq.filter((e) => e.kit_name === 'ערכת מרגמה').length, 2);
  assert.equal(eq.find((e) => e.item_id === general.id && !e.kit_name).quantity, 1);
  assert.equal((await admin('/soldiers/' + soldier.id)).data.kits[0].name, 'ערכת מרגמה');
  // שינוי שם הערכה מעדכן גם את מה שכבר חתום
  await operator('/kits/' + kit.id, { method: 'PUT', body: { name: 'ערכת מרגמה 81', items: upd.data.items.map((i) => ({ item_id: i.item_id, quantity: i.quantity })) } });
  eq = (await admin('/soldiers/' + soldier.id)).data.equipment;
  assert.equal(eq.filter((e) => e.kit_name === 'ערכת מרגמה 81').length, 2);
  // זיכוי פריט אחד מתוך הערכה
  const one = eq.find((e) => e.item_id === barrel.id);
  assert.equal((await operator(`/soldiers/${soldier.id}/return`, { method: 'POST', body: { lines: [{ assignment_id: one.assignment_id }], notify: false } })).status, 201);
  eq = (await admin('/soldiers/' + soldier.id)).data.equipment;
  assert.ok(!eq.some((e) => e.item_id === barrel.id));
  assert.equal(eq.filter((e) => e.kit_name).length, 1);
  assert.ok((await admin('/audit?category=update')).data.some((a) => a.action === 'platoon_kit'));
});

test('summon a soldier to come sign equipment: a short fixed WhatsApp message, journaled', async () => {
  const platoon = (await admin('/platoons')).data[1];
  const soldier = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'זימון', last_name: 'בדיקה', personal_number: '7000951', phone: '0521234567' } })).data;
  const r = await operator(`/soldiers/${soldier.id}/summon`, { method: 'POST', body: {} });
  assert.equal(r.status, 201);
  const body = r.data.message.body;
  assert.ok(body.includes('יש להגיע למפל"ג מסייעת לחתום על ציוד'));
  assert.ok(body.includes('זימון בדיקה'));
  assert.ok(!/מתי|איפה|הציוד:/.test(body));
  assert.ok(r.data.message.whatsapp_url);
  assert.ok((await admin(`/soldiers/${soldier.id}`)).data.messages.some((m) => m.body.includes('לחתום על ציוד')));
  assert.ok((await admin('/audit?category=message')).data.some((a) => a.action === 'summon' && a.details.includes('זימון בדיקה')));
  const noPhone = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'בלי', last_name: 'טלפון', personal_number: '7000952' } })).data;
  const r2 = await operator(`/soldiers/${noPhone.id}/summon`, { method: 'POST', body: {} });
  assert.equal(r2.data.message.status, 'no_phone');
  assert.ok(r2.data.message.body.includes('יש להגיע'));
});

test('wear (בלאי): separate from losses; return as worn, stock "worn" count, replaced / written off, from-stock marking', async () => {
  const platoon = (await admin('/platoons')).data[2];
  const soldier = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'בלאי', last_name: 'בדיקה', personal_number: '7000971', phone: '0521112233' } })).data;
  const bulk = (await admin('/items', { method: 'POST', body: { name: 'שק שינה בדיקה', category: 'בדיקה', quantity: 10 } })).data;
  const ser = (await admin('/items', { method: 'POST', body: { name: 'קסדה בדיקה', category: 'בדיקה', serialized: true, serials: ['H-1', 'H-2', 'H-3'] } })).data;
  await operator(`/soldiers/${soldier.id}/sign`, { method: 'POST', body: { notify: false, lines: [{ item_id: bulk.id, quantity: 3 }, { item_id: ser.id, serial: 'H-1' }] } });
  const eq = (await admin(`/soldiers/${soldier.id}`)).data.equipment;
  const eb = eq.find((e) => e.item_id === bulk.id), es = eq.find((e) => e.item_id === ser.id);
  // זיכוי: 2 שקי שינה בבלאי (מתוך 3 – אחד תקין), הקסדה בבלאי
  const r = await operator(`/soldiers/${soldier.id}/return`, { method: 'POST', body: { lines: [
    { assignment_id: eb.assignment_id, quantity: 2, wear: true }, { assignment_id: es.assignment_id, wear: true }] } });
  assert.equal(r.status, 201);
  assert.ok(r.data.message.body.includes('שק שינה בדיקה × 2 (בלאי)'));
  assert.ok(r.data.message.body.includes("קסדה בדיקה (צ' H-1) (בלאי)"));
  let b = (await admin(`/items/${bulk.id}`)).data;
  assert.deepEqual([b.total, b.assigned, b.worn, b.available], [10, 1, 2, 7]);
  let s = (await admin(`/items/${ser.id}`)).data;
  assert.deepEqual([s.total, s.worn, s.available], [3, 1, 2]);
  assert.ok(!(await admin(`/items/${ser.id}/available-serials`)).data.includes('H-1'));
  assert.ok(s.units.find((u) => u.serial === 'H-1').worn);
  // אין שום סימון אובדן
  const sol = (await admin(`/soldiers/${soldier.id}`)).data;
  assert.equal(sol.losses.length, 0);
  assert.ok(sol.journal.some((j) => j.action === 'wear'));
  assert.equal((await admin(`/platoons/${platoon.id}`)).data.soldiers.find((x) => x.id === soldier.id).items_lost, 0);
  assert.equal((await admin(`/platoons/${platoon.id}/report`)).data.wear_count, 3);
  // לא ניתן להחתים / להוציא יחידה בבלאי
  assert.equal((await operator(`/soldiers/${soldier.id}/sign`, { method: 'POST', body: { notify: false, lines: [{ item_id: ser.id, serial: 'H-1' }] } })).status, 409);
  assert.equal((await admin(`/items/${ser.id}/stock`, { method: 'POST', body: { remove_serials: ['H-1'] } })).status, 409);
  assert.equal((await admin(`/items/${ser.id}`, { method: 'DELETE' })).status, 409);
  // הודעות מערכת: רשימה וסיכום לפי פריט
  const al = (await admin('/alerts')).data;
  assert.equal(al.wear_summary.find((x) => x.item_id === bulk.id).quantity, 2);
  const wb = al.wear.find((w) => w.item_id === bulk.id), ws = al.wear.find((w) => w.item_id === ser.id);
  assert.equal(wb.source, 'return');
  assert.equal(wb.soldier_name, 'בלאי בדיקה');
  // נשלח להחלפה (לא חובה), הוחלף – סדרתי עם צ' חדש
  assert.equal((await operator(`/wear/${ws.id}/sent`, { method: 'POST', body: { note: 'גדוד' } })).data.status, 'sent');
  assert.equal((await operator(`/wear/${ws.id}/replaced`, { method: 'POST', body: {} })).status, 400);
  assert.equal((await operator(`/wear/${ws.id}/replaced`, { method: 'POST', body: { serial: 'H-2' } })).status, 409); // צ' שכבר קיים
  const rep = await operator(`/wear/${ws.id}/replaced`, { method: 'POST', body: { serial: 'H-9' } });
  assert.equal(rep.data.status, 'replaced');
  s = (await admin(`/items/${ser.id}`)).data;
  assert.deepEqual([s.total, s.worn, s.available], [3, 0, 3]);
  assert.ok(s.units.some((u) => u.serial === 'H-9') && !s.units.some((u) => u.serial === 'H-1'));
  assert.equal((await operator(`/wear/${ws.id}/replaced`, { method: 'POST', body: { serial: 'H-10' } })).status, 409); // לא פעמיים
  // כמותי: אחד מוחלף... רשומה אחת של 2 – נגרע
  const wo = await operator(`/wear/${wb.id}/written-off`, { method: 'POST', body: {} });
  assert.equal(wo.data.status, 'written_off');
  b = (await admin(`/items/${bulk.id}`)).data;
  assert.deepEqual([b.total, b.worn, b.available], [8, 0, 7]);
  // סימון בלאי במחסן (בלי חייל)
  assert.equal((await operator(`/items/${bulk.id}/wear`, { method: 'POST', body: { quantity: 99 } })).status, 409);
  const st = await operator(`/items/${bulk.id}/wear`, { method: 'POST', body: { quantity: 3, note: 'קרוע' } });
  assert.equal(st.status, 201);
  assert.equal(st.data.source, 'stock');
  b = (await admin(`/items/${bulk.id}`)).data;
  assert.deepEqual([b.total, b.worn, b.available], [8, 3, 4]);
  const rb = await operator(`/wear/${st.data.id}/replaced`, { method: 'POST', body: {} });
  assert.equal(rb.data.status, 'replaced');
  b = (await admin(`/items/${bulk.id}`)).data;
  assert.deepEqual([b.total, b.worn, b.available], [8, 0, 7]);
  assert.equal((await operator(`/items/${ser.id}/wear`, { method: 'POST', body: { serial: 'H-9' } })).status, 201);
  assert.equal((await operator(`/items/${ser.id}/wear`, { method: 'POST', body: { serial: 'H-9' } })).status, 409);
  const all = (await admin('/wear?all=1')).data.items.filter((w) => [bulk.id, ser.id].includes(w.item_id));
  assert.equal(all.length, 4);
  assert.equal((await admin('/wear')).data.items.filter((w) => [bulk.id, ser.id].includes(w.item_id)).length, 1);
  const log = (await admin('/audit?category=wear')).data.map((a) => a.action);
  for (const a of ['wear', 'wear_sent', 'wear_replaced', 'wear_written_off']) assert.ok(log.includes(a), a);
  // חלק מהכמות: לא תמיד מחליפים את כל הבלאי – הרשומה מתפצלת, והשאר נשאר ממתין
  const big = (await operator(`/items/${bulk.id}/wear`, { method: 'POST', body: { quantity: 5 } })).data;
  b = (await admin(`/items/${bulk.id}`)).data;
  assert.deepEqual([b.total, b.worn, b.available], [8, 5, 2]);
  assert.equal((await operator(`/wear/${big.id}/replaced`, { method: 'POST', body: { quantity: 6 } })).status, 400);
  assert.equal((await operator(`/wear/${big.id}/replaced`, { method: 'POST', body: { quantity: 0 } })).status, 400);
  const sentPart = (await operator(`/wear/${big.id}/sent`, { method: 'POST', body: { quantity: 3 } })).data;
  assert.equal(sentPart.quantity, 3);
  assert.equal(sentPart.status, 'sent');
  const repPart = (await operator(`/wear/${sentPart.id}/replaced`, { method: 'POST', body: { quantity: 2 } })).data;
  assert.deepEqual([repPart.quantity, repPart.status], [2, 'replaced']);
  assert.ok(repPart.sent_at, 'החלק שהוחלף שומר את תאריך המשלוח');
  b = (await admin(`/items/${bulk.id}`)).data;
  assert.deepEqual([b.total, b.worn, b.available], [8, 3, 4]);
  const pend = (await admin('/wear')).data.items.filter((w) => w.item_id === bulk.id).map((w) => [w.quantity, w.status]).sort();
  assert.deepEqual(pend, [[1, 'sent'], [2, 'pending']]);
  const offPart = (await operator(`/wear/${big.id}/written-off`, { method: 'POST', body: { quantity: 1 } })).data;
  assert.deepEqual([offPart.quantity, offPart.status], [1, 'written_off']);
  b = (await admin(`/items/${bulk.id}`)).data;
  assert.deepEqual([b.total, b.worn, b.available], [7, 2, 4]); // יחידה שחוקה נגרעה – הזמין לא משתנה
  // כשבוחרים את כל מה שנשאר – הרשומה עצמה מטופלת, בלי פיצול
  const last = (await operator(`/wear/${big.id}/replaced`, { method: 'POST', body: { quantity: 1 } })).data;
  assert.deepEqual([last.id, last.status], [big.id, 'replaced']);
  assert.equal((await operator(`/wear/${sentPart.id}/replaced`, { method: 'POST', body: {} })).data.status, 'replaced');
  assert.equal((await admin('/wear')).data.items.filter((w) => w.item_id === bulk.id).length, 0);
  assert.ok((await admin('/audit?category=wear')).data.some((a) => a.details.includes('2 מתוך 3')));
});

test('refill (מלא מחדש): message to the platoon sergeant, free text organized into lines, give / later, history on the platoon page', async () => {
  const platoon = (await admin('/platoons')).data[3];
  const sgt = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'סמל', last_name: 'מילוי', personal_number: '7000981', phone: '0529998877', role: 'סמל מחלקה' } })).data;
  const mags = (await admin('/items', { method: 'POST', body: { name: 'מחסנית מילוי', category: 'תחמושת', quantity: 20 } })).data;
  const bags = (await admin('/items', { method: 'POST', body: { name: 'שק גב מילוי', category: 'ציוד אישי', quantity: 4 } })).data;
  sent.length = 0;
  const r = await operator(`/platoons/${platoon.id}/refill`, { method: 'POST', body: { soldier_id: sgt.id } });
  assert.equal(r.status, 201);
  assert.ok(r.data.message.body.includes('דבר אליי, מה אתם צריכים?'));
  const url = sent[0].body.match(/http\S+\/r\/\S+/)[0];
  assert.match(await (await fetch(url)).text(), /דבר אליי, מה אתם צריכים\?/);
  assert.match(await (await fetch(url.replace(/\/r\/.*/, '/r/nope'))).text(), /אינו תקף/);
  // הסמל ממלא בחופשיות (טופס רגיל)
  const post = await fetch(url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ text: 'היי, צריכים:\n5 מחסניות מילוי\nשקי גב מילוי - 2\nכפפות\nמחסנית מילוי 3' }) });
  assert.equal(post.status, 303);
  assert.match(await (await fetch(url + '?sent=1')).text(), /הדרישות התקבלו/);
  let req = (await admin(`/refills/${r.data.request.id}`)).data;
  assert.equal(req.status, 'answered');
  assert.ok(req.answered_at && !req.answered_by);
  assert.deepEqual(req.lines.map((l) => [l.name, l.quantity, l.item_id]), [
    ['שק גב מילוי', 2, bags.id], ['מחסנית מילוי', 8, mags.id], ['כפפות', 1, null]]);
  // החלטות
  const [bagLine, magLine, gloves] = req.lines;
  req = (await operator(`/refill-lines/${magLine.id}`, { method: 'PUT', body: { decision: 'give' } })).data;
  req = (await operator(`/refill-lines/${gloves.id}`, { method: 'PUT', body: { decision: 'later' } })).data;
  assert.deepEqual(req.counts, { give: 1, later: 1, open: 1 });
  req = (await operator(`/refills/${req.id}/decide-all`, { method: 'POST', body: { decision: 'give' } })).data;
  assert.deepEqual(req.counts, { give: 2, later: 1, open: 0 });
  req = (await operator(`/refill-lines/${bagLine.id}`, { method: 'PUT', body: { quantity: 1 } })).data;
  assert.equal(req.lines.find((l) => l.id === bagLine.id).quantity, 1);
  // הסמל רואה מה יקבל
  const page = await (await fetch(url)).text();
  assert.match(page, /תקבלו/);
  assert.match(page, /לא לבינתיים/);
  // עדכון לסמל
  const upd = await operator(`/refills/${req.id}/message`, { method: 'POST' });
  assert.ok(upd.data.message.body.includes('✅ תקבלו:') && upd.data.message.body.includes('⏸ לא לבינתיים:'));
  // תוספת דרישות ידנית
  req = (await operator(`/refills/${req.id}/answer`, { method: 'POST', body: { text: 'עוד 2 מחסניות מילוי' } })).data;
  assert.equal(req.lines.filter((l) => l.item_id === mags.id).length, 2); // השורה הקודמת כבר הוחלטה – שורה חדשה
  // תיעוד בעמוד המחלקה
  const p = (await admin(`/platoons/${platoon.id}`)).data;
  assert.ok(p.refills.some((x) => x.id === req.id && x.created_at && x.answered_at));
  // באנר בדף הבית: יש שורה (התוספת) שממתינה להחלטה
  assert.ok((await admin('/summary')).data.refills_pending.some((x) => x.platoon_id === platoon.id && x.n === 1));
  // סגירה – הקישור מפסיק לקבל
  req = (await operator(`/refills/${req.id}/close`, { method: 'POST' })).data;
  assert.equal(req.status, 'closed');
  assert.match(await (await fetch(url)).text(), /הבקשה נסגרה/);
  const late = await fetch(url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'text=abc' });
  assert.equal(late.status, 409);
  assert.ok((await admin('/audit?category=refill')).data.some((a) => a.action === 'refill_answered' && !a.user_id));
});

test('refill payments: item for a soldier by full name, payment request on the soldier page, Bit message', async () => {
  const platoon = (await admin('/platoons')).data[5];
  const sgt = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'סמל', last_name: 'תשלום', personal_number: '7000982', phone: '0529998866', role: 'סמל מחלקה' } })).data;
  const buyer = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'יוסי', last_name: 'קונה', personal_number: '7000983', phone: '0529998855' } })).data;
  const r = (await operator(`/platoons/${platoon.id}/refill`, { method: 'POST', body: { soldier_id: sgt.id } })).data;
  assert.ok(r.message.body.includes('השם המלא של החייל'), 'ההודעה לסמל מסבירה איך לרשום פריט לחייל');
  let req = (await operator(`/refills/${r.request.id}/answer`, { method: 'POST', body: { text: 'פנס ראש טקטי - יוסי קונה\nכפפות טקטיות\nרצועה לנשק, יוסי קונה' } })).data;
  const lamp = req.lines.find((l) => l.raw_text.startsWith('פנס ראש טקטי'));
  const strap = req.lines.find((l) => l.raw_text.startsWith('רצועה לנשק'));
  assert.equal(lamp.for_soldier_id, buyer.id);
  assert.equal(strap.for_soldier_name, 'יוסי קונה');
  assert.equal(req.lines.find((l) => l.name === 'כפפות טקטיות').for_soldier_id, null);
  // בלי מספר ביט אי אפשר לדרוש תשלום; רק המנהל מגדיר אותו
  assert.equal((await operator(`/refill-lines/${lamp.id}/payment`, { method: 'POST', body: { amount: 45 } })).status, 409);
  assert.equal((await operator('/bit-payee', { method: 'PUT', body: { phone: '0521112233', name: 'נועה' } })).status, 403);
  assert.equal((await admin('/bit-payee', { method: 'PUT', body: { phone: '052-111-2233', name: 'נועה' } })).data.phone, '0521112233');
  // דרישת תשלום: עוברת לדף החייל, השורה מסומנת "יקבל", הודעה לחייל עם הסכום והביט
  sent.length = 0;
  const pay = await operator(`/refill-lines/${lamp.id}/payment`, { method: 'POST', body: { amount: '45', notify: true } });
  assert.equal(pay.status, 201);
  assert.equal(pay.data.payment.soldier_id, buyer.id);
  assert.equal(pay.data.request.lines.find((l) => l.id === lamp.id).decision, 'give');
  assert.ok(pay.data.message.body.includes('סה"כ לתשלום: 45 ₪') && pay.data.message.body.includes('052-1112233'));
  assert.equal(sent[0].phone, '0529998855');
  assert.equal((await operator(`/refill-lines/${lamp.id}/payment`, { method: 'POST', body: { amount: 45 } })).status, 409, 'אין שתי דרישות על אותה שורה');
  await operator(`/refill-lines/${strap.id}/payment`, { method: 'POST', body: { amount: 19.9 } });
  let soldier = (await operator(`/soldiers/${buyer.id}`)).data;
  assert.deepEqual(soldier.payments.map((p) => [p.item_name, p.amount, p.status]), [[strap.name, 19.9, 'open'], [lamp.name, 45, 'open']]);
  assert.ok((await operator(`/platoons/${platoon.id}`)).data.soldiers.find((s) => s.id === buyer.id).payments_open === 2);
  // תזכורת עם כל הפתוחות
  const remind = await operator(`/soldiers/${buyer.id}/payment-message`, { method: 'POST' });
  assert.ok(remind.data.message.body.includes('סה"כ לתשלום: 64.90 ₪'));
  // העדכון לסמל: מי צריך להעביר תשלום בביט ועל כמה
  const upd = (await operator(`/refills/${req.id}/message`, { method: 'POST' })).data.message.body;
  assert.ok(upd.includes('יוסי קונה – 64.90 ₪') && upd.includes('בביט ל-052-1112233 (נועה)'));
  // שולם / ביטול
  const lampPay = soldier.payments.find((p) => p.refill_line_id === lamp.id);
  assert.equal((await operator(`/payments/${lampPay.id}/paid`, { method: 'POST', body: { paid: true } })).data.status, 'paid');
  assert.equal((await operator(`/payments/${lampPay.id}/cancel`, { method: 'POST' })).status, 409);
  const strapPay = soldier.payments.find((p) => p.refill_line_id === strap.id);
  assert.equal((await operator(`/payments/${strapPay.id}/cancel`, { method: 'POST' })).data.status, 'cancelled');
  assert.equal((await operator(`/refill-lines/${lamp.id}`, { method: 'DELETE' })).status, 409, 'לא מוחקים שורה עם דרישת תשלום');
  soldier = (await operator(`/soldiers/${buyer.id}`)).data;
  assert.deepEqual(soldier.payments.map((p) => p.status), ['cancelled', 'paid']);
  assert.ok((await admin('/audit?category=payment')).data.some((a) => a.action === 'payment_paid'));
});

test('payment feedback: the sergeant confirms in his link that the soldier paid; only then purchase, then delivery to the platoon', async () => {
  const platoon = (await admin('/platoons')).data[5];
  const sgt = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'סמל', last_name: 'פידבק', personal_number: '7000991', phone: '0529998800', role: 'סמל מחלקה' } })).data;
  const buyer = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'דני', last_name: 'משלם', personal_number: '7000992', phone: '0529998811' } })).data;
  await admin('/bit-payee', { method: 'PUT', body: { phone: '0521112233', name: 'נועה' } });
  sent.length = 0;
  const r = (await operator(`/platoons/${platoon.id}/refill`, { method: 'POST', body: { soldier_id: sgt.id } })).data;
  const url = sent[0].body.match(/http\S+\/r\/\S+/)[0];
  const form = (body) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  await form({ text: 'כוונת השתקה מיוחדת - דני משלם' });
  let req = (await admin(`/refills/${r.request.id}`)).data;
  const line = req.lines[0];
  const pay = (await operator(`/refill-lines/${line.id}/payment`, { method: 'POST', body: { amount: 120 } })).data.payment;
  // לפני אישור תשלום – אין קנייה
  assert.equal((await operator(`/payments/${pay.id}/purchased`, { method: 'POST', body: {} })).status, 409);
  // העדכון לסמל מבקש ממנו לאשר בקישור
  const upd = (await operator(`/refills/${req.id}/message`, { method: 'POST' })).data.message.body;
  assert.ok(upd.includes('החייל שילם') && upd.includes(url));
  // עמוד הסמל: כפתור "שילם" לדרישה
  let page = await (await fetch(url)).text();
  assert.match(page, new RegExp(`name="paid" value="${pay.id}"`));
  // קישור של בקשה אחרת לא יכול לאשר את הדרישה
  const other = (await operator(`/platoons/${platoon.id}/refill`, { method: 'POST', body: { soldier_id: sgt.id } })).data;
  const otherUrl = sent.at(-1).body.match(/http\S+\/r\/\S+/)[0];
  assert.notEqual(other.request.id, r.request.id);
  const bad = await fetch(otherUrl, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `paid=${pay.id}` });
  assert.equal(bad.status, 404);
  // הסמל מאשר (גם אחרי שהבקשה נסגרה)
  await operator(`/refills/${req.id}/close`, { method: 'POST' });
  const ok = await form({ paid: String(pay.id) });
  assert.equal(ok.status, 303);
  assert.match(ok.headers.get('location'), /paid=1/);
  page = await (await fetch(url + '?paid=1')).text();
  assert.match(page, /עודכן שהתשלום התקבל/);
  let p = (await admin(`/soldiers/${buyer.id}`)).data.payments[0];
  assert.equal(p.status, 'paid');
  assert.equal(p.paid_source, 'sergeant');
  assert.equal(p.paid_by, null);
  assert.ok((await admin('/summary')).data.payments_to_buy >= 1);
  assert.ok((await admin('/payments?stage=fulfil')).data.some((x) => x.id === pay.id));
  // קנייה → העברה למחלקה, בסדר הזה
  assert.equal((await operator(`/payments/${pay.id}/delivered`, { method: 'POST', body: {} })).status, 409);
  assert.equal((await operator(`/payments/${pay.id}/purchased`, { method: 'POST', body: {} })).data.status, 'purchased');
  assert.equal((await operator(`/payments/${pay.id}/paid`, { method: 'POST', body: { paid: false } })).status, 409, 'אחרי קנייה לא מבטלים "שולם"');
  assert.equal((await operator(`/payments/${pay.id}/delivered`, { method: 'POST', body: {} })).data.status, 'delivered');
  assert.equal((await operator(`/payments/${pay.id}/purchased`, { method: 'POST', body: { on: false } })).status, 409);
  assert.ok(!(await admin('/payments?stage=fulfil')).data.some((x) => x.id === pay.id));
  assert.match(await (await fetch(url)).text(), /הועבר למחלקה/);
  // ביטול ההעברה מחזיר ל"נקנה"
  assert.equal((await operator(`/payments/${pay.id}/delivered`, { method: 'POST', body: { on: false } })).data.status, 'purchased');
  const audit = (await admin('/audit?category=payment')).data;
  assert.ok(audit.some((a) => a.action === 'payment_paid' && !a.user_id && a.details.includes('אישר בקישור')));
  assert.ok(audit.some((a) => a.action === 'payment_purchased') && audit.some((a) => a.action === 'payment_delivered'));
});

test('refill kind: logistic locked daily from 16:00 (Israel), operational 24/7 and sent only to the central manager on WhatsApp', async () => {
  const at = (day, hm) => israelLocalToDate(day, hm).getTime();
  globalThis.__maflagNow = at('2026-12-10', '09:30');
  try {
  const platoon = (await admin('/platoons')).data[6];
  const sgt = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'סמל', last_name: 'שעון', personal_number: '7000995', phone: '0529998822', role: 'סמל מחלקה' } })).data;
  sent.length = 0;
  const r = (await operator(`/platoons/${platoon.id}/refill`, { method: 'POST', body: { soldier_id: sgt.id } })).data.request;
  const url = sent[0].body.match(/http\S+\/r\/\S+/)[0];
  assert.ok(sent[0].body.includes('לוגיסטי') && sent[0].body.includes('עד 16:00') && sent[0].body.includes('מבצעי'));
  // 09:30 – לוגיסטי פתוח עד 16:00 של היום
  assert.equal(r.logistic_deadline.slice(0, 16), new Date(at('2026-12-10', '16:00')).toISOString().replace('T', ' ').slice(0, 16));
  assert.ok(r.logistic_open);
  const post = (body) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  let page = await (await fetch(url)).text();
  assert.match(page, /value="operational" required/);
  assert.match(page, /value="logistic" required>/);
  assert.equal((await post({ text: '2 אלונקות', kind: 'logistic' })).status, 303);
  let req = (await admin(`/refills/${r.id}`)).data;
  assert.equal(req.kind, 'logistic');
  assert.equal(req.urgent, null, 'לוגיסטי – לא נשלח למנהל המרכזי');
  // 16:00 בדיוק – לוגיסטי ננעל, מבצעי פתוח
  globalThis.__maflagNow = at('2026-12-10', '16:00');
  req = (await admin(`/refills/${r.id}`)).data;
  assert.equal(req.logistic_open, false);
  page = await (await fetch(url)).text();
  assert.match(page, /value="logistic" required disabled/);
  assert.match(page, /אחרי 16:00 אי אפשר לדרוש פריטים לוגיסטיים/);
  const late = await post({ text: 'מימייה', kind: 'logistic' });
  assert.equal(late.status, 409);
  assert.match(await late.text(), /16:00/);
  const opRes = await post({ text: '3 מחסניות', kind: 'operational' });
  assert.equal(opRes.status, 303);
  assert.match(opRes.headers.get('location'), /sent=1&op=1/);
  req = (await admin(`/refills/${r.id}`)).data;
  assert.equal(req.kind, 'operational');
  assert.deepEqual(req.lines.map((l) => l.kind).sort(), ['logistic', 'operational']);
  // מבצעי נשלח רק למנהל המרכזי – בוואטסאפ, לא כהתראה לכל המשתמשים
  assert.ok(req.urgent.url.startsWith('https://wa.me/972546544133?text='));
  const waText = decodeURIComponent(req.urgent.url.split('text=')[1]);
  assert.ok(waText.includes('מבצעי') && waText.includes(platoon.name) && waText.includes('מחסנית') && !waText.includes('אלונק'));
  page = await (await fetch(url + '?sent=1&op=1')).text();
  assert.match(page, /שליחה למנהל המרכזי בוואטסאפ/);
  assert.match(page, /href="https:\/\/wa\.me\/972546544133/);
  assert.doesNotMatch(await (await fetch(url + '?sent=1')).text(), /wa\.me/);
  assert.ok(!(await operator('/alerts')).data.notifications.some((n) => n.kind === 'refill_urgent'));
  // גם משתמש במערכת לא יכול להזין לוגיסטי אחרי 16:00; בקשה חדשה אפשר לשלוח בכל שעה
  assert.equal((await operator(`/refills/${r.id}/answer`, { method: 'POST', body: { text: 'שק שינה', kind: 'logistic' } })).status, 409);
  globalThis.__maflagNow = at('2026-12-10', '23:10');
  const p2 = (await admin('/platoons')).data[5];
  const s2 = (await admin('/soldiers', { method: 'POST', body: { platoon_id: p2.id, first_name: 'סמל', last_name: 'לילה', personal_number: '7000996', phone: '0529998823', role: 'סמל מחלקה' } })).data;
  const r2 = (await operator(`/platoons/${p2.id}/refill`, { method: 'POST', body: { soldier_id: s2.id } }));
  assert.equal(r2.status, 201);
  assert.equal(r2.data.request.logistic_open, false);
  // למחרת בבוקר – לוגיסטי נפתח שוב (גם לבקשה מאתמול)
  globalThis.__maflagNow = at('2026-12-11', '00:05');
  assert.equal((await admin(`/refills/${r.id}`)).data.logistic_open, true);
  assert.equal((await post({ text: 'מימייה', kind: 'logistic' })).status, 303);
  // אחרי החלטה על הדרישה המבצעית – אין יותר מה לשלוח למנהל המרכזי
  const op = req.lines.find((l) => l.kind === 'operational');
  await operator(`/refill-lines/${op.id}`, { method: 'PUT', body: { decision: 'give' } });
  assert.equal((await admin(`/refills/${r.id}`)).data.urgent, null);
  } finally { globalThis.__maflagNow = MORNING; }
});

test('on the way ("בדרך אליך"): ready items go out to the platoon, the sergeant confirms arrival in his link, and the system shows it', async () => {
  const platoon = (await admin('/platoons')).data[4];
  const sgt = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'סמל', last_name: 'משלוח', personal_number: '7000997', phone: '0529998833', role: 'סמל מחלקה' } })).data;
  const buyer = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'רועי', last_name: 'קונה', personal_number: '7000998', phone: '0529998844' } })).data;
  await admin('/bit-payee', { method: 'PUT', body: { phone: '0521112233', name: 'נועה' } });
  sent.length = 0;
  const r = (await operator(`/platoons/${platoon.id}/refill`, { method: 'POST', body: { soldier_id: sgt.id } })).data.request;
  const url = sent[0].body.match(/http\S+\/r\/\S+/)[0];
  const form = (body) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  await form({ text: '2 אלונקות\nמימייה\nפנס מיוחד - רועי קונה', kind: 'logistic' });
  let req = (await admin(`/refills/${r.id}`)).data;
  assert.equal(req.lines.length, 3);
  // לפני "יקבל" – אין מה לשלוח
  assert.equal((await operator(`/refills/${r.id}/ship`, { method: 'POST' })).status, 409);
  const forBuyer = req.lines.find((l) => l.for_soldier_id === buyer.id);
  const notNow = req.lines.find((l) => l !== forBuyer); // אחד הפריטים – "לא לבינתיים" (משלוח חלקי)
  for (const l of req.lines) await operator(`/refill-lines/${l.id}`, { method: 'PUT', body: { decision: l === notNow ? 'later' : 'give' } });
  const pay = (await operator(`/refill-lines/${forBuyer.id}/payment`, { method: 'POST', body: { amount: 50 } })).data.payment;
  req = (await admin(`/refills/${r.id}`)).data;
  // פריט שנקנה עבור חייל יוצא רק אחרי שנקנה
  assert.ok(!req.to_ship.includes(forBuyer.id));
  assert.equal(req.waiting_purchase, 1);
  const ready = req.to_ship.slice();
  assert.ok(ready.length >= 1);
  sent.length = 0;
  const out = await operator(`/refills/${r.id}/ship`, { method: 'POST' });
  assert.equal(out.status, 201);
  const msg = out.data.message.body;
  assert.ok(msg.includes('בדרך אליך') && msg.includes('נא אשר הגעת הציוד') && msg.includes(url));
  // משלוח חלקי: מה שסומן "לא לבינתיים" לא יוצא, וההודעה אומרת לסמל; פריט שממתין לקנייה – "יגיע בהמשך"
  const laterLine = req.lines.find((l) => l.decision === 'later');
  assert.ok(laterLine && !out.data.shipment.lines.some((l) => l.id === laterLine.id));
  assert.ok(msg.includes('לא לבינתיים') && msg.split('לא לבינתיים')[1].includes(laterLine.name));
  assert.ok(msg.includes('יגיע בהמשך') && msg.split('יגיע בהמשך')[1].includes(forBuyer.name));
  assert.equal(out.data.shipment.lines.length, ready.length);
  assert.equal(out.data.shipment.received_at, null);
  req = out.data.request;
  assert.deepEqual(req.to_ship, []);
  // פריט שיצא נעול
  assert.equal((await operator(`/refill-lines/${ready[0]}`, { method: 'PUT', body: { decision: 'later' } })).status, 409);
  assert.equal((await operator(`/refill-lines/${ready[0]}`, { method: 'DELETE' })).status, 409);
  // עמוד הסמל: "בדרך אליך" עם כפתור אישור
  let page = await (await fetch(url)).text();
  assert.match(page, /בדרך אליך/);
  assert.match(page, new RegExp(`name="arrived" value="${out.data.shipment.id}"`));
  assert.match(page, /🚚 בדרך/);
  // קישור של בקשה אחרת לא יכול לאשר
  const other = (await operator(`/platoons/${platoon.id}/refill`, { method: 'POST', body: { soldier_id: sgt.id } })).data;
  const otherUrl = other.message.refill_url ?? sent.at(-1).body.match(/http\S+\/r\/\S+/)[0];
  const bad = await fetch(otherUrl, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `arrived=${out.data.shipment.id}` });
  assert.equal(bad.status, 404);
  // שליחה חוזרת עד שמתקבל אישור
  sent.length = 0;
  const again = await operator(`/refill-shipments/${out.data.shipment.id}/resend`, { method: 'POST' });
  assert.equal(again.status, 201);
  assert.ok(again.data.message.body.includes('בדרך אליך') && again.data.message.body.includes(url));
  assert.equal(again.data.shipment.resent_count, 1);
  assert.ok(again.data.shipment.last_resent_at);
  assert.equal(sent.length, 1);
  assert.equal((await operator(`/refill-shipments/${out.data.shipment.id}/resend`, { method: 'POST' })).data.shipment.resent_count, 2);
  // הסמל מאשר שהגיע
  const ok = await form({ arrived: String(out.data.shipment.id) });
  assert.equal(ok.status, 303);
  assert.match(ok.headers.get('location'), /arrived=1/);
  page = await (await fetch(url + '?arrived=1')).text();
  assert.match(page, /עודכן במערכת שהציוד הגיע/);
  assert.match(page, /✓ הגיע/);
  assert.doesNotMatch(page, /name="arrived"/);
  req = (await admin(`/refills/${r.id}`)).data;
  assert.ok(req.shipments[0].received_at);
  // אחרי האישור – אין שליחה חוזרת
  assert.equal((await operator(`/refill-shipments/${out.data.shipment.id}/resend`, { method: 'POST' })).status, 409);
  assert.equal((await operator('/refill-shipments/99999/resend', { method: 'POST' })).status, 404);
  // אישור כפול – לא משנה כלום
  assert.equal((await form({ arrived: String(out.data.shipment.id) })).status, 303);
  // הפריט שנקנה עבור החייל: אחרי תשלום וקנייה – יוצא במשלוח שני ומסומן "הועבר למחלקה"
  await form({ paid: String(pay.id) });
  await operator(`/payments/${pay.id}/purchased`, { method: 'POST', body: {} });
  req = (await admin(`/refills/${r.id}`)).data;
  assert.deepEqual(req.to_ship, [forBuyer.id]);
  const out2 = (await operator(`/refills/${r.id}/ship`, { method: 'POST' })).data;
  assert.equal(out2.request.shipments.length, 2);
  assert.equal((await admin(`/soldiers/${buyer.id}`)).data.payments[0].status, 'delivered');
  // יומן הפעולות
  const rows = (await admin('/audit')).data;
  assert.ok(rows.some((e) => e.action === 'refill_shipped'));
  assert.ok(rows.some((e) => e.action === 'refill_received' && e.details.includes('אישר בקישור שהציוד הגיע')));
});

test('signature transfer ("החלפת חתימות"): items move to another soldier; the giver gets a return message, the receiver a sign message', async () => {
  const { data: units } = await admin('/platoons');
  const drones = units.find((p) => p.name === 'רחפנים');
  const snipers = units.find((p) => p.name === 'צלפים');
  const dPage = (await operator(`/platoons/${drones.id}`)).data;
  const mk = async (first, platoon) => (await operator('/soldiers', { method: 'POST',
    body: { first_name: first, last_name: 'העברה', platoon_id: platoon.id, phone: '0521234567' } })).data;
  const giver = await mk('מוסר', drones);
  const receiver = await mk('מקבל', drones);
  const outsider = await mk('זר', snipers);
  const items = (await operator('/items')).data;
  const rifle = items.find((i) => i.serialized && !i.platoon_id && i.available > 0);
  const canteen = items.find((i) => i.name === 'מימייה');
  const drone = dPage.equipment.find((i) => i.name === 'רחפן');
  const [rs] = (await operator(`/items/${rifle.id}/available-serials`)).data;
  const [ds] = (await operator(`/items/${drone.id}/available-serials`)).data;
  assert.equal((await operator(`/soldiers/${giver.id}/sign`, { method: 'POST',
    body: { lines: [{ item_id: rifle.id, serial: rs }, { item_id: canteen.id, quantity: 3 }, { item_id: drone.id, serial: ds }] } })).status, 201);
  const eq = (await operator(`/soldiers/${giver.id}`)).data.equipment;
  const aRifle = eq.find((e) => e.serial === rs);
  const aCanteen = eq.find((e) => e.item_id === canteen.id);
  const aDrone = eq.find((e) => e.serial === ds);
  assert.equal(aDrone.item_platoon_id, drones.id);
  const stockBefore = (await operator('/items')).data.find((i) => i.id === canteen.id).available;

  // ציוד ייעודי לא עובר לחייל ממחלקה אחרת – וכלום לא זז
  const wrong = await operator(`/soldiers/${giver.id}/transfer`, { method: 'POST',
    body: { to_soldier_id: outsider.id, lines: [{ assignment_id: aRifle.assignment_id }, { assignment_id: aDrone.assignment_id }] } });
  assert.equal(wrong.status, 409, JSON.stringify(wrong.data));
  assert.equal((await operator(`/soldiers/${giver.id}`)).data.equipment.length, 3);
  // לא לאותו חייל, ולא בלי פריטים
  assert.equal((await operator(`/soldiers/${giver.id}/transfer`, { method: 'POST', body: { to_soldier_id: giver.id, lines: [{ assignment_id: aRifle.assignment_id }] } })).status, 400);
  assert.equal((await operator(`/soldiers/${giver.id}/transfer`, { method: 'POST', body: { to_soldier_id: receiver.id, lines: [] } })).status, 400);

  sent.length = 0;
  const res = await operator(`/soldiers/${giver.id}/transfer`, { method: 'POST',
    body: { to_soldier_id: receiver.id, note: 'החלפת עמדה', lines: [{ assignment_id: aRifle.assignment_id }, { assignment_id: aCanteen.assignment_id, quantity: 2 }, { assignment_id: aDrone.assignment_id }] } });
  assert.equal(res.status, 201);
  // החייל המוסר – הודעת זיכוי (בלי קישור אישור); המקבל – הודעת חתימה רגילה עם קישור אישור
  assert.equal(sent.length, 2);
  assert.match(res.data.from_message.body, /זוכית|זיכוי/);
  assert.equal(res.data.from_message.confirm_url, null);
  assert.ok(res.data.to_message.confirm_url);
  assert.match(res.data.to_message.body, new RegExp(rs));
  assert.equal(res.data.from_message.phone, sent[0].phone);

  const g = res.data.soldier.equipment;
  assert.equal(g.length, eq.length - 2);
  assert.ok(!g.some((e) => e.serial === rs || e.serial === ds));
  assert.equal(g.find((e) => e.item_id === canteen.id).quantity, aCanteen.quantity - 2);
  const r = res.data.to_soldier.equipment;
  assert.ok(r.some((e) => e.serial === rs));
  assert.ok(r.some((e) => e.serial === ds));
  assert.ok(r.find((e) => e.item_id === canteen.id).quantity >= 2);
  // המלאי הזמין לא משתנה – הציוד עבר מיד ליד
  assert.equal((await operator('/items')).data.find((i) => i.id === canteen.id).available, stockBefore);
  // ביומן: זיכוי, חתימה והחלפת חתימות
  const audit = (await admin('/audit')).data;
  assert.ok(audit.some((a) => a.action === 'transfer' && a.details.includes('החלפת עמדה')));
  assert.ok((await operator(`/soldiers/${giver.id}`)).data.journal.some((j) => j.action === 'return'));
});

test('category rename: renames the category on all its items; merging into an existing one; journaled', async () => {
  const items = (await operator('/items')).data;
  const cat = items.find((i) => i.category && i.category !== 'כללי').category;
  const n = items.filter((i) => i.category === cat).length;
  const res = await operator('/categories/rename', { method: 'POST', body: { from: cat, to: 'קטגוריה חדשה' } });
  assert.equal(res.status, 200);
  assert.equal(res.data.changed, n);
  const after = (await operator('/items')).data;
  assert.ok(!after.some((i) => i.category === cat));
  assert.equal(after.filter((i) => i.category === 'קטגוריה חדשה').length, n);
  assert.equal((await operator('/categories/rename', { method: 'POST', body: { from: 'אין כזו', to: 'x' } })).status, 404);
  assert.equal((await operator('/categories/rename', { method: 'POST', body: { from: 'קטגוריה חדשה', to: '  ' } })).status, 400);
  assert.ok((await admin('/audit')).data.some((a) => a.action === 'category_rename' && a.details.includes('קטגוריה חדשה')));
  // החזרה לשם המקורי
  assert.equal((await operator('/categories/rename', { method: 'POST', body: { from: 'קטגוריה חדשה', to: cat } })).status, 200);
});

test('inventory list carries serial numbers (with holder) so the inventory can be searched by serial', async () => {
  const items = (await operator('/items')).data;
  const rifle = items.find((i) => i.serialized && i.units.some((u) => u.soldier_id));
  const held = rifle.units.find((u) => u.soldier_id);
  assert.ok(held.serial && held.holder);
  assert.ok(items.filter((i) => !i.serialized).every((i) => i.units === undefined));
  assert.ok(rifle.units.some((u) => !u.soldier_id));
});

test('main categories: several items move together into "ציוד לוחם"; journaled', async () => {
  const items = (await operator('/items')).data.slice(0, 3);
  const res = await operator('/items/category', { method: 'POST', body: { ids: items.map((i) => i.id), category: 'ציוד לוחם' } });
  assert.equal(res.status, 200);
  assert.equal(res.data.changed, 3);
  const after = (await operator('/items')).data;
  assert.equal(after.filter((i) => i.category === 'ציוד לוחם').length, 3);
  assert.equal((await operator('/items/category', { method: 'POST', body: { ids: [], category: 'ציוד לוחם' } })).status, 400);
  assert.ok((await admin('/audit')).data.some((a) => a.action === 'item_update' && a.details.includes('ציוד לוחם')));
  for (const i of items) await operator(`/items/${i.id}`, { method: 'PUT', body: { category: i.category } });
});

test('refill delete: only with the central admin login code; lines, shipments and unpaid payments go, paid ones stay; journaled', async () => {
  const platoon = (await admin('/platoons')).data[4];
  const sgt = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'סמל', last_name: 'מחיקה', personal_number: '7300991', phone: '0529990011', role: 'סמל מחלקה' } })).data;
  const buyer = (await admin('/soldiers', { method: 'POST', body: { platoon_id: platoon.id, first_name: 'רון', last_name: 'מוחק', personal_number: '7300992', phone: '0529990022' } })).data;
  const r = (await operator(`/platoons/${platoon.id}/refill`, { method: 'POST', body: { soldier_id: sgt.id } })).data;
  const token = r.message.body.match(/\/r\/([\w-]+)/)[1];
  const req = (await operator(`/refills/${r.request.id}/answer`, { method: 'POST', body: { text: 'פנס מחיקה - רון מוחק\nכובע מחיקה - רון מוחק\nכפפות' } })).data;
  const [a, b] = req.lines.filter((l) => l.for_soldier_id === buyer.id);
  const p1 = (await operator(`/refill-lines/${a.id}/payment`, { method: 'POST', body: { amount: 30 } })).data.payment;
  await operator(`/refill-lines/${b.id}/payment`, { method: 'POST', body: { amount: 20 } });
  await operator(`/payments/${p1.id}/paid`, { method: 'POST', body: {} });

  // בלי קוד / קוד שגוי / הסיסמה של המשתמש עצמו – לא נמחק
  assert.equal((await operator(`/refills/${r.request.id}/delete`, { method: 'POST', body: {} })).status, 403);
  assert.equal((await operator(`/refills/${r.request.id}/delete`, { method: 'POST', body: { password: 'nope' } })).status, 403);
  assert.equal((await operator(`/refills/${r.request.id}/delete`, { method: 'POST', body: { password: 'david-pass' } })).status, 403);
  assert.equal((await operator(`/refills/${r.request.id}`)).status, 200);

  // משתמש רגיל מוחק עם קוד המנהל המרכזי
  const del = await operator(`/refills/${r.request.id}/delete`, { method: 'POST', body: { password: 'admin-pass-1' } });
  assert.equal(del.status, 200);
  assert.equal(del.data.lines, 3);
  assert.equal(del.data.cancelled_payments, 1);
  assert.equal((await operator(`/refills/${r.request.id}`)).status, 404);
  assert.ok(!(await operator(`/platoons/${platoon.id}`)).data.refills.some((x) => x.id === r.request.id));
  assert.match(await (await fetch(base.replace(/\/api$/, '') + `/r/${token}`)).text(), /אינו תקף/);
  const pays = (await admin(`/soldiers/${buyer.id}`)).data.payments;
  assert.equal(pays.find((x) => x.id === p1.id).status, 'paid', 'הדרישה ששולמה נשארת');
  assert.ok(pays.filter((x) => x.id !== p1.id).every((x) => x.status === 'cancelled'), 'דרישה שלא שולמה בוטלה');
  assert.ok((await admin('/audit')).data.some((x) => x.action === 'refill_deleted' && x.details.includes(platoon.name)));
});
