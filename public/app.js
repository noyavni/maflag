// ממשק ימ"ח מסייעת – אפליקציית עמוד יחיד ללא תלויות.
import { platoonArt } from './art.js';
import { GREETING, senderSignature, senderFirstName } from './sender.js';
import { readXlsxRows, rosterFromRows } from './roster.js';
import { israelNow, israelLocalToDate, gregorianWithDay, hebrewDate, holidayOn, nextHoliday, weekdayOf, splitDuration, todayInIsrael } from './calendar.js';

const view = document.getElementById('view');
/** גרסת "תצוגה בלבד" (view.html): רואים הכל, אין שום אפשרות עריכה. */
const READ_ONLY = !!window.MAFLAG_READONLY;
if (READ_ONLY) document.body.classList.add('read-only');
const modal = document.getElementById('modal');
const modalBody = document.getElementById('modal-body');

// ---------- כלים ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// תבנית HTML בטוחה: כל ערך מוצפן (escape) אלא אם הוא תוצאה של html`` אחרת או סומן במפורש ב-raw().
class SafeHtml {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
const html = (strings, ...values) =>
  new SafeHtml(strings.reduce((out, s, i) => out + s + (i < values.length ? renderValue(values[i]) : ''), ''));
function renderValue(v) {
  if (Array.isArray(v)) return v.map(renderValue).join('');
  if (v instanceof SafeHtml) return v.s;
  return esc(v);
}
const raw = (s) => new SafeHtml(String(s));

async function api(path, options = {}) {
  const res = await fetch('/api' + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const changed = options.method && options.method !== 'GET' && !path.startsWith('/auth/');
  if (res.status === 204) {
    if (changed) refreshAlerts();
    return null;
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/auth/')) {
    currentUser = null;
    showAuth();
    throw new Error(data.error || 'נדרשת התחברות');
  }
  if (!res.ok) throw new Error(data.error || `שגיאה ${res.status}`);
  // כל שינוי (החתמה, זיכוי, עדכון מלאי...) עשוי ליצור הודעת מערכת על מלאי
  if (changed) refreshAlerts();
  return data;
}

// ---------- מצב מלאי והודעות מערכת ----------
const LOW_STOCK = 5; // 5 יחידות זמינות ומטה = כתום; 0 = אדום
const stockLevelOf = (i) => (i.available <= 0 ? 'out' : i.available <= LOW_STOCK ? 'low' : 'ok');
const stockRowClass = (i) => ({ out: 'stock-out', low: 'stock-low' })[stockLevelOf(i)] ?? '';
function stockCell(i) {
  const level = stockLevelOf(i);
  if (level === 'out') return html`<span class="badge out" title="אזל מהמלאי">0 · אזל</span>`;
  if (level === 'low') return html`<span class="badge warn" title="מלאי נמוך: ${LOW_STOCK} יחידות ומטה">${i.available}</span>`;
  return String(i.available);
}
const alertText = (n) => (n.kind === 'stock_out'
  ? `${n.item_name} אזל מהמלאי (0 מתוך ${n.total})`
  : `מלאי נמוך: ${n.item_name} – נותרו ${n.available} יחידות זמינות מתוך ${n.total}`);

let lastUnread = null;
async function refreshAlerts() {
  if (!currentUser) return;
  try {
    const st = await api('/alerts/status');
    const badge = document.getElementById('alerts-count');
    badge.hidden = !st.unread;
    badge.textContent = st.unread;
    badge.classList.toggle('out', st.out > 0);
    if (lastUnread !== null && st.unread > lastUnread && !location.hash.startsWith('#/alerts')) {
      toast(`התקבלה הודעת מערכת חדשה על מלאי (${st.unread} שלא נקראו) – ראו "הודעות מערכת"`);
    }
    lastUnread = st.unread;
  } catch { /* לא מפריע לעבודה */ }
}
setInterval(refreshAlerts, 20000);

let toastTimer;
function toast(text, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.className = 'toast' + (isError ? ' error' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), isError ? 6000 : 3000);
}

// בטלפון: כל טבלה עטופה בתיבה שגוללת לצדדים, כדי שהעמוד עצמו לא יתרחב מעבר למסך
function wrapTables(root) {
  root.querySelectorAll('table').forEach((t) => {
    if (t.parentElement.classList.contains('table-scroll')) return;
    const box = document.createElement('div');
    box.className = 'table-scroll';
    t.replaceWith(box);
    box.appendChild(t);
  });
}
// באנר "מלא מחדש": מגיעים ישר לתיעוד בעמוד המחלקה
document.addEventListener('click', (e) => {
  if (e.target.closest?.('[data-scroll-refills]')) sessionStorage.setItem('maflag-scroll', 'refills');
  if (e.target.closest?.('[data-scroll-buy]')) sessionStorage.setItem('maflag-scroll', 'buy');
});
const tableObserver = new MutationObserver(() => { wrapTables(view); wrapTables(modalBody); });
tableObserver.observe(view, { childList: true, subtree: true });
tableObserver.observe(modalBody, { childList: true, subtree: true });

function openModal(content) {
  modalBody.innerHTML = content;
  if (!modal.open) modal.showModal(); // חלון שכבר פתוח – רק מחליפים את התוכן
  modalBody.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => modal.close()));
}

// כל הזמנים נשמרים ב-UTC ומוצגים בשעון ישראל, כולל שניות.
/** חלון אישור בתוך הדף (במקום confirm של הדפדפן). */
function askConfirm(text, okLabel = 'אישור') {
  return new Promise((resolve) => {
    openModal(html`<p style="font-size:1.05rem">${text}</p>
      <div class="actions"><button class="danger" id="ask-ok">${okLabel}</button><button class="secondary" id="ask-cancel">ביטול</button></div>`);
    const done = (v) => { modal.close(); resolve(v); };
    document.getElementById('ask-ok').onclick = () => done(true);
    document.getElementById('ask-cancel').onclick = () => done(false);
    modal.addEventListener('cancel', () => resolve(false), { once: true });
  });
}

/** חלון קלט בתוך הדף (במקום prompt של הדפדפן). */
function askText(title, label, type = 'text') {
  return new Promise((resolve) => {
    openModal(html`<h2>${title}</h2><form id="ask-form" class="stack">
      <label>${label}<input name="v" type="${type}" required autocomplete="new-password"></label>
      <div class="actions"><button type="submit">שמירה</button><button type="button" class="secondary" id="ask-cancel">ביטול</button></div></form>`);
    const form = document.getElementById('ask-form');
    form.v.focus();
    form.onsubmit = (e) => { e.preventDefault(); modal.close(); resolve(form.v.value); };
    document.getElementById('ask-cancel').onclick = () => { modal.close(); resolve(null); };
    modal.addEventListener('cancel', () => resolve(null), { once: true });
  });
}

/** השוואת טקסט לחיפוש: בלי הבדלי אותיות גדולות, גרש/גרשיים ורווחים כפולים. */
const normalize = (t) => String(t ?? '').toLowerCase().replace(/["'׳״`]/g, '').replace(/\s+/g, ' ').trim();

const fmtDate = (s) => {
  if (!s) return '';
  const d = new Date(s.replace(' ', 'T') + 'Z');
  return d.toLocaleString('he-IL', {
    timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
};
const fmtShekel = (n) => `${Number.isInteger(Number(n)) ? Number(n) : Number(n).toFixed(2)} ₪`;
const fmtPhone = (p) => (!p ? '—' : p.length === 10 ? `${p.slice(0, 3)}-${p.slice(3)}` : p);
const fullName = (s) => `${s.first_name} ${s.last_name}`;
const itemLabel = (r) => `${r.item_name}${r.serial ? ` (צ' ${r.serial})` : ''}`;
const TYPE_LABEL = { sign: 'חתימה', return: 'זיכוי', stock: 'מלאי' };
const ACTION_LABEL = {
  sign: ['חתימה', 'sign'], transfer: ['🔄 החלפת חתימות', 'sign'], category_rename: ['✏️ שינוי שם קטגוריה', 'stock'], return: ['זיכוי', 'return'], stock: ['עדכון מלאי', 'stock'],
  soldier_create: ['הוספת חייל', ''], soldier_update: ['עדכון פרטים', ''], soldier_delete: ['מחיקת חייל', 'low'],
  item_create: ['פריט חדש', 'stock'], item_update: ['עריכת פריט', 'stock'], item_delete: ['מחיקת פריט', 'low'],
  schedule_update: ['יום גיוס/שחרור', 'confirm'], loss: ['אובדן ציוד', 'low'], loss_cancel: ['ביטול אובדן', ''], loss_judged: ['נשפט / לא נשפט', ''], loss_received: ['פריט שאבד התקבל', 'confirm'], loss_unreceived: ['ביטול קבלה', 'low'], platoon_kit: ['ערכה מחלקתית', ''], summon: ['זימון לחתימה', 'confirm'],
  refill_sent: ['🔄 מלא מחדש – נשלח', 'refill'], refill_answered: ['🔄 הסמל מילא', 'refill'], refill_decision: ['🔄 החלטה', 'refill'], refill_closed: ['🔄 מלא מחדש – נסגר', 'refill'],
  refill_shipped: ['🚚 יצא למחלקה', 'refill'], refill_deleted: ['🗑️ בקשה נמחקה', 'low'], refill_received: ['✅ הסמל אישר הגעה', 'confirm'],
  payment_request: ['💳 דרישת תשלום', 'pay'], payment_paid: ['💳 שולם', 'confirm'], payment_unpaid: ['💳 ביטול "שולם"', ''], payment_cancel: ['💳 דרישה בוטלה', 'low'], payment_message: ['💳 הודעת תשלום', 'pay'], bit_payee: ['💳 מספר ביט', ''],
  payment_purchased: ['🛒 נקנה', 'stock'], payment_delivered: ['📦 הועבר למחלקה', 'confirm'], payment_stage_undo: ['↩ ביטול שלב', ''], payment_undo: ['↩ ביטול שלב', ''],
  wear: ['🔧 בלאי', 'wear'], wear_sent: ['🔧 נשלח להחלפה', 'wear'], wear_replaced: ['🔧 בלאי הוחלף', 'wear'], wear_written_off: ['🔧 בלאי נגרע', 'wear'],
  platoon_update: ['עדכון מחלקה', ''], kit_update: ['ציוד לוחם מלא', 'stock'], broadcast: ['הודעה כללית', 'sign'],
  message: ['הודעה', ''], login: ['כניסה', ''], logout: ['יציאה', ''],
  confirm: ['אישור החייל', 'confirm'],
  user_create: ['הגדרת משתמש', ''], user_update: ['עדכון משתמש', ''], password_change: ['שינוי סיסמה', ''],
};
const actionBadge = (a) => html`<span class="badge ${(ACTION_LABEL[a] ?? [])[1] ?? ''}">${(ACTION_LABEL[a] ?? [a])[0]}</span>`;
let currentUser = null;
const STATUS_LABEL = { sent: 'נשלחה', simulated: window.MAFLAG_DEMO ? 'הדמיה' : 'בוואטסאפ', failed: 'נכשלה' };

/** כוכב צהוב = החייל אישר את הציוד; שעון חול = ממתין לאישור החייל. */
function confirmBox(s) {
  const mark = confirmMark(s, true);
  if (!mark) return 'אין ציוד בחתימה';
  return s.confirm_status === 'pending'
    ? html`${mark}<button type="button" class="small secondary reply-confirm edit-only" data-reply-confirm>החייל השיב "מאשר" בוואטסאפ ★</button>`
    : mark;
}

function confirmMark(s, withText = false) {
  if (s.confirm_status === 'confirmed') {
    const t = `החייל אישר את הציוד ב-${fmtDate(s.confirmed_at)}`;
    return html`<span class="star" title="${t}" aria-label="${t}">★</span>${withText ? html`<span class="confirm-text">${t}</span>` : ''}`;
  }
  if (s.confirm_status === 'pending') {
    const t = `ממתין לאישור החייל${s.pending_since ? ` (נשלח ${fmtDate(s.pending_since)})` : ''}`;
    return html`<span class="pending-mark" title="${t}" aria-label="${t}">⏳</span>${withText ? html`<span class="confirm-text">${t}</span>` : ''}`;
  }
  return '';
}

// רענון תקופתי של סימוני האישור, כדי שהכוכב יופיע מיד כשהחייל מאשר.
let pollTimer;
let tickTimer; // שעון ישראל ושעון העצר במסך הראשי
function startPoll(fn, ms = 8000) {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (!document.hidden) fn().catch(() => {}); }, ms);
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

// ---------- ניתוב ----------
const routes = [
  [/^#?\/?$/, renderHome, 'home'],
  [/^#\/platoon\/(\d+)$/, renderPlatoon, 'home'],
  [/^#\/soldier\/(\d+)$/, renderSoldier, 'home'],
  [/^#\/inventory$/, renderInventory, 'inventory'],
  [/^#\/item\/(\d+)$/, renderItem, 'inventory'],
  [/^#\/log(?:\?.*)?$/, renderLog, 'log'],
  [/^#\/messages$/, renderMessages, 'messages'],
  [/^#\/alerts$/, renderAlerts, 'alerts'],
  [/^#\/users$/, renderUsers, 'users'],
  [/^#\/search\/(.*)$/, renderSearch, ''],
  [/^#\/c\//, async () => {}, ''], // קישור אישור של חייל (בהדגמה מוצג מעל המערכת)
];

async function router(opts) {
  if (!currentUser) return;
  const keepScroll = opts?.keepScroll === true, y = window.scrollY;
  const hash = location.hash || '#/';
  for (const [re, fn, nav] of routes) {
    const m = hash.match(re);
    if (!m) continue;
    document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
    clearInterval(pollTimer);
    clearInterval(tickTimer);
    if (modal.open) modal.close(); // חלון פתוח לא נשאר מעל עמוד אחר
    try {
      await fn(...m.slice(1));
    } catch (err) {
      view.innerHTML = html`<div class="panel">${err.message}</div>`;
    }
    window.scrollTo(0, keepScroll ? y : 0);
    return;
  }
  view.innerHTML = '<div class="panel">העמוד לא נמצא</div>';
}
window.addEventListener('hashchange', router);
// בגרסה המשותפת: משתמש אחר שינה נתונים – מציגים מחדש את אותו עמוד, באותו מקום גלילה
window.addEventListener('maflag:refresh', () => { router({ keepScroll: true }); refreshAlerts(); });

document.getElementById('search').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = e.target.q.value.trim();
  if (q) location.hash = '#/search/' + encodeURIComponent(q);
});

// ---------- דף הבית ----------
// ---------- יום גיוס, יום שחרור, שעון עצר ולוח שנה ישראלי ----------
const fmtCount = (n) => String(n).padStart(2, '0');

function dateCard(kind, day, time) {
  if (!day) return html`<div class="date-card"><div class="date-label">${kind}</div><div class="date-main">טרם נקבע</div></div>`;
  const holiday = holidayOn(day);
  const diff = Math.round((Date.parse(day + 'T12:00:00Z') - Date.parse(todayInIsrael() + 'T12:00:00Z')) / 864e5);
  return html`
    <div class="date-card">
      <div class="date-label">${kind}</div>
      <div class="date-main">${gregorianWithDay(day)}</div>
      <div class="date-sub">${time && time !== '00:00' ? html`בשעה <b class="mono">${time}</b> · ` : ''}${hebrewDate(day)}</div>
      <div class="date-tags">
        ${holiday ? html`<span class="badge dedicated">${holiday}</span>` : ''}
        ${weekdayOf(day) === 6 ? html`<span class="badge dedicated">שבת</span>` : ''}
        <span class="badge">${diff === 0 ? 'היום' : diff > 0 ? `בעוד ${diff} ימים` : `לפני ${-diff} ימים`}</span>
      </div>
    </div>`;
}

function servicePanel(sch) {
  const isAdmin = currentUser.role === 'admin';
  return html`
    <section class="panel service-panel">
      <div class="il-strip" title="שעון ולוח שנה של מדינת ישראל">
        <span class="il-clock mono" id="il-time"></span>
        <span id="il-greg"></span>
        <span id="il-heb"></span>
        <span id="il-holiday" class="il-holiday"></span>
      </div>

      <div class="countdown">
        <div class="cd-title" id="cd-title"></div>
        <div class="cd-digits">
          ${[['d', 'ימים'], ['h', 'שעות'], ['m', 'דקות'], ['s', 'שניות']].map(([k, l]) => html`
            <div class="cd-box"><div class="cd-num mono" id="cd-${k}">--</div><div class="cd-unit">${l}</div></div>`)}
        </div>
        <div class="cd-progress"><div class="cd-bar" id="cd-bar"></div></div>
        <div class="cd-note sub" id="cd-note"></div>
      </div>

      <div class="grid two dates">
        ${dateCard('יום גיוס', sch.enlist_date, sch.enlist_time)}
        ${dateCard('יום שחרור', sch.release_date, sch.release_time)}
      </div>

      <div class="actions service-actions edit-only">
        <button id="broadcast">הודעה לכל הקליינטים</button>
        ${isAdmin ? html`
          <button class="secondary" id="edit-schedule">עריכת יום גיוס ויום שחרור</button>
          <button class="secondary" id="import-soldiers">ייבוא חיילים מאקסל</button>`
          : html`<span class="sub" style="margin:0">רק המנהל יכול לעדכן את יום הגיוס ויום השחרור.</span>`}
        ${sch.updated_by ? html`<span class="sub" style="margin:0">עודכן לאחרונה ע"י ${sch.updated_by} · ${fmtDate(sch.updated_at)}</span>` : ''}
      </div>
    </section>`;
}

function bindServicePanel(sch, platoons) {
  const $ = (id) => document.getElementById(id);
  const enlist = sch.enlist_date ? israelLocalToDate(sch.enlist_date, sch.enlist_time) : null;
  const release = sch.release_date ? israelLocalToDate(sch.release_date, sch.release_time) : null;
  let lastDay = '';
  const tick = () => {
    if (!$('il-time')) return clearInterval(tickTimer);
    const now = new Date();
    const il = israelNow(now);
    $('il-time').textContent = il.time;
    if (il.day !== lastDay) {
      lastDay = il.day;
      $('il-greg').textContent = il.gregorian;
      $('il-heb').textContent = il.hebrew;
      const next = nextHoliday(il.day);
      $('il-holiday').textContent = il.holiday ? `היום: ${il.holiday}` : il.shabbat ? 'שבת שלום'
        : next ? `${next.name} בעוד ${next.inDays} ימים (${gregorianWithDay(next.day)})` : '';
    }
    const set = (d) => { $('cd-d').textContent = d.days; $('cd-h').textContent = fmtCount(d.hours); $('cd-m').textContent = fmtCount(d.minutes); $('cd-s').textContent = fmtCount(d.seconds); };
    if (!enlist || !release) {
      $('cd-title').textContent = 'שעון העצר יפעל אחרי שייקבעו יום גיוס ויום שחרור';
      return;
    }
    const total = release - enlist;
    const totalDays = Math.ceil(total / 864e5);
    if (now < enlist) {
      set(splitDuration(total));
      const d = splitDuration(enlist - now);
      $('cd-title').textContent = 'משך השירות – השעון יתחיל לרוץ ביום הגיוס';
      $('cd-note').textContent = `עד יום הגיוס: ${d.days} ימים, ${fmtCount(d.hours)}:${fmtCount(d.minutes)}:${fmtCount(d.seconds)}`;
      $('cd-bar').style.width = '0%';
    } else if (now < release) {
      set(splitDuration(release - now));
      const pct = ((now - enlist) / total) * 100;
      $('cd-title').textContent = 'נותרו עד יום השחרור';
      $('cd-note').textContent = `יום ${Math.floor((now - enlist) / 864e5) + 1} מתוך ${totalDays} · עברו ${pct.toFixed(1)}% מהשירות`;
      $('cd-bar').style.width = pct.toFixed(2) + '%';
    } else {
      set(splitDuration(0));
      $('cd-title').textContent = 'יום השחרור הגיע! תודה על השירות';
      $('cd-note').textContent = `${totalDays} ימי שירות`;
      $('cd-bar').style.width = '100%';
    }
  };
  tick();
  clearInterval(tickTimer);
  tickTimer = setInterval(tick, 1000);
  $('edit-schedule')?.addEventListener('click', () => editSchedule(sch));
  $('broadcast')?.addEventListener('click', () => broadcastDialog(sch, platoons));
  $('import-soldiers')?.addEventListener('click', () => importDialog(platoons));
}

// ---------- ייבוא חיילים מאקסל ----------
/** הקובץ נקרא בדפדפן בלבד; למערכת נשלחים רק מחלקה, שם, מספר אישי וטלפון (בלי ת.ז. ותפקיד). */
function importDialog(platoons) {
  const current = platoons.reduce((n, p) => n + p.soldier_count + (p.guardian_count ?? 0), 0);
  openModal(html`
    <h2>ייבוא חיילים מאקסל</h2>
    <p class="sub">קובץ xlsx עם עמודות "מחלקה", "מספר אישי", "שם פרטי", "שם משפחה" ואם יש – "טלפון".
      ת.ז. ותפקיד לא מיובאים. מחלקות 5–9: 5 רחפנים, 6 פת"ן, 7 מרגמות, 8 גיל, 9 צלפים; מפל"ג; חפ"ק מ"פ/סמ"פ ← חפ"ק.</p>
    <form id="import-form" class="stack">
      <label>קובץ אקסל<input type="file" name="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required></label>
      <fieldset class="stack" style="border:0;padding:0;margin:0">
        <label class="check"><input type="radio" name="mode" value="replace" checked>
          החלפה: מחיקת כל ${current} החיילים הנוכחיים והכנסת הרשימה מהקובץ (מלאכים שומרים נשארים)</label>
        <label class="check"><input type="radio" name="mode" value="merge">
          הוספה ועדכון בלבד (חיילים קיימים לפי מספר אישי מתעדכנים, למשל להוספת טלפונים)</label>
      </fieldset>
      <div id="import-preview"></div>
      <div class="actions"><button type="submit" id="import-go" disabled>ייבוא</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('import-form');
  const preview = document.getElementById('import-preview');
  const go = document.getElementById('import-go');
  let roster = null;
  const show = () => {
    if (!roster) return;
    const by = {};
    for (const s of roster.soldiers) by[s.platoon] = (by[s.platoon] ?? 0) + 1;
    const replace = form.mode.value === 'replace';
    preview.innerHTML = html`
      <table><thead><tr><th>מחלקה</th><th class="num">חיילים</th></tr></thead><tbody>
        ${Object.entries(by).map(([name, n]) => html`<tr><td>${name}${platoons.some((p) => p.name === name) ? '' : ' (מחלקה חדשה)'}</td><td class="num">${n}</td></tr>`)}
        <tr><td><b>סה"כ</b></td><td class="num"><b>${roster.soldiers.length}</b></td></tr></tbody></table>
      ${roster.problems.length ? html`<div class="warn-box" style="margin-top:8px"><b>${roster.problems.length} שורות לא ייובאו</b> (אפשר להוסיף אותם ידנית אחר כך):
        <ul style="margin:6px 0 0">${roster.problems.map((p) => html`<li>שורה ${p.line}: ${p.name || '—'} – ${p.reason}</li>`)}</ul></div>` : ''}
      ${roster.soldiers.some((s) => !s.personal_number) ? html`<p class="sub" style="margin-top:8px">ייובאו בלי מספר אישי (להשלים בהמשך):
        ${roster.soldiers.filter((s) => !s.personal_number).map((s) => `${s.first_name} ${s.last_name}`).join(', ')}.</p>` : ''}
      ${roster.hasPhone ? '' : html`<p class="warn-box" style="margin-top:8px">בקובץ אין עמודת טלפון: החיילים ייובאו בלי מספר טלפון, ולא ניתן יהיה לשלוח להם הודעות עד שיתווסף מספר
        (בעמוד החייל, או בייבוא נוסף של קובץ עם עמודת "טלפון" במצב "הוספה ועדכון").</p>`}
      ${replace && current ? html`<p class="warn-box" style="margin-top:8px;background:#fde2e1;border-color:#e0a3a0">
        כל ${current} החיילים הנוכחיים שאינם בקובץ יימחקו. ציוד שבחתימתם יחזור למחסן. היסטוריית הפעולות נשמרת.</p>` : ''}`;
    go.disabled = !roster.soldiers.length;
    go.className = replace ? 'danger' : '';
    go.textContent = replace ? `מחיקת החיילים הנוכחיים וייבוא ${roster.soldiers.length} חיילים` : `ייבוא ${roster.soldiers.length} חיילים`;
  };
  form.file.addEventListener('change', async () => {
    roster = null;
    go.disabled = true;
    const file = form.file.files[0];
    if (!file) return;
    preview.innerHTML = html`<p class="sub">קורא את הקובץ...</p>`;
    try {
      roster = rosterFromRows(await readXlsxRows(await file.arrayBuffer()), platoons.map((p) => p.name));
      show();
    } catch (err) {
      preview.innerHTML = html`<p class="warn-box">${err.message || 'לא ניתן לקרוא את הקובץ'}</p>`;
    }
  });
  form.querySelectorAll('[name=mode]').forEach((r) => r.addEventListener('change', show));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!roster?.soldiers.length) return;
    go.disabled = true;
    go.textContent = 'מייבא...';
    try {
      const rows = roster.soldiers.map(({ line, platoon, first_name, last_name, personal_number, phone }) => ({ line, platoon, first_name, last_name, personal_number, phone }));
      const r = await api('/soldiers/import', { method: 'POST', body: { rows, replace: form.mode.value === 'replace' } });
      const skipped = [...roster.problems, ...r.skipped];
      await router({ keepScroll: true }); // מרענן את המסך שמתחת לחלון התוצאה
      openModal(html`
        <h2>הייבוא הסתיים ✓</h2>
        <ul>
          <li>${r.added} חיילים נוספו${r.updated ? `, ${r.updated} עודכנו` : ''}.</li>
          ${r.removed ? html`<li>${r.removed} חיילים קודמים נמחקו${r.returned_units ? ` (${r.returned_units} פריטים חזרו למחסן)` : ''}.</li>` : ''}
          ${r.platoons_created ? html`<li>נוספו ${r.platoons_created} מחלקות חדשות.</li>` : ''}
          ${r.without_phone ? html`<li>${r.without_phone} חיילים בלי מספר טלפון – יש להשלים כדי לשלוח להם הודעות.</li>` : ''}
        </ul>
        ${skipped.length ? html`<div class="warn-box"><b>לא יובאו (להוסיף ידנית):</b>
          <ul style="margin:6px 0 0">${skipped.map((p) => html`<li>שורה ${p.line}: ${p.name || '—'} – ${p.reason}</li>`)}</ul></div>` : ''}
        <div class="actions" style="margin-top:12px"><button data-close>סגירה</button></div>`);
    } catch (err) {
      toast(err.message, true);
      show();
    }
  });
}

function editSchedule(sch) {
  openModal(html`
    <h2>עריכת יום גיוס ויום שחרור</h2>
    <form id="schedule-form" class="stack">
      <fieldset class="date-field"><legend>יום גיוס</legend>
        <div class="row"><label>תאריך<input type="date" name="enlist_date" required value="${sch.enlist_date ?? ''}"></label>
          <label>שעה<input type="time" name="enlist_time" value="${sch.enlist_time ?? '08:00'}"></label></div>
        <div class="sub date-preview" data-for="enlist_date"></div>
      </fieldset>
      <fieldset class="date-field"><legend>יום שחרור</legend>
        <div class="row"><label>תאריך<input type="date" name="release_date" required value="${sch.release_date ?? ''}"></label>
          <label>שעה<input type="time" name="release_time" value="${sch.release_time ?? '16:00'}"></label></div>
        <div class="sub date-preview" data-for="release_date"></div>
      </fieldset>
      <p class="sub" style="margin:0">השעות לפי שעון ישראל. השינוי יירשם ביומן הפעולות ויוצג לכל המשתמשים.</p>
      <div class="actions"><button type="submit">שמירה</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('schedule-form');
  const preview = () => form.querySelectorAll('.date-preview').forEach((el) => {
    const v = form[el.dataset.for].value;
    const h = v && holidayOn(v);
    el.textContent = v ? `${gregorianWithDay(v)} · ${hebrewDate(v)}${h ? ` · ${h}` : ''}${weekdayOf(v) === 6 ? ' · שבת' : ''}` : '';
  });
  form.addEventListener('input', preview);
  preview();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/schedule', { method: 'PUT', body: formData(form) });
      modal.close();
      toast('יום הגיוס ויום השחרור עודכנו');
      renderHome();
    } catch (err) { toast(err.message, true); }
  });
}

const BROADCAST_TOKENS = ['{שם}', '{שם מלא}', '{מחלקה}', '{תפקיד}', '{יום גיוס}', '{יום שחרור}'];
const DEFAULT_BROADCAST = 'תזכורת: יום הגיוס נקבע ל{יום גיוס}.\nנא להגיע בזמן עם כל הציוד האישי.';

function broadcastDialog(sch, platoons) {
  const total = platoons.reduce((n, p) => n + p.soldier_count, 0);
  openModal(html`
    <h2>הודעה לכל הקליינטים</h2>
    <form id="bc-form" class="stack">
      <label>תוכן ההודעה
        <textarea name="text" rows="6" maxlength="1000" required>${DEFAULT_BROADCAST}</textarea></label>
      <div class="bc-tokens"><span class="sub" style="margin:0">הוספת פרט אישי:</span>
        ${BROADCAST_TOKENS.map((t) => html`<button type="button" class="small secondary" data-token="${t}">${t}</button>`)}</div>
      <fieldset class="bc-units"><legend>נמענים</legend>
        <label class="check"><input type="checkbox" id="bc-all" checked> כל הקליינטים (${total})</label>
        ${platoons.map((p) => html`<label class="check"><input type="checkbox" name="platoon" value="${p.id}" data-count="${p.soldier_count}" checked> ${p.name} (${p.soldier_count})</label>`)}
      </fieldset>
      <div><div class="sub" style="margin:0 0 4px">תצוגה מקדימה (לדוגמה):</div><div class="msg-preview" id="bc-preview"></div></div>
      <div class="actions"><button type="submit" id="bc-send">שליחה</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('bc-form');
  const boxes = [...form.querySelectorAll('input[name=platoon]')];
  const all = document.getElementById('bc-all');
  const when = (d, t) => (d ? `${gregorianWithDay(d)}${t && t !== '00:00' ? ` בשעה ${t}` : ''} (${hebrewDate(d)})` : 'טרם נקבע');
  const update = () => {
    const chosen = boxes.filter((b) => b.checked);
    const n = chosen.reduce((k, b) => k + Number(b.dataset.count), 0);
    all.checked = chosen.length === boxes.length;
    document.getElementById('bc-send').textContent = `שליחה ל-${n} חיילים`;
    document.getElementById('bc-send').disabled = n === 0;
    const unit = platoons.find((p) => String(p.id) === chosen[0]?.value)?.name ?? '';
    document.getElementById('bc-preview').textContent = GREETING + '\n' + form.text.value
      .replaceAll('{שם מלא}', 'ישראל ישראלי').replaceAll('{שם}', 'ישראל').replaceAll('{מחלקה}', unit).replaceAll('{תפקיד}', 'לוחם')
      .replaceAll('{יום גיוס}', when(sch.enlist_date, sch.enlist_time)).replaceAll('{יום שחרור}', when(sch.release_date, sch.release_time))
      + '\n\n' + senderSignature(currentUser?.display_name);
  };
  all.addEventListener('change', () => { boxes.forEach((b) => (b.checked = all.checked)); update(); });
  form.addEventListener('input', (e) => { if (e.target !== all) update(); });
  // מיקום הסמן האחרון בתיבת הטקסט; לפני שהמשתמש לחץ בה – סוף ההודעה
  const ta = form.text;
  let caret = [ta.value.length, ta.value.length];
  const saveCaret = () => { caret = [ta.selectionStart, ta.selectionEnd]; };
  ['keyup', 'mouseup', 'input', 'select'].forEach((ev) => ta.addEventListener(ev, saveCaret));
  form.querySelectorAll('[data-token]').forEach((b) => b.addEventListener('click', () => {
    const [from, to] = caret;
    ta.value = ta.value.slice(0, from) + b.dataset.token + ta.value.slice(to);
    const at = from + b.dataset.token.length;
    ta.focus();
    ta.selectionStart = ta.selectionEnd = at;
    caret = [at, at];
    update();
  }));
  update();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ids = boxes.filter((b) => b.checked).map((b) => Number(b.value));
    const btn = document.getElementById('bc-send');
    btn.disabled = true;
    btn.textContent = 'שולח...';
    try {
      const result = await api('/broadcast', { method: 'POST', body: { text: form.text.value, platoon_ids: ids.length === boxes.length ? [] : ids } });
      showBroadcastResult(result);
    } catch (err) { toast(err.message, true); update(); }
  });
}

function showBroadcastResult(r) {
  const manual = r.channel === 'simulated';
  openModal(html`
    <h2>ההודעה הכללית ${manual ? 'מוכנה' : 'נשלחה'}</h2>
    <p>${window.MAFLAG_DEMO
      ? `בגרסת ההדגמה לא נשלחות הודעות אמיתיות. ${r.count} ההודעות נשמרו ב"הודעות לחיילים" ונרשמו ביומן הפעולות.`
      : manual
        ? (window.MAFLAG_SHARED ? `${r.count} הודעות אישיות מוכנות, חתומות בשמך. שלחו כל הודעה בוואטסאפ בלחיצה.`
          : `${r.count} הודעות אישיות מוכנות. שליחה אוטומטית לא הוגדרה, לכן אפשר לשלוח כל הודעה בוואטסאפ בלחיצה (לצורך שליחה אוטומטית יש להגדיר Twilio, ראו README).`)
        : `נשלחו ${r.sent} מתוך ${r.count} הודעות בוואטסאפ${r.failed ? `, ${r.failed} נכשלו` : ''}.`}
      נמענים: ${r.scope}.</p>
    ${r.missing_phone?.length ? html`<p class="warn-box">${r.missing_phone.length} חיילים בלי מספר טלפון במערכת לא קיבלו את ההודעה:
      ${r.missing_phone.join(', ')}.</p>` : ''}
    <div class="bc-results">
      ${r.messages.map((m) => html`
        <div class="bc-row">
          <span><b>${m.soldier_name}</b> <span class="sub">· ${m.platoon_name} · <span class="mono">${fmtPhone(m.phone)}</span></span></span>
          ${manual && !window.MAFLAG_DEMO
            ? waButtons(m.whatsapp_url, m.body, true)
            : html`<span class="badge ${m.status}">${STATUS_LABEL[m.status] ?? m.status}</span>`}
        </div>`)}
    </div>
    <details style="margin-top:10px"><summary>ההודעה שנשלחה לחייל הראשון</summary><div class="msg-preview">${r.messages[0]?.body ?? ''}</div></details>
    <div class="actions" style="margin-top:12px"><button class="secondary" data-close>סגירה</button></div>`);
  modalBody.querySelectorAll('[data-wa]').forEach((a) => a.addEventListener('click', () => {
    a.textContent = 'נפתח ✓';
    a.classList.add('secondary');
  }));
}

/** ברכה לפי השעה בישראל */
function dayGreeting() {
  const h = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false }));
  return h >= 5 && h < 12 ? 'בוקר טוב' : h < 17 ? 'צהריים טובים' : h < 21 ? 'ערב טוב' : 'לילה טוב';
}

async function renderHome() {
  const [summary, platoons, schedule] = await Promise.all([api('/summary'), api('/platoons'), api('/schedule')]);
  view.innerHTML = html`
    <div class="home-hero">
      <img class="home-logo" src="logo.png" alt="סמל ימ&quot;ח מסייעת">
      <div>
        ${READ_ONLY ? html`<div class="greet">${dayGreeting()} 👋 <span class="role-chip view-chip">👁️ תצוגה בלבד</span></div>`
          : html`<div class="greet">${dayGreeting()}, <b>${senderFirstName(currentUser?.display_name)}</b> 👋
          <span class="role-chip ${currentUser?.role === 'admin' ? 'admin' : ''}">${currentUser?.role === 'admin' ? 'מנהל מרכזי' : 'משתמש'}</span></div>`}
        <h1 class="home-title">ימ"ח מסייעת <span class="home-motto"><span class="motto-dash">- </span>עד הניצחון - עם הביצים</span></h1>
        <p class="sub">${summary.soldiers} חיילים ב-${platoons.length} מחלקות. בחר מחלקה כדי לנהל את החיילים ואת הציוד שבחתימתם.</p>
      </div>
    </div>
    ${currentUser?.role === 'admin' ? html`<a class="pending-banner" id="pending-users-banner" href="#/users" ${pendingUsers ? '' : raw('hidden')}>
      👤 <b>${pendingUsers === 1 ? 'בקשת הרשמה אחת ממתינה' : `${pendingUsers} בקשות הרשמה ממתינות`}</b> לאישורך – לחצו לאישור או דחייה</a>` : ''}
    ${stockBanners(summary)}
    ${servicePanel(schedule)}
    <div class="grid cards">
      ${platoons.map((p) => html`
        <a class="panel card unit-card" href="#/platoon/${p.id}">
          ${raw(platoonArt(p.name))}
          <div class="unit-name">${p.name}</div>
          <div class="meta">${p.soldier_count} חיילים · ${p.items_signed} פריטים בחתימה</div>
          ${p.guardian_count ? html`<div class="meta guardian">${raw(WINGS_SVG)} ${p.guardian_count === 1 ? 'מלאך שומר' : `${p.guardian_count} מלאכים שומרים`}</div>` : ''}
          ${p.dedicated_items ? html`<div class="meta">${p.dedicated_items} סוגי ציוד ייעודי</div>` : ''}
          ${p.pending_confirmations ? html`<div class="meta">⏳ ${p.pending_confirmations} ממתינים לאישור</div>` : ''}
        </a>`)}
    </div>
    ${summary.message_channel === 'simulated' && !window.MAFLAG_DEMO && !window.MAFLAG_SHARED ? html`
      <p class="sub" style="margin-top:24px">הודעות לחיילים פועלות במצב הדמיה: כל הודעה נשמרת ביומן ההודעות, ואפשר לשלוח אותה בוואטסאפ בלחיצה. לשליחת SMS אוטומטית יש להגדיר חשבון Twilio (ראו README).</p>` : ''}`;
  bindRowLinks();
  bindServicePanel(schedule, platoons);
  showInstallBanner();
  if (currentUser?.role === 'admin') refreshPendingUsers();
}

function bindRowLinks(root = view) {
  root.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', (e) => {
    if (e.target.closest('button, input, a, select')) return;
    location.hash = tr.dataset.href;
  }));
}

// ---------- מחלקה ----------
function soldierFields(s = {}) {
  return html`
    <div class="row">
      <label>שם פרטי<input name="first_name" required value="${s.first_name ?? ''}"></label>
      <label>שם משפחה<input name="last_name" required value="${s.last_name ?? ''}"></label>
    </div>
    <div class="row">
      <label>מספר אישי<input name="personal_number" inputmode="numeric" pattern="\\d{7}" maxlength="7" value="${s.personal_number ?? ''}"></label>
      <label>תעודת זהות (לא חובה)<input name="id_number" inputmode="numeric" pattern="\\d{5,9}" maxlength="9" value="${s.id_number ?? ''}"></label>
      <label>טלפון נייד<input name="phone" inputmode="tel" placeholder="05X-XXXXXXX" value="${s.phone ? fmtPhone(s.phone) : ''}"></label>
    </div>
    <label>תפקיד<input name="role" list="roles" maxlength="40" placeholder="לדוגמה: מ&quot;כ, צלף, מפעיל רחפן" value="${s.role ?? ''}"></label>
    <datalist id="roles">${ROLE_SUGGESTIONS.map((r) => html`<option value="${r}">`)}</datalist>`;
}

// "מלאך שומר": מופיע ברשימת המחלקה, לא נספר במצבה ולא מקבל הודעות כלליות
const GUARDIAN_ROLE = 'מלאך שומר';
const isGuardian = (s) => s.role === GUARDIAN_ROLE;
// כנפי מלאך עם הילה
const WINGS_SVG = `<svg class="wings" viewBox="0 0 64 40" aria-hidden="true">
  <ellipse cx="32" cy="7" rx="9" ry="3" fill="none" stroke="#c9a227" stroke-width="2"/>
  <g fill="#fff8e1" stroke="#c9a227" stroke-width="1.6" stroke-linejoin="round">
    <path d="M30 16 C22 8 10 8 2 14 C8 15 11 17 12 19 C6 19 4 22 3 25 C9 24 12 25 13 27 C9 28 8 31 8 34 C16 31 26 27 30 20 Z"/>
    <path d="M34 16 C42 8 54 8 62 14 C56 15 53 17 52 19 C58 19 60 22 61 25 C55 24 52 25 51 27 C55 28 56 31 56 34 C48 31 38 27 34 20 Z"/>
  </g></svg>`;
const ROLE_SUGGESTIONS = [GUARDIAN_ROLE, 'מפקד מחלקה', 'סמל', 'מ"כ', 'לוחם', 'קשר', 'חובש', 'נהג', 'מקלען', 'נגביסט', 'צלף', 'מכוון צלף',
  'מפעיל רחפן', 'טכנאי רחפנים', 'תצפיתן', 'מפקד צוות', 'כוונן', 'טען', 'יורה גיל', 'עוזר יורה', 'מפקד רכב', 'אפסנאי', 'רס"פ', 'סמב"צ'];
const roleText = (s) => (isGuardian(s) ? html`<span class="guardian">${raw(WINGS_SVG)} מלאך שומר</span>` : s.role || '—');

/** החתמה ישירה של פריט ייעודי מעמוד היחידה על אחד מחיילי היחידה. */
async function signDedicated(p, item) {
  const serials = item.serialized ? await api(`/items/${item.id}/available-serials`) : [];
  openModal(html`
    <h2>החתמה: ${item.name}</h2>
    <p class="sub" style="margin-bottom:12px">ציוד ייעודי של ${p.name} · זמין: ${stockCell(item)}</p>
    <form id="ded-sign" class="stack">
      <label>חייל
        <select name="soldier_id" required>
          <option value="">בחרו חייל מ${p.name}</option>
          ${p.soldiers.filter((x) => !isGuardian(x)).map((x) => html`<option value="${x.id}">${fullName(x)}${x.role ? ` – ${x.role}` : ''}</option>`)}
        </select></label>
      ${item.serialized
        ? html`<label>מספר סידורי<select name="serial" required>${serials.map((x) => html`<option value="${x}">${x}</option>`)}</select></label>`
        : html`<label>כמות<input name="quantity" type="number" min="1" max="${item.available}" value="1" required></label>`}
      <label>הערה (לא חובה)<input name="note" maxlength="200"></label>
      <div class="actions"><button type="submit">החתם</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  document.getElementById('ded-sign').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    const line = item.serialized ? { item_id: item.id, serial: d.serial } : { item_id: item.id, quantity: Number(d.quantity) };
    e.target.querySelector('button[type=submit]').disabled = true;
    try {
      const result = await api(`/soldiers/${d.soldier_id}/sign`, { method: 'POST', body: { lines: [line], note: d.note } });
      modal.close();
      await renderPlatoon(p.id);
      showMessageResult(`${item.name} נחתם על ${fullName(result.soldier)}`, result.message);
    } catch (err) {
      toast(err.message, true);
      e.target.querySelector('button[type=submit]').disabled = false;
    }
  });
}

/** דו"ח ציוד של המחלקה כקובץ PDF: ציוד מחלקתי וציוד בחתימת כל חייל, עם סמל הפלוגה. */
async function exportPlatoonReport(p, btn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'מכין דו"ח...';
  try {
    const [{ platoonReportPdf }, report] = await Promise.all([import('./report-pdf.js'), api(`/platoons/${p.id}/report`)]);
    const nowUtc = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const blob = await platoonReportPdf(report, {
      user: currentUser?.display_name, logoUrl: 'logo.png', fmtDate, nowText: fmtDate(nowUtc).slice(0, -3), unitTitle: 'ימ"ח מסייעת · פלוגה מסייעת',
    });
    const day = fmtDate(nowUtc).replace(/[, ].*$/, '');
    showPdfModal(blob, `דוח ציוד ${p.name.replace(/["'״׳]/g, '')} ${day}.pdf`, `maflag-report-${p.id}-${nowUtc.slice(0, 10)}.pdf`);
  } catch (err) {
    console.error(err);
    toast(err.message || 'לא ניתן להפיק את הדו"ח', true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

/** דו"ח PDF על פריט שאבד. */
async function exportLossReport(lossId, btn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '...';
  try {
    const [{ lossReportPdf }, data] = await Promise.all([import('./report-pdf.js'), api(`/losses/${lossId}/report`)]);
    const nowUtc = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const blob = await lossReportPdf(data, {
      user: currentUser?.display_name, logoUrl: 'logo.png', fmtDate, nowText: fmtDate(nowUtc).slice(0, -3), unitTitle: 'ימ"ח מסייעת · פלוגה מסייעת',
    });
    showPdfModal(blob, `דוח אובדן ${data.loss.item_name} ${data.soldier.name}.pdf`.replace(/["'״׳]/g, ''), `maflag-loss-${lossId}.pdf`);
  } catch (err) {
    console.error(err);
    toast(err.message || 'לא ניתן להפיק את הדו"ח', true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

/** חלון הדו"ח המוכן: שיתוף / הורדה / פתיחה. downloadName באנגלית – יש דפדפנים שמוחקים שם קובץ בעברית. */
function showPdfModal(blob, fileName, downloadName) {
  {
    const file = new File([blob], fileName, { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const canShare = isPhone() && navigator.canShare?.({ files: [file] });
    openModal(html`
      <h2>הדו"ח מוכן 📄</h2>
      <p>${fileName} · ${Math.max(1, Math.round(blob.size / 1024))} KB</p>
      <div class="actions" style="margin-top:12px">
        ${canShare ? html`<button id="report-share">שיתוף / שמירה</button>` : ''}
        <a class="btn ${canShare ? 'secondary' : ''}" href="${url}" download="${downloadName}" id="report-download">הורדת הקובץ</a>
        <a class="btn secondary" href="${url}" target="_blank" rel="noopener">פתיחה</a>
        <button class="secondary" data-close>סגירה</button>
      </div>`);
    document.getElementById('report-share')?.addEventListener('click', async () => {
      try { await navigator.share({ files: [file], title: fileName }); } catch (err) { if (err?.name !== 'AbortError') toast('השיתוף לא זמין – השתמשו בהורדה', true); }
    });
    modal.addEventListener('close', () => setTimeout(() => URL.revokeObjectURL(url), 60000), { once: true });
  }
}

// ---------- בלאי ----------
const WEAR_STATUS = {
  pending: ['ממתין להחלפה', 'wear-st'], sent: ['נשלח להחלפה', 'wear-st sent'],
  replaced: ['הוחלף', 'wear-st replaced'], written_off: ['נגרע', 'wear-st written_off'],
};
const wearSource = (w) => (w.source === 'return'
  ? html`זיכוי · ${w.soldier_id ? html`<a href="#/soldier/${w.soldier_id}">${w.soldier_name}</a>` : w.soldier_name ?? '—'}${w.platoon_name ? html` <span class="sub" style="margin:0">(${w.platoon_name})</span>` : ''}`
  : 'סימון במחסן');
/** טבלת בלאי (בטלפון – כרטיסים). withItem: עמודת פריט עם קישור לעמוד הפריט. */
function wearTable(list, { withItem = true } = {}) {
  return html`<table class="losses-table wear-table">
    <thead><tr>${withItem ? html`<th>פריט</th>` : ''}<th>מספר סידורי</th><th class="num">כמות</th><th>מקור</th><th>דווח</th><th>הערה</th><th>מצב</th><th class="edit-only"></th></tr></thead>
    <tbody>
    ${list.map((w) => html`<tr>
      ${withItem ? html`<td data-label="פריט" class="lc-item"><a href="#/item/${w.item_id}">🔧 ${w.item_name}</a></td>` : ''}
      <td data-label="מספר סידורי" class="mono${w.serial ? '' : ' lc-hide'}">${w.serial ?? '—'}${w.new_serial ? ` → ${w.new_serial}` : ''}</td>
      <td data-label="כמות" class="num">${w.quantity}</td>
      <td data-label="מקור">${wearSource(w)}</td>
      <td data-label="דווח">${fmtDate(w.reported_at)}${w.reported_by_name ? html`<div class="sub" style="margin:0">${w.reported_by_name}</div>` : ''}</td>
      <td data-label="הערה" class="${w.note || w.sent_note ? '' : 'lc-hide'}">${w.note ?? ''}${w.sent_note ? html`<div class="sub" style="margin:0">משלוח: ${w.sent_note}</div>` : ''}</td>
      <td data-label="מצב"><span class="${WEAR_STATUS[w.status][1]}">${WEAR_STATUS[w.status][0]}</span>
        ${((d, by) => (d ? html`<div class="sub" style="margin:2px 0 0">${fmtDate(d)}${by ? ` · ${by}` : ''}</div>` : ''))(
          w.replaced_at ?? w.written_off_at ?? w.sent_at, w.replaced_by_name ?? w.written_off_by_name ?? w.sent_by_name)}</td>
      <td class="num row-actions lc-actions edit-only${w.pending ? '' : ' lc-hide'}">${w.pending ? html`
        ${w.status === 'pending' ? html`<button type="button" class="small secondary" data-wear-sent="${w.id}" data-qty="${w.serialized ? 1 : w.quantity}" data-name="${itemLabel(w)}" title="תיעוד: הפריט נשלח להחלפה (לא חובה)">נשלח להחלפה</button>` : ''}
        <button type="button" class="small" data-wear-replaced="${w.id}" data-serialized="${w.serialized ? '1' : ''}" data-qty="${w.serialized ? 1 : w.quantity}" data-name="${itemLabel(w)}" title="הגיע פריט חדש – נכנס למלאי">הוחלף</button>
        <button type="button" class="small secondary danger-outline" data-wear-off="${w.id}" data-qty="${w.serialized ? 1 : w.quantity}" data-name="${itemLabel(w)}" title="לא תהיה החלפה – הפריט יורד סופית מהמלאי">נגרע</button>` : ''}</td>
    </tr>`)}
    </tbody></table>`;
}
/**
 * כמה מתוך הבלאי מטפלים עכשיו (לא תמיד מחליפים את הכל). max=1 – בלי שאלה.
 * מחזיר מספר, או null בביטול.
 */
function askWearQty(title, text, max, okLabel, danger = false) {
  return new Promise((resolve) => {
    openModal(html`<h2>${title}</h2><p class="sub" style="margin-top:0">${text}</p>
      <form id="wear-qty-form" class="stack">
        <label>כמה מתוך ${max}?<div class="qty-pick">
          <button type="button" class="secondary" data-q="-1" aria-label="פחות">−</button>
          <input name="quantity" type="number" min="1" max="${max}" value="${max}" required inputmode="numeric">
          <button type="button" class="secondary" data-q="1" aria-label="יותר">+</button>
          <button type="button" class="small secondary" data-q="all">הכל (${max})</button></div></label>
        <p class="sub" data-rest style="margin:0"></p>
        <div class="actions"><button type="submit" class="${danger ? 'danger' : ''}">${okLabel}</button><button type="button" class="secondary" data-cancel>ביטול</button></div>
      </form>`);
    const f = document.getElementById('wear-qty-form');
    const input = f.quantity;
    const rest = () => { const n = Number(input.value); f.querySelector('[data-rest]').textContent = n > 0 && n < max ? `${max - n} יישארו ברשימת הבלאי (ממתינים).` : ''; };
    f.querySelectorAll('[data-q]').forEach((x) => x.addEventListener('click', () => {
      input.value = x.dataset.q === 'all' ? max : Math.min(max, Math.max(1, Number(input.value || 0) + Number(x.dataset.q)));
      rest();
    }));
    input.addEventListener('input', rest);
    let answered = false;
    const done = (v) => { answered = true; modal.close(); resolve(v); };
    f.querySelector('[data-cancel]').onclick = () => done(null);
    f.addEventListener('submit', (e) => { e.preventDefault(); done(Math.min(max, Math.max(1, Number(input.value)))); });
    modal.addEventListener('close', () => { if (!answered) resolve(null); }, { once: true });
  });
}
/** כפתורי הפעולה בטבלאות הבלאי: נשלח להחלפה / הוחלף / נגרע. בכמות של יותר מ-1 – בוחרים כמה. */
function bindWearActions(after) {
  const qtyBody = (n, max) => (n < max ? { quantity: n } : {});
  view.querySelectorAll('[data-wear-sent]').forEach((b) => b.addEventListener('click', () => guarded(b, async () => {
    const max = Number(b.dataset.qty) || 1;
    const n = max > 1 ? await askWearQty(`🔧 ${b.dataset.name} – נשלח להחלפה`, 'כמה יחידות נשלחו להחלפה?', max, 'נשלח להחלפה') : 1;
    if (n == null) return;
    try {
      await api(`/wear/${b.dataset.wearSent}/sent`, { method: 'POST', body: qtyBody(n, max) });
      toast(n < max ? `סומן: ${n} מתוך ${max} נשלחו להחלפה` : 'סומן: נשלח להחלפה');
      await after();
    } catch (err) { toast(err.message, true); }
  })));
  view.querySelectorAll('[data-wear-replaced]').forEach((b) => b.addEventListener('click', () => guarded(b, async () => {
    let serial;
    const max = Number(b.dataset.qty) || 1;
    let n = 1;
    if (b.dataset.serialized) {
      serial = await askText(`🔧 ${b.dataset.name} הוחלף`, 'המספר הסידורי של הפריט החדש שנכנס למלאי');
      if (serial == null || !serial.trim()) return;
    } else if (max > 1) {
      n = await askWearQty(`🔧 ${b.dataset.name} – הוחלף`, 'כמה יחידות הוחלפו? הפריטים השחוקים יוצאים, החדשים נכנסים למלאי וחוזרים להיות זמינים.', max, 'הוחלף');
      if (n == null) return;
    } else if (!await askConfirm(`${b.dataset.name} הוחלף? הפריט השחוק יוצא, פריט חדש נכנס למלאי וחוזר להיות זמין.`, 'הוחלף')) return;
    try {
      await api(`/wear/${b.dataset.wearReplaced}/replaced`, { method: 'POST', body: serial ? { serial: serial.trim() } : qtyBody(n, max) });
      toast(n < max ? `הוחלפו ${n} מתוך ${max} – ${max - n} עדיין ממתינים` : 'הבלאי הוחלף – הפריט החדש נכנס למלאי');
      await after();
    } catch (err) { toast(err.message, true); }
  })));
  view.querySelectorAll('[data-wear-off]').forEach((b) => b.addEventListener('click', () => guarded(b, async () => {
    const max = Number(b.dataset.qty) || 1;
    let n = 1;
    if (max > 1) {
      n = await askWearQty(`🔧 ${b.dataset.name} – נגרע`, 'כמה יחידות לגרוע סופית מהמלאי? לא תהיה להן החלפה, והן יורדות מסה"כ המלאי.', max, 'נגרע', true);
      if (n == null) return;
    } else if (!await askConfirm(`לגרוע את ${b.dataset.name} סופית מהמלאי? לא תהיה החלפה, והפריט יורד מסה"כ המלאי.`, 'נגרע')) return;
    try {
      await api(`/wear/${b.dataset.wearOff}/written-off`, { method: 'POST', body: qtyBody(n, max) });
      toast(n < max ? `נגרעו ${n} מתוך ${max}` : 'הפריט נגרע מהמלאי');
      await after();
    } catch (err) { toast(err.message, true); }
  })));
}
/** סימון בלאי לפריט במחסן (לא בחתימה). item: מלא (מ-/items/:id) – לפריט סדרתי בוחרים מספר סידורי זמין. */
function reportWearDialog(item, after) {
  const free = item.serialized ? item.units.filter((u) => !u.soldier_id && !u.worn) : [];
  if (item.serialized ? !free.length : item.available < 1) return toast(`${item.name}: אין יחידות זמינות במחסן לסימון בלאי`, true);
  openModal(html`<h2>🔧 סימון בלאי – ${item.name}</h2>
    <p class="sub" style="margin-top:0">פריט שחוק במחסן. הוא יוצא מהמלאי הזמין (לא נמחק) ונכנס לרשימת הבלאי עד שיוחלף או ייגרע.</p>
    <form id="wear-form" class="stack">
      ${item.serialized ? html`<label>מספר סידורי<select name="serial" required>
          <option value="">בחרו…</option>${free.map((u) => html`<option>${u.serial}</option>`)}</select></label>`
        : html`<label>כמות (זמינות ${item.available})<input name="quantity" type="number" min="1" max="${item.available}" value="1" required></label>`}
      <label>הערה (לא חובה)<input name="note" maxlength="300" placeholder="למשל: רצועה קרועה"></label>
      <div class="actions"><button type="submit">🔧 סימון בלאי</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('wear-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    if (btn.disabled) return;
    btn.disabled = true;
    const d = formData(form);
    if (d.quantity !== undefined) d.quantity = Number(d.quantity);
    try {
      await api(`/items/${item.id}/wear`, { method: 'POST', body: d });
      modal.close();
      toast('הפריט סומן בבלאי');
      await after();
    } catch (err) { toast(err.message, true); btn.disabled = false; }
  });
}
/** ייצוא רשימת הבלאי הממתין לאקסל (CSV עם BOM לעברית). */
function exportWearCsv(items) {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['פריט', 'קטגוריה', 'מספר סידורי', 'כמות', 'מקור', 'חייל', 'מחלקה', 'תאריך דיווח', 'דווח ע"י', 'מצב', 'הערה'].map(cell).join(',')];
  for (const w of items) {
    lines.push([w.item_name, w.category, w.serial, w.quantity, w.source === 'return' ? 'זיכוי' : 'סימון במחסן', w.soldier_name, w.platoon_name,
      fmtDate(w.reported_at), w.reported_by_name, WEAR_STATUS[w.status][0], w.note].map(cell).join(','));
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `wear-${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' })}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
/** מצב שורה ב"מלא מחדש" לדו"ח: יצא / הגיע / יקבל / לא לבינתיים. */
function refillLineState(r, l) {
  const s = l.shipment_id ? r.shipments.find((x) => x.id === l.shipment_id) : null;
  if (s) return s.received_at ? 'הגיע (אישור הסמל)' : 'בדרך';
  if (l.decision === 'give') return l.payment && !l.payment.purchased_at ? 'יקבל – ממתין לקנייה' : 'יקבל – טרם יצא';
  return l.decision === 'later' ? 'לא לבינתיים' : 'טרם הוחלט';
}
/** דו"ח "מלא מחדש" של המחלקה לאקסל (CSV עם BOM לעברית): שורה לכל פריט בכל בקשה. */
function exportRefillCsv(p) {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['תאריך הבקשה', 'נשלחה אל', 'נשלחה ע"י', 'סוג', 'הסמל מילא', 'מצב הבקשה', 'פריט', 'כמות', 'עבור', 'דרישת תשלום (₪)', 'מצב הפריט', 'יצא למחלקה', 'הסמל אישר הגעה']
    .map(cell).join(',')];
  for (const r of p.refills) {
    const rows = r.lines.length ? r.lines : [null];
    for (const l of rows) {
      const s = l?.shipment_id ? r.shipments.find((x) => x.id === l.shipment_id) : null;
      lines.push([fmtDate(r.created_at), r.soldier_name, r.created_by_name, r.kind === 'operational' ? 'מבצעי' : r.kind === 'logistic' ? 'לוגיסטי' : '',
        r.answered_at ? fmtDate(r.answered_at) : '', REFILL_STATUS[r.status][0].replace(/^\S+\s/, ''),
        l?.name ?? '', l?.quantity ?? '', l ? (l.for_soldier_name ?? 'המחלקה') : '', l?.payment ? Number(l.payment.amount) : '',
        l ? refillLineState(r, l) : '', s ? fmtDate(s.created_at) : '', s?.received_at ? fmtDate(s.received_at) : ''].map(cell).join(','));
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `refill-${p.id}-${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' })}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
/** דו"ח "מלא מחדש" של המחלקה כקובץ PDF. */
async function exportRefillPdf(p, btn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'מכין דו"ח...';
  try {
    const { refillReportPdf } = await import('./report-pdf.js');
    const nowUtc = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const blob = await refillReportPdf({ platoon_name: p.name, refills: p.refills }, {
      user: currentUser?.display_name, logoUrl: 'logo.png', fmtDate, nowText: fmtDate(nowUtc).slice(0, -3), unitTitle: 'ימ"ח מסייעת · פלוגה מסייעת',
    });
    const day = fmtDate(nowUtc).replace(/[, ].*$/, '');
    showPdfModal(blob, `דוח מלא מחדש ${p.name.replace(/["'״׳]/g, '')} ${day}.pdf`, `maflag-refill-${p.id}-${nowUtc.slice(0, 10)}.pdf`);
  } catch (err) {
    console.error(err);
    toast(err.message || 'לא ניתן להפיק את הדו"ח', true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}
/** דו"ח PDF של הבלאי הממתין להחלפה. */
async function exportWearPdf(btn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'מכין דו"ח...';
  try {
    const [{ wearReportPdf }, data] = await Promise.all([import('./report-pdf.js'), api('/wear')]);
    const nowUtc = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const blob = await wearReportPdf(data, {
      user: currentUser?.display_name, logoUrl: 'logo.png', fmtDate, nowText: fmtDate(nowUtc).slice(0, -3), unitTitle: 'ימ"ח מסייעת · פלוגה מסייעת',
    });
    showPdfModal(blob, `בלאי ממתין להחלפה ${fmtDate(nowUtc).replace(/[, ].*$/, '').replace(/\//g, '-')}.pdf`, `maflag-wear-${nowUtc.slice(0, 10)}.pdf`);
  } catch (err) {
    console.error(err);
    toast(err.message || 'לא ניתן להפיק את הדו"ח', true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}
/** סיכום הבלאי לפי פריט: "4 קסדות · 2 שקי שינה". */
const wearSummaryChips = (summary) => html`<div class="wear-summary">${summary.map((r) => html`<a class="wear-chip" href="#/item/${r.item_id}">${r.item_name} × ${r.quantity}</a>`)}</div>`;

// ---------- מלא מחדש ----------
const REFILL_STATUS = {
  waiting: ['⏳ ממתין שהסמל ימלא', 'rf-st waiting'], answered: ['📝 התקבלו דרישות', 'rf-st answered'],
  closed: ['✓ טופל ונסגר', 'rf-st closed'], cancelled: ['בוטל', 'rf-st cancelled'],
};
/** תג סוג הדרישה: 🔴 מבצעי / 📦 לוגיסטי. */
const refillKind = (k) => (k === 'operational' ? html`<span class="rf-kind op">🔴 מבצעי</span>` : k === 'logistic' ? html`<span class="rf-kind lo">📦 לוגיסטי</span>` : '');
/** "בדרך אליך": מצב המשלוחים של בקשה. */
const refillShipTag = (r) => {
  const s = r.shipments ?? [];
  if (!s.length) return '';
  const pending = s.filter((x) => !x.received_at).length;
  const sup = refillSupply(r);
  return html`${pending ? html`<span class="rf-ship pending">🚚 בדרך – ממתין לאישור הסמל</span>` : html`<span class="rf-ship done">✓ הסמל אישר שהציוד הגיע</span>`}
    ${sup?.state === 'partial' ? html` <span class="rf-ship partial">⚠ סופק חלקית – ${sup.shipped} מתוך ${sup.total}</span>` : ''}`;
};
/**
 * מצב האספקה של בקשה, לצביעת השורה בתיעוד:
 * full – כל הפריטים יצאו והסמל אישר שהגיעו (ירוק) · partial – חלק יצא וחלק לא (לא לבינתיים / עוד בטיפול) (צהוב) · null – עוד לא יצא כלום.
 */
const refillSupply = (r) => {
  const ships = r.shipments ?? [];
  if (!ships.length) return null;
  const shipped = r.lines.filter((l) => l.shipment_id).length;
  if (shipped < r.lines.length) return { state: 'partial', shipped, total: r.lines.length };
  return ships.every((s) => s.received_at) ? { state: 'full', shipped, total: r.lines.length } : null;
};
const refillRowClass = (r) => ({ full: ' rf-arrived', partial: ' rf-partial' })[refillSupply(r)?.state] ?? '';
const refillCounts = (r) => (r.answered_at ? html`<span class="rf-counts">
  ${r.counts.give ? html`<span class="rf-c give">✓ ${r.counts.give} יקבלו</span>` : ''}
  ${r.counts.later ? html`<span class="rf-c later">⏸ ${r.counts.later} לא לבינתיים</span>` : ''}
  ${r.counts.open ? html`<span class="rf-c open">${r.counts.open} ממתינים להחלטה</span>` : ''}</span>` : '');
/** ברירת המחדל למקבל הבקשה: סמל המחלקה (לפי התפקיד), אחרת מפקד המחלקה. */
function refillDefaultRecipient(p) {
  const plain = (r) => String(r ?? '').replace(/["'״׳\s]/g, '');
  return p.soldiers.find((s) => /^סמל/.test(plain(s.role)) && !/^סמפ/.test(plain(s.role)))
    ?? (p.commander && p.soldiers.find((s) => s.id === p.commander.id)) ?? null;
}

/** תיעוד "מלא מחדש" בעמוד המחלקה: מתי נשלחה ההודעה ומתי הסמל מילא. הפירוט – רק בלחיצה. */
function refillHistory(p) {
  return html`<div class="panel refill-panel" id="refills" style="margin-top:16px">
    <div class="actions" style="justify-content:space-between;align-items:center">
      <h2 style="margin:0">🔄 מלא מחדש – תיעוד (${p.refills.length})</h2>
      <div class="actions">
        ${p.refills.length ? html`<button class="small secondary" data-refill-pdf>📄 דו"ח מלא מחדש (PDF)</button>
          <button class="small secondary" data-refill-csv>📊 לאקסל</button>` : ''}
        <button class="small edit-only" data-refill-new>🔄 מלא מחדש</button>
      </div>
    </div>
    <p class="sub">כל בקשה שנשלחה ל${p.name}: מתי נשלחה ההודעה מהמערכת ומתי הסמל מילא את הדרישות. לחצו על שורה לפירוט.</p>
    ${p.refills.length ? html`<table class="refill-table">
      <thead><tr><th>נשלחה ההודעה</th><th>נשלחה אל</th><th>הסמל מילא</th><th>מצב</th><th></th></tr></thead>
      <tbody>${p.refills.map((r) => html`<tr class="clickable${r.closed_at ? ' rf-done' : ''}${refillRowClass(r)}" data-refill="${r.id}" tabindex="0">
        <td data-label="נשלחה ההודעה"><b>${fmtDate(r.created_at)}</b>${r.created_by_name ? html`<div class="sub" style="margin:0">ע"י ${r.created_by_name}</div>` : ''}</td>
        <td data-label="נשלחה אל">${r.soldier_name ?? '—'}</td>
        <td data-label="הסמל מילא">${r.answered_at ? html`<b>${fmtDate(r.answered_at)}</b>${r.answered_by_name ? html`<div class="sub" style="margin:0">הוזן ידנית ע"י ${r.answered_by_name}</div>` : ''}` : html`<span class="sub" style="margin:0">טרם מולא</span>`}</td>
        <td data-label="מצב">${refillKind(r.kind)} <span class="${REFILL_STATUS[r.status][1]}">${REFILL_STATUS[r.status][0]}</span> ${refillCounts(r)} ${refillShipTag(r)}</td>
        <td class="num rf-row-actions"><button type="button" class="small secondary" data-refill="${r.id}">פירוט ›</button><button type="button" class="small secondary danger-outline edit-only rf-del" data-refill-del="${r.id}" title="מחיקת הבקשה (נדרש קוד המנהל המרכזי)">🗑️ מחיקה</button></td>
      </tr>`)}</tbody></table>` : raw('<div class="empty">עדיין לא נשלחו בקשות "מלא מחדש" למחלקה</div>')}
  </div>`;
}

/** שליחת "מלא מחדש" לסמל המחלקה. */
function refillSendDialog(p, after) {
  const people = p.soldiers.filter((s) => !isGuardian(s));
  if (!people.length) return toast('אין חיילים במחלקה', true);
  const def = refillDefaultRecipient(p);
  const open = p.refills.find((r) => !r.closed_at);
  openModal(html`<h2>🔄 מלא מחדש – ${p.name}</h2>
    <p>לסמל המחלקה תישלח הודעה: <b>"דבר אליי, מה אתם צריכים?"</b> עם קישור שבו הוא כותב בחופשיות מה חסר.
      כשהדרישות יתקבלו, הן יסודרו כאן לפי פריט וקטגוריה, ותוכלו לסמן מה יקבלו ומה לא לבינתיים.</p>
    ${open ? html`<p class="warn-box">יש כבר בקשה פתוחה מ-${fmtDate(open.created_at)} (${REFILL_STATUS[open.status][0]}). אפשר לשלוח בקשה חדשה בכל זאת.</p>` : ''}
    <form id="refill-send" class="stack">
      <label>למי לשלוח (סמל המחלקה)
        <select name="soldier_id" required>
          ${def ? '' : html`<option value="">בחרו חייל…</option>`}
          ${people.map((s) => html`<option value="${s.id}" ${def?.id === s.id ? 'selected' : ''}>${fullName(s)}${s.role ? ` · ${s.role}` : ''}${s.phone ? '' : ' (אין טלפון)'}</option>`)}
        </select></label>
      <div class="actions"><button type="submit">🔄 שליחת הבקשה</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('refill-send');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const { message } = await api(`/platoons/${p.id}/refill`, { method: 'POST', body: { soldier_id: Number(form.soldier_id.value) } });
      showMessageResult('🔄 מלא מחדש – הבקשה נשלחה', message);
      after?.();
    } catch (err) { toast(err.message, true); btn.disabled = false; }
  });
}

/** פירוט בקשה: מה הסמל כתב, מסודר לפי קטגוריה, עם סימון יקבל / לא לבינתיים. */
async function refillDialog(id, after) {
  let r;
  let editing = null;
  let paying = null; // שורה שפתוח בה טופס דרישת תשלום
  let items = null; // פריטים לבחירה בעריכת שורה (נטען בפעם הראשונה)
  let soldiers = null; // חיילי המחלקה: "עבור חייל" ודרישת תשלום
  let payee; // מספר הביט לתשלומים (undefined = טרם נטען)
  const loadSoldiers = async () => {
    if (!soldiers) soldiers = (await api('/platoons/' + r.platoon_id)).soldiers.filter((x) => !isGuardian(x));
    return soldiers;
  };
  const soldierOptions = (selected) => (soldiers ?? []).map((x) => html`<option value="${x.id}" ${x.id === selected ? 'selected' : ''}>${fullName(x)}${x.role ? ` · ${x.role}` : ''}</option>`);
  const done = () => after?.();
  const call = async (path, opts) => {
    try { r = await api(path, opts); render(); done(); } catch (err) { toast(err.message, true); }
  };
  const lineRow = (l) => {
    const locked = READ_ONLY || r.closed_at;
    if (editing === l.id) return html`<tr class="rf-edit"><td colspan="5">
      <form id="rf-line-form" class="rf-line-form">
        <label>פריט במלאי<select name="item_id"><option value="">— לא מהמלאי (שם חופשי) —</option>
          ${(items ?? []).map((i) => html`<option value="${i.id}" ${i.id === l.item_id ? 'selected' : ''}>${i.name} · ${i.category} (זמין ${i.available})</option>`)}</select></label>
        <label>שם<input name="name" value="${l.name}" maxlength="120"></label>
        <label>כמות<input name="quantity" type="number" min="1" max="999" value="${l.quantity}" style="width:80px"></label>
        <label>עבור חייל<select name="for_soldier_id"><option value="">— למחלקה —</option>${soldierOptions(l.for_soldier_id)}</select></label>
        <div class="actions"><button type="submit" class="small">שמירה</button><button type="button" class="small secondary" data-rf-cancel>ביטול</button></div>
      </form></td></tr>`;
    if (paying === l.id) {
      const isAdmin = currentUser?.role === 'admin';
      return html`<tr class="rf-edit"><td colspan="5">
      <form id="rf-pay-form" class="rf-line-form rf-pay-form">
        <div class="rf-pay-title">💳 דרישת תשלום – <b>${l.name}</b>${l.quantity > 1 ? ` × ${l.quantity}` : ''}
          <div class="sub" style="margin:0">הפריט לא מהמלאי ונקנה עבור החייל. הדרישה תופיע בדף החייל, והוא יקבל הודעה עם הסכום להעברה בביט.</div></div>
        <label>החייל שמשלם<select name="soldier_id" required>${l.for_soldier_id ? '' : html`<option value="">בחרו חייל…</option>`}${soldierOptions(l.for_soldier_id)}</select></label>
        <label>סכום (₪)<input name="amount" type="number" min="0.01" step="0.01" max="100000" required inputmode="decimal" style="width:110px"></label>
        <label>הערה (לא חובה)<input name="note" maxlength="300" placeholder="למשל: דגם שחור"></label>
        ${payee ? html`<div class="rf-payee">התשלום מועבר <b>בביט ל-${fmtPhone(payee.phone)} (${payee.name})</b>${isAdmin ? html` · <button type="button" class="link-btn" data-rf-payee-edit>שינוי</button>` : ''}</div>` : ''}
        ${!payee || payee.editing ? (isAdmin ? html`<fieldset class="rf-payee-set"><legend>לאיזה מספר מעבירים בביט? (נשמר לכל הדרישות)</legend>
            <label>טלפון<input name="payee_phone" inputmode="tel" required value="${payee?.phone ?? ''}" placeholder="05XXXXXXXX"></label>
            <label>שם המקבל<input name="payee_name" required maxlength="60" value="${payee?.name ?? ''}"></label></fieldset>`
          : html`<p class="warn-box">עדיין לא הוגדר מספר ביט לתשלומים. המנהל המרכזי מגדיר אותו פעם אחת, בחלון הזה.</p>`) : ''}
        <label class="check"><input type="checkbox" name="notify" checked> לשלוח לחייל עכשיו הודעה בוואטסאפ עם הסכום</label>
        <div class="actions"><button type="submit" class="small" ${!payee && !isAdmin ? raw('disabled') : ''}>💳 יצירת דרישת תשלום</button><button type="button" class="small secondary" data-rf-cancel>ביטול</button></div>
      </form></td></tr>`;
    }
    const canPay = !locked && !l.payment && (!l.item_id || l.available < l.quantity) && l.decision !== 'later';
    const payStage = (pm) => (pm.delivered_at ? ['delivered', '📦 הועבר למחלקה'] : pm.purchased_at ? ['purchased', '🛒 נקנה']
      : pm.paid_at ? ['paid', `✓ שולם${pm.paid_source === 'sergeant' ? ' (אישור הסמל)' : ''} – לקנות`] : ['open', '⏳ ממתין לאישור תשלום מהסמל']);
    const payCell = l.payment ? html`<a class="rf-pay ${payStage(l.payment)[0]}" href="#/soldier/${l.payment.soldier_id}" data-close
        title="דרישת תשלום – לדף החייל">💳 ${fmtShekel(l.payment.amount)} · ${payStage(l.payment)[1]}</a>`
      : canPay ? html`<button type="button" class="small secondary rf-pay-btn" data-rf-pay="${l.id}" title="הפריט לא במלאי – דרישת תשלום מהחייל בביט">💳 דרישת תשלום</button>` : '';
    const ship = l.shipment_id ? r.shipments.find((s) => s.id === l.shipment_id) : null;
    const lineLocked = locked || !!ship;
    return html`<tr class="rf-line ${l.decision ?? 'open'}${l.kind === 'operational' ? ' rf-op' : ''}">
      <td data-label="פריט">${l.kind === 'operational' ? html`<span class="rf-kind op">🔴 מבצעי</span> ` : ''}<b>${l.item_id ? html`<a href="#/item/${l.item_id}" data-close>${l.name}</a>` : l.name}</b>
        ${l.item_id ? '' : html` <span class="rf-tag">לא נמצא במלאי</span>`}
        ${l.for_soldier_name ? html`<div class="rf-for">👤 עבור <b>${l.for_soldier_name}</b></div>` : ''}
        ${l.raw_text !== l.name ? html`<div class="sub rf-raw" style="margin:0">נכתב: "${l.raw_text}"</div>` : ''}
        ${payCell ? html`<div style="margin-top:4px">${payCell}</div>` : ''}</td>
      <td data-label="כמות" class="num"><b>${l.quantity}</b></td>
      <td data-label="זמין במלאי" class="num">${l.item_id ? html`<span class="${l.available < l.quantity ? 'rf-short' : ''}">${l.available}</span>` : '—'}</td>
      <td data-label="החלטה"><div class="rf-dec" role="group" aria-label="החלטה">
        <button type="button" class="g${l.decision === 'give' ? ' on' : ''}" data-rf-dec="${l.id}" data-v="give" ${lineLocked ? raw('disabled') : ''} aria-pressed="${l.decision === 'give'}">✓ יקבל</button>
        <button type="button" class="l${l.decision === 'later' ? ' on' : ''}" data-rf-dec="${l.id}" data-v="later" ${lineLocked ? raw('disabled') : ''} aria-pressed="${l.decision === 'later'}">⏸ לא לבינתיים</button>
      </div>${ship ? html`<div class="rf-ship ${ship.received_at ? 'done' : 'pending'}">${ship.received_at ? '✓ הגיע למחלקה' : '🚚 בדרך'}</div>` : ''}</td>
      <td class="num row-actions">${lineLocked ? '' : html`<button type="button" class="small secondary" data-rf-edit="${l.id}" title="תיקון פריט / שם / כמות">✎</button>
        <button type="button" class="small secondary danger-outline" data-rf-del="${l.id}" title="הסרת השורה">✕</button>`}</td>
    </tr>`;
  };
  const groups = () => {
    const map = new Map();
    for (const l of r.lines) {
      const key = l.item_id ? l.category ?? 'אחר' : '❓ לא נמצא במלאי – לבדיקה';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(l);
    }
    return [...map.entries()];
  };
  function render() {
    const locked = READ_ONLY || r.closed_at;
    modal.classList.add('wide');
    openModal(html`
      <h2>🔄 מלא מחדש – ${r.platoon_name} ${refillKind(r.kind)}</h2>
      ${r.closed_at ? '' : html`<p class="sub" style="margin-top:0">📦 לוגיסטי – עד 16:00 בכל יום${r.logistic_open ? '' : ' (נעול עכשיו – נפתח שוב מחר)'} · 🔴 מבצעי – בכל שעה</p>`}
      <div class="rf-times">
        <div><span class="sub" style="margin:0">ההודעה נשלחה</span><b>${fmtDate(r.created_at)}</b><span class="sub" style="margin:0">ל${r.soldier_name ?? '—'}${r.created_by_name ? ` · ע"י ${r.created_by_name}` : ''}</span></div>
        <div><span class="sub" style="margin:0">הסמל מילא</span>${r.answered_at ? html`<b>${fmtDate(r.answered_at)}</b><span class="sub" style="margin:0">${r.answered_by_name ? `הוזן ידנית ע"י ${r.answered_by_name}` : 'בקישור'}</span>` : html`<b>טרם מולא</b>`}</div>
        <div><span class="sub" style="margin:0">מצב</span><span class="${REFILL_STATUS[r.status][1]}">${REFILL_STATUS[r.status][0]}</span>${r.closed_at ? html`<span class="sub" style="margin:0">${fmtDate(r.closed_at)}${r.closed_by_name ? ` · ${r.closed_by_name}` : ''}</span>` : ''}</div>
      </div>
      ${r.answered_at ? html`
        <div class="actions" style="justify-content:space-between;align-items:center;margin:10px 0 6px">
          ${refillCounts(r)}
          ${!locked && r.counts.open ? html`<div class="actions"><button type="button" class="small secondary" data-rf-all="give">✓ כל השאר יקבלו</button>
            <button type="button" class="small secondary" data-rf-all="later">⏸ כל השאר לא לבינתיים</button></div>` : ''}
        </div>
        ${r.lines.length ? html`<table class="refill-lines">
          <thead><tr><th>פריט</th><th class="num">כמות</th><th class="num">זמין במלאי</th><th>החלטה</th><th></th></tr></thead>
          ${groups().map(([cat, list]) => html`<tbody><tr class="rf-cat"><th colspan="5">${cat} <span class="sub" style="margin:0">(${list.length})</span></th></tr>
            ${list.map(lineRow)}</tbody>`)}
        </table>` : raw('<div class="empty">אין שורות</div>')}
        <details class="rf-text"><summary>מה הסמל כתב (המקור)</summary><div class="msg-preview">${r.request_text ?? ''}</div></details>`
      : html`<p class="sub">${r.closed_at ? 'הבקשה בוטלה לפני שהסמל מילא.' : 'הסמל עדיין לא מילא את הדרישות. אם הוא השיב בוואטסאפ במקום בקישור – הזינו את התשובה ידנית.'}</p>`}
      ${locked ? '' : html`<form id="rf-answer" class="stack" hidden style="margin-top:12px">
        <label>סוג הדרישה<select name="kind">${r.logistic_open ? raw('<option value="logistic">📦 לוגיסטי</option><option value="operational">🔴 מבצעי (נשלח למנהל המרכזי)</option>')
          : raw('<option value="logistic" disabled>📦 לוגיסטי (נעול אחרי 16:00)</option><option value="operational" selected>🔴 מבצעי (נשלח למנהל המרכזי)</option>')}</select></label>
        <label>${r.answered_at ? 'דרישות נוספות' : 'התשובה של הסמל'} (טקסט חופשי, שורה לכל פריט)<textarea name="text" rows="6" required maxlength="4000"></textarea></label>
        <div class="actions"><button type="submit" class="small">הוספה וסידור</button><button type="button" class="small secondary" data-rf-answer-cancel>ביטול</button></div>
      </form>`}
      ${r.shipments.length ? html`<div class="rf-shipments"><h3>🚚 יצא למחלקה</h3>${r.shipments.map((s) => html`<div class="rf-shipment ${s.received_at ? 'done' : 'pending'}">
          <div><b>${fmtDate(s.created_at)}</b>${s.created_by_name ? ` · ע"י ${s.created_by_name}` : ''}
            <div class="sub" style="margin:0">${s.lines.map((l) => `${l.name}${l.quantity > 1 ? ` × ${l.quantity}` : ''}`).join(', ')}</div></div>
          ${s.received_at ? html`<span class="rf-ship done">✓ הסמל אישר הגעה · ${fmtDate(s.received_at)}</span>` : html`<div class="rf-ship-wait">
            <span class="rf-ship pending">⏳ ממתין לאישור הסמל</span>
            ${s.resent_count ? html`<div class="sub" style="margin:2px 0 0">נשלח שוב ${s.resent_count === 1 ? 'פעם אחת' : `${s.resent_count} פעמים`} · אחרונה ${fmtDate(s.last_resent_at)}</div>` : ''}
            ${!READ_ONLY && r.soldier_id ? html`<button type="button" class="small secondary" data-rf-resend="${s.id}">📤 שליחה חוזרת לסמל</button>` : ''}</div>`}
        </div>`)}</div>` : ''}
      ${!READ_ONLY && r.waiting_purchase ? html`<p class="sub">🛒 ${r.waiting_purchase === 1 ? 'פריט אחד ממתין' : `${r.waiting_purchase} פריטים ממתינים`} לקנייה – ייצאו למחלקה אחרי שיסומנו "נקנה".</p>` : ''}
      <div class="actions" style="margin-top:14px">
        ${!READ_ONLY && r.to_ship.length ? html`<button type="button" class="rf-ship-btn" data-rf-ship>🚚 יצא למחלקה – "בדרך אליך" לסמל (${r.to_ship.length})</button>` : ''}
        ${locked ? '' : html`
          ${r.urgent ? waLink(r.urgent.url, '📣 מבצעי – שליחה למנהל המרכזי', 'btn danger') : ''}
          ${r.soldier_id ? html`<button type="button" data-rf-msg>${r.answered_at ? '📤 עדכון לסמל: מה יקבלו' : '📤 שליחה שוב'}</button>` : ''}
          <button type="button" class="secondary" data-rf-answer>📝 ${r.answered_at ? 'הוספת דרישות' : 'הזנת התשובה ידנית'}</button>
          <button type="button" class="secondary danger-outline" data-rf-close>${r.answered_at ? 'סגירת הבקשה (טופלה)' : 'ביטול הבקשה'}</button>`}
        <button type="button" class="secondary" data-close>סגירה</button>
      </div>`);
    const $ = (sel) => modalBody.querySelector(sel);
    const all = (sel) => modalBody.querySelectorAll(sel);
    all('[data-rf-dec]').forEach((b) => b.addEventListener('click', () => guarded(b, () => {
      const l = r.lines.find((x) => x.id === Number(b.dataset.rfDec));
      return call(`/refill-lines/${l.id}`, { method: 'PUT', body: { decision: l.decision === b.dataset.v ? null : b.dataset.v } });
    })));
    all('[data-rf-all]').forEach((b) => b.addEventListener('click', () => guarded(b, () =>
      call(`/refills/${r.id}/decide-all`, { method: 'POST', body: { decision: b.dataset.rfAll } }))));
    all('[data-rf-edit]').forEach((b) => b.addEventListener('click', async () => {
      if (!items) {
        try {
          await loadSoldiers();
          items = (await api('/items')).filter((i) => !i.platoon_id || i.platoon_id === r.platoon_id);
        } catch (err) { return toast(err.message, true); }
      }
      editing = Number(b.dataset.rfEdit);
      paying = null;
      render();
    }));
    all('[data-rf-pay]').forEach((b) => b.addEventListener('click', async () => {
      try {
        await loadSoldiers();
        if (payee === undefined) payee = await api('/bit-payee');
      } catch (err) { return toast(err.message, true); }
      paying = Number(b.dataset.rfPay);
      editing = null;
      render();
      $('#rf-pay-form [name=amount]')?.focus();
    }));
    all('[data-rf-cancel]').forEach((b) => b.addEventListener('click', () => { editing = null; paying = null; render(); }));
    $('[data-rf-payee-edit]')?.addEventListener('click', () => { payee = { ...payee, editing: true }; render(); });
    $('#rf-pay-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      const btn = f.querySelector('[type=submit]');
      guarded(btn, async () => {
        try {
          if (f.payee_phone) payee = await api('/bit-payee', { method: 'PUT', body: { phone: f.payee_phone.value, name: f.payee_name.value } });
          const out = await api(`/refill-lines/${paying}/payment`, { method: 'POST',
            body: { soldier_id: Number(f.soldier_id.value), amount: f.amount.value, note: f.note.value, notify: f.notify.checked } });
          r = out.request;
          paying = null;
          done();
          if (out.message) { modal.classList.remove('wide'); showMessageResult('💳 דרישת תשלום נשלחה לחייל', out.message); }
          else { render(); toast(`💳 דרישת תשלום על ${fmtShekel(out.payment.amount)} נוספה לדף של ${out.payment.soldier_name}`); }
        } catch (err) { toast(err.message, true); }
      });
    });
    $('#rf-line-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      const lineId = editing;
      const l = r.lines.find((x) => x.id === lineId);
      const body = { quantity: Number(f.quantity.value) };
      const itemId = f.item_id.value ? Number(f.item_id.value) : null;
      if (itemId !== l.item_id) body.item_id = itemId;
      if (f.name.value.trim() !== l.name || !itemId) body.name = f.name.value.trim();
      if (itemId && itemId !== l.item_id && f.name.value.trim() === l.name) delete body.name; // שם הפריט מהמלאי
      const forId = f.for_soldier_id.value ? Number(f.for_soldier_id.value) : null;
      if (forId !== (l.for_soldier_id ?? null)) body.for_soldier_id = forId;
      editing = null;
      call(`/refill-lines/${lineId}`, { method: 'PUT', body });
    });
    all('[data-rf-del]').forEach((b) => b.addEventListener('click', () => guarded(b, () =>
      call(`/refill-lines/${b.dataset.rfDel}`, { method: 'DELETE' }))));
    $('[data-rf-answer]')?.addEventListener('click', () => { $('#rf-answer').hidden = false; $('#rf-answer textarea').focus(); });
    $('[data-rf-answer-cancel]')?.addEventListener('click', () => { $('#rf-answer').hidden = true; });
    $('#rf-answer')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('[type=submit]');
      guarded(btn, () => call(`/refills/${r.id}/answer`, { method: 'POST', body: { text: e.target.text.value, kind: e.target.kind.value } }));
    });
    $('[data-rf-ship]')?.addEventListener('click', (e) => guarded(e.currentTarget, async () => {
      const items = r.lines.filter((l) => r.to_ship.includes(l.id)).map((l) => `${l.name}${l.quantity > 1 ? ` × ${l.quantity}` : ''}`).join(', ');
      const notNow = r.lines.filter((l) => !l.shipment_id && l.decision === 'later').map((l) => l.name).join(', ');
      if (!(await askConfirm(`הציוד יוצא למחלקה: ${items}.${notNow ? `\nלא יוצא (לא לבינתיים): ${notNow} – יופיע בהודעה לסמל.` : ''}\nלסמל תישלח הודעה "בדרך אליך – נא אשר הגעת הציוד" עם קישור לאישור.`, '🚚 יצא – שליחה לסמל'))) return render();
      try {
        const out = await api(`/refills/${r.id}/ship`, { method: 'POST' });
        r = out.request;
        modal.classList.remove('wide');
        if (out.message) showMessageResult('🚚 בדרך אליך – נשלח לסמל', out.message); else toast('סומן שיצא למחלקה (אין סמל לשלוח אליו הודעה)');
        done();
      } catch (err) { toast(err.message, true); render(); }
    }));
    // "בדרך אליך" – שליחה חוזרת עד שהסמל מאשר הגעה
    all('[data-rf-resend]').forEach((b) => b.addEventListener('click', () => guarded(b, async () => {
      try {
        const out = await api(`/refill-shipments/${b.dataset.rfResend}/resend`, { method: 'POST' });
        r = out.request;
        modal.classList.remove('wide');
        showMessageResult('🚚 בדרך אליך – נשלח שוב לסמל', out.message);
        done();
      } catch (err) { toast(err.message, true); }
    })));
    $('[data-rf-msg]')?.addEventListener('click', (e) => guarded(e.currentTarget, async () => {
      try {
        const { message } = await api(`/refills/${r.id}/message`, { method: 'POST' });
        modal.classList.remove('wide');
        showMessageResult(r.answered_at ? '📤 עדכון לסמל' : '🔄 מלא מחדש – נשלח שוב', message);
        done();
      } catch (err) { toast(err.message, true); }
    }));
    $('[data-rf-close]')?.addEventListener('click', async () => {
      const ok = await askConfirm(r.answered_at
        ? `לסגור את הבקשה של ${r.platoon_name}? ${r.counts.open ? `${r.counts.open} שורות עדיין בלי החלטה. ` : ''}אחרי הסגירה הסמל לא יוכל להוסיף דרישות בקישור.`
        : `לבטל את הבקשה ל${r.soldier_name ?? 'סמל המחלקה'}? הקישור שנשלח יפסיק לעבוד.`, r.answered_at ? 'סגירת הבקשה' : 'ביטול הבקשה');
      if (ok) await call(`/refills/${r.id}/close`, { method: 'POST' });
      else render();
    });
    modal.addEventListener('close', () => modal.classList.remove('wide'), { once: true });
  }
  try { r = await api(`/refills/${id}`); } catch (err) { return toast(err.message, true); }
  render();
}
/** מחיקת בקשת "מלא מחדש" – רק עם קוד הכניסה של המנהל המרכזי. */
function deleteRefillFlow(r, platoonName, after) {
  if (!r) return;
  openModal(html`
    <h2>🗑️ מחיקת בקשת "מלא מחדש"</h2>
    <p>הבקשה של <b>${platoonName}</b> מ-${fmtDate(r.created_at)} תימחק מההיסטוריה, עם כל הפריטים והמשלוחים שבה.
      הקישור שנשלח לסמל יפסיק לעבוד. דרישות תשלום שעוד לא שולמו יבוטלו; דרישות ששולמו יישארו בעמוד החייל.</p>
    <p class="sub" style="margin-top:0">המחיקה נרשמת ביומן הפעולות ואי אפשר לבטל אותה.</p>
    <form id="rf-del-form" class="stack">
      <label>קוד הכניסה של המנהל המרכזי
        <input type="password" name="pw" required autocomplete="off"></label>
      <div class="actions"><button type="submit" class="danger">מחיקת הבקשה</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('rf-del-form');
  form.pw.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const res = await api(`/refills/${r.id}/delete`, { method: 'POST', body: { password: form.pw.value } });
      modal.close();
      toast(`הבקשה נמחקה${res.cancelled_payments ? ` · ${res.cancelled_payments} דרישות תשלום שלא שולמו בוטלו` : ''}`);
      after();
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
      form.pw.select();
    }
  });
}

/** מחבר את כפתורי "מלא מחדש" ואת שורות התיעוד בעמוד. */
function bindRefills(p, after) {
  view.querySelectorAll('[data-refill-new]').forEach((b) => b.addEventListener('click', () => refillSendDialog(p, after)));
  view.querySelectorAll('[data-refill-del]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteRefillFlow(p.refills.find((r) => r.id === Number(b.dataset.refillDel)), p.name, after);
  }));
  view.querySelector('[data-refill-pdf]')?.addEventListener('click', (e) => exportRefillPdf(p, e.currentTarget));
  view.querySelector('[data-refill-csv]')?.addEventListener('click', () => exportRefillCsv(p));
  view.querySelectorAll('tr[data-refill]').forEach((tr) => {
    const open = (e) => { if (e.target.closest('[data-refill-del]')) return; e.stopPropagation(); refillDialog(Number(tr.dataset.refill), after); };
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(e); });
  });
}

// ---------- דרישות תשלום (ביט) ----------
const PAY_STATUS = {
  open: ['⏳ ממתין לתשלום', 'open'], paid: ['✓ שולם – לקנות', 'paid'], purchased: ['🛒 נקנה – להעביר למחלקה', 'purchased'],
  delivered: ['📦 הועבר למחלקה', 'delivered'], cancelled: ['בוטל', 'cancelled'],
};
/** מי אישר שהתשלום התקבל. */
const paidByText = (p) => (p.paid_source === 'sergeant' ? `אישור ${p.sergeant_name ? `הסמל ${p.sergeant_name}` : 'סמל המחלקה'} בקישור` : p.paid_by_name ? `סומן ע"י ${p.paid_by_name}` : '');
/** שלבי הטיפול בדרישה: שולם ← נקנה ← הועבר, עם תאריך ושעה לכל שלב. */
const payTimeline = (p) => html`<div class="pay-steps">
  ${p.paid_at ? html`<div>✓ שולם ${fmtDate(p.paid_at)}${paidByText(p) ? html` · <span>${paidByText(p)}</span>` : ''}</div>` : ''}
  ${p.purchased_at ? html`<div>🛒 נקנה ${fmtDate(p.purchased_at)}${p.purchased_by_name ? ` · ${p.purchased_by_name}` : ''}</div>` : ''}
  ${p.delivered_at ? html`<div>📦 הועבר ${fmtDate(p.delivered_at)}${p.delivered_by_name ? ` · ${p.delivered_by_name}` : ''}</div>` : ''}
  ${p.cancelled_at ? html`<div>בוטל ${fmtDate(p.cancelled_at)}${p.cancelled_by_name ? ` · ${p.cancelled_by_name}` : ''}</div>` : ''}</div>`;
/** כפתורי השלב הבא בדרישת תשלום (בדף החייל ובהודעות המערכת). */
const payActions = (p) => (p.status === 'open' ? html`<button type="button" class="small secondary" data-pay-paid="${p.id}" title="אם הסמל דיווח בטלפון ולא בקישור">✓ שולם (ידני)</button>
    <button type="button" class="small secondary danger-outline" data-pay-cancel="${p.id}">ביטול</button>`
  : p.status === 'paid' ? html`<button type="button" class="small" data-pay-stage="${p.id}" data-stage="purchased">🛒 נקנה</button>
    <button type="button" class="small secondary" data-pay-unpaid="${p.id}" title="ביטול הסימון שולם">↩</button>`
  : p.status === 'purchased' ? html`<button type="button" class="small" data-pay-stage="${p.id}" data-stage="delivered">📦 הועבר למחלקה</button>
    <button type="button" class="small secondary" data-pay-undo="${p.id}" data-stage="purchased" title="ביטול הסימון נקנה">↩</button>`
  : p.status === 'delivered' ? html`<button type="button" class="small secondary" data-pay-undo="${p.id}" data-stage="delivered" title="ביטול ההעברה">↩</button>` : '');
/** פאנל "דרישות תשלום" בדף החייל: פריטים שנקנים עבורו (לא מהמלאי) והסכום להעברה בביט. */
function paymentsPanel(s) {
  const open = s.payments.filter((p) => p.status === 'open');
  const total = open.reduce((t, p) => t + Number(p.amount), 0);
  return html`<div class="panel pay-panel${open.length ? ' has-open' : ''}" id="soldier-payments" style="margin-top:16px">
    <div class="actions" style="justify-content:space-between;align-items:center">
      <h2 style="margin:0">💳 דרישות תשלום${open.length ? html` <span class="pay-total">לתשלום: ${fmtShekel(total)}</span>` : ''}</h2>
      ${open.length && !READ_ONLY ? html`<button type="button" class="small edit-only" id="pay-remind" title="הודעה לחייל עם כל מה שפתוח והסכום להעברה בביט">📤 הודעת תשלום לחייל</button>` : ''}
    </div>
    <p class="sub">פריטים שאין במלאי ונקנים עבור ${s.first_name}, מתוך "מלא מחדש". החייל מעביר את הסכום בביט, <b>סמל המחלקה מאשר בקישור שהתשלום התקבל</b>, ורק אז קונים את הפריט ומעבירים אותו למחלקה.</p>
    <table class="pay-table"><thead><tr><th>פריט</th><th class="num">כמות</th><th class="num">סכום</th><th>נדרש</th><th>מצב</th><th></th></tr></thead><tbody>
      ${s.payments.map((p) => html`<tr class="pay-row ${p.status}">
        <td data-label="פריט"><b>${p.item_name}</b>${p.note ? html`<div class="sub" style="margin:0">${p.note}</div>` : ''}
          <div class="sub" style="margin:0">🔄 מלא מחדש · ${p.platoon_name ?? ''}${p.refill_created_at ? ` · ${fmtDate(p.refill_created_at)}` : ''}</div></td>
        <td data-label="כמות" class="num">${p.quantity}</td>
        <td data-label="סכום" class="num"><b>${fmtShekel(p.amount)}</b></td>
        <td data-label="נדרש">${fmtDate(p.created_at)}${p.created_by_name ? html`<div class="sub" style="margin:0">ע"י ${p.created_by_name}</div>` : ''}</td>
        <td data-label="מצב"><span class="pay-st ${PAY_STATUS[p.status][1]}">${PAY_STATUS[p.status][0]}</span>${payTimeline(p)}</td>
        <td class="num row-actions edit-only">${payActions(p)}</td>
      </tr>`)}
    </tbody></table>
  </div>`;
}
function bindPayments(s, after) {
  bindPaymentActions(s.payments, after);
  const remind = document.getElementById('pay-remind');
  remind?.addEventListener('click', () => guarded(remind, async () => {
    try {
      const { message } = await api(`/soldiers/${s.id}/payment-message`, { method: 'POST' });
      showMessageResult('💳 הודעת תשלום לחייל', message);
      after();
    } catch (err) { toast(err.message, true); }
  }));
}
/** שולם / נקנה / הועבר / ביטול – הכפתורים של דרישות התשלום. */
function bindPaymentActions(payments, after) {
  const find = (id) => payments.find((p) => p.id === Number(id));
  view.querySelectorAll('[data-pay-stage]').forEach((b) => b.addEventListener('click', () => guarded(b, async () => {
    const p = find(b.dataset.payStage);
    try {
      await api(`/payments/${p.id}/${b.dataset.stage}`, { method: 'POST', body: { on: true } });
      toast(b.dataset.stage === 'purchased' ? `🛒 ${p.item_name} סומן כנקנה` : `📦 ${p.item_name} הועבר ל${p.platoon_name ?? 'מחלקה'}`);
      after();
    } catch (err) { toast(err.message, true); }
  })));
  view.querySelectorAll('[data-pay-undo]').forEach((b) => b.addEventListener('click', async () => {
    const p = find(b.dataset.payUndo);
    const label = b.dataset.stage === 'purchased' ? '"נקנה"' : '"הועבר למחלקה"';
    if (!(await askConfirm(`לבטל את הסימון ${label} על ${p.item_name}?`, 'ביטול הסימון'))) return;
    try { await api(`/payments/${p.id}/${b.dataset.stage}`, { method: 'POST', body: { on: false } }); after(); } catch (err) { toast(err.message, true); }
  }));
  view.querySelectorAll('[data-pay-paid]').forEach((b) => b.addEventListener('click', () => guarded(b, async () => {
    const p = find(b.dataset.payPaid);
    if (!(await askConfirm(`לסמן ידנית ש${p.soldier_name} שילם ${fmtShekel(p.amount)} על ${p.item_name}? בדרך כלל סמל המחלקה מאשר את זה בקישור שלו. אחרי הסימון אפשר לקנות את הפריט.`, '✓ שולם'))) return;
    try { await api(`/payments/${p.id}/paid`, { method: 'POST', body: { paid: true } }); toast('💳 סומן כשולם – אפשר לקנות'); after(); } catch (err) { toast(err.message, true); }
  })));
  view.querySelectorAll('[data-pay-unpaid]').forEach((b) => b.addEventListener('click', async () => {
    const p = find(b.dataset.payUnpaid);
    if (!(await askConfirm(`לבטל את הסימון "שולם" על ${p.item_name} (${fmtShekel(p.amount)})?`, 'ביטול הסימון'))) return;
    try { await api(`/payments/${p.id}/paid`, { method: 'POST', body: { paid: false } }); after(); } catch (err) { toast(err.message, true); }
  }));
  view.querySelectorAll('[data-pay-cancel]').forEach((b) => b.addEventListener('click', async () => {
    const p = find(b.dataset.payCancel);
    if (!(await askConfirm(`לבטל את דרישת התשלום על ${p.item_name} (${fmtShekel(p.amount)})? ההיסטוריה נשמרת.`, 'ביטול הדרישה'))) return;
    try { await api(`/payments/${p.id}/cancel`, { method: 'POST' }); after(); } catch (err) { toast(err.message, true); }
  }));
}

const LOSS_STATUS = {
  held: ['בחתימת החייל', 'lost-st held'],
  written_off: ['זוכה – נגרע מהמלאי', 'lost-st off'],
  found: ['נמצא – הסימון בוטל', 'lost-st found'],
  received: ['התקבל – חזר למלאי', 'lost-st found'],
};
/**
 * מתג ✓ / ✗ (נשפט / התקבל). כשמסומן ✓ המצב נעול 🔒 – לחזרה ל-✗ נדרשת סיסמה.
 * yes / no: מאפייני הכפתורים (raw). בתצוגה בלבד – הכל נעול.
 */
function ynCell(on, { yes, no, label, date }) {
  return html`<div class="yn${on ? ' locked' : ''}" role="group" aria-label="${label}">
      <button type="button" class="y${on ? ' on' : ''}" ${READ_ONLY || on ? raw('disabled') : yes} aria-pressed="${!!on}" aria-label="${label}: כן">✓</button>
      <button type="button" class="n${on ? '' : ' on'}" ${READ_ONLY || !on ? raw('disabled') : no} aria-pressed="${!on}" aria-label="${label}: לא">✗</button>
    </div>${on ? html`<span class="yn-lock" title="נעול – לשינוי נדרשת סיסמה">🔒</span>` : ''}
    ${date ? html`<div class="sub yn-date">${date}</div>` : ''}`;
}
/** חלון סיסמה לפתיחת מצב נעול. מחזיר את הסיסמה, או null בביטול. */
function askPassword(text) {
  return new Promise((resolve) => {
    openModal(html`<h2>🔒 מצב נעול</h2>
      <p>${text}</p>
      <form id="pw-form" class="stack">
        <label>הסיסמה שלך${currentUser ? ` (${currentUser.display_name})` : ''}
          <input type="password" id="pw-input" autocomplete="current-password" required></label>
        <div class="actions"><button type="submit">פתיחה ושינוי</button><button type="button" class="secondary" data-close>ביטול</button></div>
      </form>`);
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    document.getElementById('pw-input').focus();
    document.getElementById('pw-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = document.getElementById('pw-input').value;
      finish(v); modal.close();
    });
    modal.addEventListener('close', () => finish(null), { once: true });
  });
}
/** מונע לחיצה כפולה: כל הכפתורים בקבוצה נעולים עד שהפעולה מסתיימת. */
async function guarded(btn, fn) {
  const group = [...(btn.closest('.yn, td')?.querySelectorAll('button') ?? [btn])];
  if (btn.dataset.busy) return;
  const was = group.map((x) => x.disabled);
  group.forEach((x) => { x.dataset.busy = '1'; x.disabled = true; });
  try { return await fn(); } finally { group.forEach((x, i) => { delete x.dataset.busy; x.disabled = was[i]; }); }
}
/** טבלת היסטוריית אובדן ציוד (עמוד מחלקה / עמוד חייל). */
function lossesTable(losses, { withSoldier = true, withPlatoon = false } = {}) {
  return html`<table class="losses-table">
    <thead><tr>${withSoldier ? html`<th>חייל</th>` : ''}${withPlatoon ? html`<th>מחלקה</th>` : ''}<th>פריט</th><th>מספר סידורי</th><th class="num">כמות</th><th>תאריך האובדן</th><th>דווח ע"י</th><th>הערה</th><th>מצב</th><th>נשפט</th><th>התקבל</th><th></th></tr></thead>
    <tbody>
    ${losses.map((l) => html`<tr class="${l.active ? '' : 'loss-found'}">
      ${withSoldier ? html`<td data-label="חייל" class="lc-head">${l.soldier_exists ? html`<a href="#/soldier/${l.soldier_id}"><b>${l.soldier_name}</b></a>` : html`<b>${l.soldier_name}</b> <span class="sub" style="margin:0">(נמחק מהמערכת)</span>`}${l.personal_number ? html` <span class="mono sub" style="margin:0">${l.personal_number}</span>` : ''}</td>` : ''}
      ${withPlatoon ? html`<td data-label="מחלקה">${l.platoon_id ? html`<a href="#/platoon/${l.platoon_id}">${l.platoon_name ?? '—'}</a>` : l.platoon_name ?? '—'}</td>` : ''}
      <td data-label="פריט" class="lc-item">${l.item_name}</td><td data-label="מספר סידורי" class="mono${l.serial ? '' : ' lc-hide'}">${l.serial ?? '—'}</td><td data-label="כמות" class="num">${l.quantity}</td>
      <td data-label="תאריך האובדן">${fmtDate(l.lost_at)}</td><td data-label="דווח ע&quot;י">${l.reported_by ?? '—'}</td><td data-label="הערה" class="${l.note ? '' : 'lc-hide'}">${l.note ?? ''}</td>
      <td data-label="מצב"><span class="${LOSS_STATUS[l.status][1]}">${LOSS_STATUS[l.status][0]}</span>${!l.active && l.status !== 'found' ? html` <span class="lost-st past" title="הסימון אופס יום אחרי יום השחרור">תקופה קודמת</span>` : ''}${l.returned_at ? html`<div class="sub" style="margin:2px 0 0">${fmtDate(l.returned_at)}${l.returned_by_name ? ` · ${l.returned_by_name}` : ''}</div>`
        : l.found_at ? html`<div class="sub" style="margin:2px 0 0">${fmtDate(l.found_at)}${l.found_by_name ? ` · ${l.found_by_name}` : ''}</div>` : ''}
        ${l.reminder ? html`<div class="loss-reminder">📞 ${l.reminder}</div>` : ''}</td>
      <td data-label="נשפט" class="lc-yn${l.status === 'found' ? ' lc-hide' : ''}">${l.status === 'found' ? '—' : ynCell(l.judged, {
          yes: raw(`data-judge="${l.id}" data-v="1" data-held="${l.status === 'held' ? '1' : ''}" data-name="${esc(l.item_name)}" title="סימון: החייל נשפט"`),
          no: raw(`data-judge="${l.id}" data-v="0" title="נעול – לביטול &quot;נשפט&quot; נדרשת הסיסמה שלך"`),
          label: 'נשפט', date: l.judged_at && fmtDate(l.judged_at) })}</td>
      <td data-label="התקבל" class="lc-yn${l.status === 'found' ? ' lc-hide' : ''}">${l.status === 'found' ? '—' : ynCell(l.received, {
          yes: raw(`data-received="${l.id}" data-serial="${l.status === 'written_off' ? esc(l.serial ?? '') : ''}" data-name="${esc(l.item_name)}" data-qty="${l.quantity}" title="סימון: הפריט התקבל – חוזר למלאי"`),
          no: raw(`data-unreceive="${l.id}" data-name="${esc(l.item_name)}" title="נעול – לביטול &quot;התקבל&quot; נדרשת הסיסמה שלך (הפריט יירד שוב מהמלאי)"`),
          label: 'התקבל', date: l.received && `${fmtDate(l.received_at)}${l.received_by_name ? ` · ${l.received_by_name}` : ''}` })}</td>
      <td class="num row-actions lc-actions"><button type="button" class="small secondary" data-loss-pdf="${l.id}" title="דו&quot;ח PDF על הפריט שאבד">📄 PDF</button>
        ${l.status === 'held' ? html`<button type="button" class="small secondary edit-only" data-found="${l.id}" title="הפריט נמצא – מבטל את סימון האובדן">נמצא</button>` : ''}</td>
    </tr>`)}
    </tbody>
  </table>`;
}
/** כפתורי הפעולה בטבלאות האובדן: נמצא / נשפט / התקבל. */
function bindLossActions(after) {
  view.querySelectorAll('[data-found]').forEach((b) => b.addEventListener('click', () => markFound(b.dataset.found, after)));
  view.querySelectorAll('[data-loss-pdf]').forEach((b) => b.addEventListener('click', () => exportLossReport(b.dataset.lossPdf, b)));
  view.querySelectorAll('[data-judge]').forEach((b) => b.addEventListener('click', () => guarded(b, async () => {
    const judged = b.dataset.v === '1';
    let password;
    if (judged) {
      if (!await askConfirm(b.dataset.held
        ? `החייל נשפט על ${b.dataset.name}? הוא יזוכה אוטומטית על הפריט (הפריט נגרע מהמלאי ולא חוזר למחסן) והסימון האדום ליד שמו יוסר. אחרי הסימון המצב ננעל.`
        : `לסמן שהחייל נשפט על ${b.dataset.name}? אחרי הסימון המצב ננעל, ושינוי יחייב סיסמה.`, '✓ נשפט')) return;
    } else {
      password = await askPassword('"נשפט" נעול. כדי להחזיר ל"לא נשפט" יש להזין את הסיסמה שלך.');
      if (password == null) return;
    }
    try {
      await api(`/losses/${b.dataset.judge}`, { method: 'PUT', body: { judged, password } });
      toast(judged ? (b.dataset.held ? 'נשפט – החייל זוכה על הפריט 🔒' : 'סומן: נשפט 🔒') : 'נפתח – סומן: לא נשפט');
      after();
    } catch (err) { toast(err.message, true); }
  })));
  view.querySelectorAll('[data-received]').forEach((b) => b.addEventListener('click', () => guarded(b, () => markReceived(b.dataset, after))));
  view.querySelectorAll('[data-unreceive]').forEach((b) => b.addEventListener('click', () => guarded(b, async () => {
    const password = await askPassword(`"התקבל" נעול. ביטול הקבלה יוריד שוב את ${b.dataset.name} מהמלאי. כדי להמשיך יש להזין את הסיסמה שלך.`);
    if (password == null) return;
    try {
      await api(`/losses/${b.dataset.unreceive}/unreceive`, { method: 'POST', body: { password } });
      toast('נפתח – הקבלה בוטלה והפריט ירד מהמלאי');
      after();
    } catch (err) { toast(err.message, true); }
  })));
}
function markReceived({ received: id, serial, name, qty }, after) {
  openModal(html`<h2>הפריט התקבל</h2>
    <p>${name}${Number(qty) > 1 ? ` × ${qty}` : ''} יחזור <b>מיד ואוטומטית למלאי</b> ויהיה זמין להחתמה.</p>
    <form id="recv-form" class="stack">
      ${serial ? html`<label>מספר סידורי של הפריט שהתקבל<input name="serial" required value="${serial}" class="mono"></label>` : ''}
      <div class="actions"><button type="submit">התקבל – החזרה למלאי</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('recv-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = form.querySelector('[type=submit]');
    if (submit.disabled) return; // לחיצה כפולה – לא מחזירים למלאי פעמיים
    submit.disabled = true;
    try {
      await api(`/losses/${id}/received`, { method: 'POST', body: serial ? { serial: form.serial.value.trim() } : {} });
      modal.close();
      toast('הפריט התקבל וחזר למלאי 🔒');
      after();
    } catch (err) { submit.disabled = false; toast(err.message, true); }
  });
}
async function markFound(lossId, after) {
  if (!(await askConfirm('הפריט נמצא? סימון האובדן יבוטל והפריט יחזור להיות ציוד רגיל בחתימת החייל. הדיווח יישאר בהיסטוריה כ"נמצא".', 'כן, נמצא'))) return;
  try {
    await api(`/losses/${lossId}/found`, { method: 'POST' });
    toast('סימון האובדן בוטל');
    after();
  } catch (err) { toast(err.message, true); }
}

/** בחירת מפקד המחלקה מבין חיילי המחלקה. מחזיר מזהה חייל, null (ללא מפקד) או undefined (ביטול). */
function chooseCommander(p) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    openModal(html`<h2>מפקד ${p.name}</h2>
      <p class="sub">המפקד מקבל בוואטסאפ את דיווחי "אובדן ציוד" על חיילי המחלקה.</p>
      <form id="cmd-form" class="stack">
        <label>מפקד המחלקה<select name="soldier_id">
          <option value="">ללא מפקד</option>
          ${p.soldiers.filter((s) => !isGuardian(s)).map((s) => html`<option value="${s.id}" ${p.commander?.id === s.id ? 'selected' : ''}>${fullName(s)}${s.role ? ` · ${s.role}` : ''}${s.phone ? '' : ' (אין טלפון)'}</option>`)}
        </select></label>
        <div class="actions"><button type="submit">שמירה</button><button type="button" class="secondary" data-close>ביטול</button></div>
      </form>`);
    modal.addEventListener('close', () => finish(undefined), { once: true });
    document.getElementById('cmd-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = e.target.soldier_id.value;
      finish(v ? Number(v) : null);
      modal.close();
    });
  });
}

async function renderPlatoon(platoonId) {
  const p = await api('/platoons/' + platoonId);
  view.innerHTML = html`
    <div class="crumbs"><a href="#/">מחלקות</a> / ${p.name}</div>
    <div class="actions" style="justify-content:space-between">
      <h1 class="unit-head">${raw(platoonArt(p.name, 'unit-art small'))}${p.name}</h1>
      <button class="secondary" id="platoon-report">📄 דו"ח ציוד (PDF)</button>
    </div>
    <p class="sub">${p.soldiers.filter((s) => !isGuardian(s)).length} חיילים במצבה${p.soldiers.some(isGuardian)
      ? html` · ${raw(WINGS_SVG)} ${p.soldiers.filter(isGuardian).length === 1 ? 'מלאך שומר' : `${p.soldiers.filter(isGuardian).length} מלאכים שומרים`} (לא נספרים)` : ''}. לחץ על חייל כדי להחתים אותו על ציוד או לזכות אותו.</p>
    <p class="commander-line">🎖️ מפקד המחלקה: ${p.commander
      ? html`<b>${fullName(p.commander)}</b>${p.commander.phone ? html` · <span class="mono">${fmtPhone(p.commander.phone)}</span>` : html` · <span class="warn-text">אין טלפון</span>`}${p.commander.by_role ? html` <span class="sub" style="margin:0">(לפי התפקיד)</span>` : ''}`
      : html`<span class="warn-text">לא הוגדר – דיווחי "אובדן ציוד" לא יישלחו</span>`}
      <button type="button" class="link-btn edit-only" id="set-commander">${p.commander ? 'שינוי' : 'הגדרת מפקד'}</button></p>
    ${((active) => active.length ? html`<a class="lost-alert" href="#losses" data-jump-losses>🚫 אובדן ציוד: ${((n) => (n === 1 ? 'חייל אחד איבד' : `${n} חיילים איבדו`))(new Set(active.map((l) => l.soldier_id)).size)} ציוד (${((n) => (n === 1 ? 'פריט אחד' : `${n} פריטים`))(active.reduce((n, l) => n + l.quantity, 0))}) – לפירוט ↓</a>` : '')(p.losses.filter((l) => l.marked))}
    <div class="panel">
      ${p.soldiers.length ? html`
      <table>
        <thead><tr><th style="width:34px" title="אישור החייל"></th><th>שם פרטי</th><th>שם משפחה</th><th>תפקיד</th><th>מספר אישי</th><th>תעודת זהות</th><th>טלפון</th><th class="num">פריטים בחתימה</th><th class="edit-only"></th></tr></thead>
        <tbody>
        ${p.soldiers.map((s) => html`
          <tr class="clickable${isGuardian(s) ? ' guardian-row' : ''}${s.items_lost ? ' lost-row' : ''}" data-href="#/soldier/${s.id}">
            <td class="num" data-confirm="${s.id}">${confirmMark(s)}</td>
            <td>${isGuardian(s) ? raw(WINGS_SVG) : ''} ${s.first_name}${s.items_lost ? html` <span class="loss-mark" title="אובדן ציוד: ${s.items_lost} פריטים" aria-label="אובדן ציוד">🚫</span>` : ''}${s.payments_open ? html` <span class="pay-mark" title="${s.payments_open === 1 ? 'דרישת תשלום פתוחה' : `${s.payments_open} דרישות תשלום פתוחות`}" aria-label="דרישת תשלום פתוחה">💳</span>` : ''}</td><td>${s.last_name}</td><td>${roleText(s)}</td>
            <td class="mono">${s.personal_number ?? '—'}</td><td class="mono">${s.id_number ?? '—'}</td>
            <td class="mono">${fmtPhone(s.phone)}</td><td class="num">${s.items_signed}</td>
            <td class="num edit-only">${isGuardian(s) ? '' : html`<a class="btn small sign-link" href="#/soldier/${s.id}">החתמה / זיכוי</a>`}</td>
          </tr>`)}
        </tbody>
      </table>` : raw('<div class="empty">אין חיילים במחלקה</div>')}
    </div>
    <div class="panel losses-panel${p.losses.some((l) => l.active) ? ' has-losses' : ''}" id="losses" style="margin-top:16px">
      <h2>🚫 אובדן ציוד</h2>
      <p class="sub" style="margin-bottom:10px">כל דיווחי האובדן נשמרים לתמיד – גם אחרי שהחייל זוכה (הפריט נגרע מהמלאי) ואפילו אם נמחק מהמערכת. הסימונים האדומים מתאפסים יום אחרי יום השחרור.</p>
      ${p.losses.some((l) => l.active) ? lossesTable(p.losses.filter((l) => l.active)) : raw('<div class="empty">אין אובדן ציוד בתקופה הנוכחית 👍</div>')}
      ${p.losses.some((l) => !l.active) ? html`<details class="past-losses"><summary>היסטוריה מתקופות קודמות (${p.losses.filter((l) => !l.active).length})</summary>
        ${lossesTable(p.losses.filter((l) => !l.active))}</details>` : ''}
    </div>
    <div class="panel kits-panel" id="kits" style="margin-top:16px">
      <div class="actions" style="justify-content:space-between">
        <h2>🧰 ערכות מחלקתיות של ${p.name}</h2>
        <button type="button" class="secondary small edit-only" id="new-kit">+ ערכה חדשה</button>
      </div>
      <p class="sub" style="margin:0 0 12px">ערכה = קבוצת פריטים שנחתמת כיחידה אחת. אחרי ההחתמה אפשר להוסיף פריטים, ולזכות על כל פריט בנפרד או על הערכה כולה.</p>
      ${p.kits.length ? html`<div class="kit-cards">${p.kits.map((k) => html`
        <div class="kit-card">
          <div class="kit-card-head">
            <b>🧰 ${k.name}</b>
            <span class="badge ${k.items.length ? (k.complete_available ? 'sent' : 'failed') : ''}">${k.items.length
              ? (k.complete_available ? `${k.complete_available} ערכות שלמות זמינות` : 'אין ערכה שלמה במלאי') : 'אין רכיבים'}</span>
          </div>
          ${k.items.length ? html`<ul class="kit-parts">${k.items.map((i) => html`<li><span>${i.name}${i.quantity > 1 ? ` × ${i.quantity}` : ''}</span>
            <span class="sub" style="margin:0">${i.platoon_id ? 'מחלקתי' : 'מלאי כללי'} · ${stockCell(i)}</span></li>`)}</ul>`
            : raw('<p class="empty" style="padding:8px 0">עדיין אין רכיבים בערכה – לחצו "עריכה" כדי להוסיף.</p>')}
          <div class="actions edit-only">
            <button type="button" class="small" data-kit-sign="${k.id}" ${k.items.length && p.soldiers.length ? '' : raw('disabled')}>החתמה</button>
            <button type="button" class="small secondary" data-kit-edit="${k.id}">עריכה</button>
            <button type="button" class="small secondary danger-outline" data-kit-del="${k.id}">מחיקה</button>
          </div>
        </div>`)}</div>` : raw('<div class="empty">אין עדיין ערכות למחלקה</div>')}
    </div>
    <div class="panel" style="margin-top:16px">
      <div class="actions" style="justify-content:space-between;align-items:center">
        <h2 style="margin:0">ציוד מחלקתי של ${p.name}</h2>
        <button class="edit-only" data-refill-new title="הודעה לסמל המחלקה: דבר אליי, מה אתם צריכים?">🔄 מלא מחדש</button>
      </div>
      <p class="sub" style="margin-bottom:12px">ציוד ששייך ל${p.name} בלבד: רק חיילי היחידה יכולים לחתום עליו. לחצו "החתמה" כדי להחתים פריט על חייל מהיחידה.</p>
      ${p.equipment.length ? html`
      <table id="unit-equipment">
        <thead><tr><th>פריט</th><th>קטגוריה</th><th>ניהול</th><th class="num">סה"כ</th><th class="num">בחתימה</th><th class="num">זמין</th><th class="edit-only"></th></tr></thead>
        <tbody>
        ${p.equipment.map((i) => html`
          <tr class="clickable ${stockRowClass(i)}" data-href="#/item/${i.id}">
            <td>${i.name}</td><td>${i.category}</td><td>${i.serialized ? 'לפי מספר סידורי' : 'כמותי'}</td>
            <td class="num">${i.total}</td><td class="num">${i.assigned}</td>
            <td class="num">${stockCell(i)}</td>
            <td class="num row-actions edit-only"><button class="small" data-sign-item="${i.id}" ${i.available && p.soldiers.length ? '' : raw('disabled title="אין מלאי זמין"')}>החתמה</button>
              <button class="small secondary" data-edit-item="${i.id}">עריכה</button>
              <button class="small secondary danger-outline" data-del-unit-item="${i.id}"
                title="${i.assigned ? 'יש לזכות את כל היחידות לפני מחיקה' : 'מחיקת הפריט מהציוד המחלקתי'}">מחיקה</button></td>
          </tr>`)}
        </tbody>
      </table>` : raw('<div class="empty">עדיין אין ציוד ייעודי ליחידה</div>')}
      <details class="edit-only" style="margin-top:14px" ${p.equipment.length ? '' : raw('open')}>
        <summary class="btn secondary" style="display:inline-block">הוספת ציוד ייעודי</summary>
        <form id="add-unit-item" class="stack" style="margin-top:12px">
          ${newItemFields([...new Set(p.equipment.map((i) => i.category))], '', p.name)}
          <div class="actions"><button type="submit">הוסף ל${p.name}</button></div>
        </form>
      </details>
    </div>
    ${refillHistory(p)}
    <div class="panel edit-only" style="margin-top:16px">
      <h2>הוספת חייל ל${p.name}</h2>
      <form id="add-soldier" class="stack">
        ${raw(soldierFields())}
        <div class="actions"><button type="submit">הוסף חייל</button></div>
      </form>
    </div>`;
  document.getElementById('platoon-report').addEventListener('click', (e) => exportPlatoonReport(p, e.currentTarget));
  view.querySelector('[data-jump-losses]')?.addEventListener('click', (e) => {
    e.preventDefault();
    document.getElementById('losses').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('set-commander').addEventListener('click', async () => {
    const chosen = await chooseCommander(p);
    if (chosen === undefined) return;
    try {
      await api(`/platoons/${p.id}/commander`, { method: 'PUT', body: { soldier_id: chosen } });
      toast('מפקד המחלקה נשמר');
      renderPlatoon(platoonId);
    } catch (err) { toast(err.message, true); }
  });
  bindLossActions(() => renderPlatoon(platoonId));
  bindRowLinks();
  startPoll(async () => {
    const fresh = await api('/platoons/' + platoonId);
    for (const x of fresh.soldiers) {
      const cell = view.querySelector(`[data-confirm="${x.id}"]`);
      if (cell) cell.innerHTML = confirmMark(x);
    }
  });
  view.querySelectorAll('[data-edit-item]').forEach((b) => b.addEventListener('click', () =>
    editItemDialog(p.equipment.find((i) => i.id === Number(b.dataset.editItem)), () => renderPlatoon(platoonId)).catch((err) => toast(err.message, true))));
  const reload = () => renderPlatoon(platoonId);
  document.getElementById('new-kit').addEventListener('click', () => platoonKitDialog(p, null, reload).catch((err) => toast(err.message, true)));
  view.querySelectorAll('[data-kit-edit]').forEach((b) => b.addEventListener('click', () =>
    platoonKitDialog(p, p.kits.find((k) => k.id === Number(b.dataset.kitEdit)), reload).catch((err) => toast(err.message, true))));
  view.querySelectorAll('[data-kit-del]').forEach((b) => b.addEventListener('click', async () => {
    const k = p.kits.find((x) => x.id === Number(b.dataset.kitDel));
    if (!await askConfirm(`למחוק את ${k.name}? ציוד שכבר הוחתם במסגרת הערכה נשאר אצל החיילים.`, 'מחיקת הערכה')) return;
    try { await api('/kits/' + k.id, { method: 'DELETE' }); toast(`${k.name} נמחקה`); reload(); } catch (err) { toast(err.message, true); }
  }));
  view.querySelectorAll('[data-kit-sign]').forEach((b) => b.addEventListener('click', () => {
    const k = p.kits.find((x) => x.id === Number(b.dataset.kitSign));
    const soldiers = p.soldiers.filter((x) => !isGuardian(x));
    openModal(html`<h2>החתמת ${k.name}</h2>
      <p>בחרו חייל מ${p.name}. הערכה תיכנס לרשימת ההחתמה שלו (עם מספרים סידוריים שנבחרו אוטומטית), ושם אפשר להוסיף פריטים או להסיר לפני החתימה.</p>
      <form id="kit-sign-form" class="stack">
        <label>חייל<select name="soldier" required><option value="">בחרו חייל…</option>
          ${soldiers.map((x) => html`<option value="${x.id}">${x.first_name} ${x.last_name}${x.role ? ` · ${x.role}` : ''}</option>`)}</select></label>
        <div class="actions"><button type="submit">המשך להחתמה</button><button type="button" class="secondary" data-close>ביטול</button></div>
      </form>`);
    document.getElementById('kit-sign-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const sid = e.target.soldier.value;
      sessionStorage.setItem('maflag-pending-kit', `${sid}:${k.id}`);
      modal.close();
      location.hash = '#/soldier/' + sid;
    });
  }));
  const scrollTo = sessionStorage.getItem('maflag-scroll');
  if (scrollTo === 'kits' || scrollTo === 'refills') {
    sessionStorage.removeItem('maflag-scroll');
    document.getElementById(scrollTo).scrollIntoView({ block: 'start' });
  }
  view.querySelectorAll('[data-del-unit-item]').forEach((b) => b.addEventListener('click', () =>
    deleteItemFlow(p.equipment.find((i) => i.id === Number(b.dataset.delUnitItem)), () => renderPlatoon(platoonId))));
  view.querySelectorAll('[data-sign-item]').forEach((b) => b.addEventListener('click', () =>
    signDedicated(p, p.equipment.find((i) => i.id === Number(b.dataset.signItem))).catch((err) => toast(err.message, true))));
  bindNewItemForm(document.getElementById('add-unit-item'), { platoon_id: Number(platoonId) }, () => renderPlatoon(platoonId));
  bindRefills(p, () => renderPlatoon(platoonId));
  document.getElementById('add-soldier').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const s = await api('/soldiers', { method: 'POST', body: { ...formData(e.target), platoon_id: Number(platoonId) } });
      toast(`${fullName(s)} נוסף ל${p.name}`);
      renderPlatoon(platoonId);
    } catch (err) { toast(err.message, true); }
  });
}

// ---------- ציוד לוחם מלא: עריכת הרשימה ----------
/**
 * עריכת ערכה מחלקתית (או יצירת חדשה): שם, רכיבים מהמלאי הכללי / מהציוד המחלקתי וכמויות,
 * והוספת רכיב חדש שלא קיים עדיין במלאי (נוצר כציוד מחלקתי של המחלקה).
 */
async function platoonKitDialog(p, kit, after) {
  let allItems = await api('/items');
  let name = kit?.name ?? '';
  const lines = (kit?.items ?? []).map((i) => ({ item_id: i.item_id, name: i.name, serialized: i.serialized, quantity: i.quantity }));
  const choosable = () => allItems.filter((i) => !i.platoon_id || i.platoon_id === p.id);
  const draw = () => {
    const used = new Set(lines.map((l) => l.item_id));
    const opts = choosable().filter((i) => !used.has(i.id));
    const own = opts.filter((i) => i.platoon_id), general = opts.filter((i) => !i.platoon_id);
    openModal(html`<h2>🧰 ${kit ? `עריכת ${kit.name}` : `ערכה חדשה ל${p.name}`}</h2>
      <label>שם הערכה<input id="pk-name" maxlength="80" value="${name}" placeholder="לדוגמה: ערכת מרגמה" required></label>
      <h3 style="margin:14px 0 6px">רכיבים (${lines.length})</h3>
      <table class="kit-edit"><tbody>
      ${lines.length ? lines.map((l, k) => html`<tr><td>${l.name}${l.serialized ? html` <span class="badge">מס' סידורי</span>` : ''}</td>
        <td class="num"><input type="number" min="1" max="999" value="${l.quantity}" data-pq="${k}" style="width:70px" aria-label="כמות"></td>
        <td class="num"><button type="button" class="secondary small" data-pdel="${k}">הסר</button></td></tr>`)
        : raw('<tr><td class="empty">עדיין אין רכיבים</td></tr>')}
      </tbody></table>
      <label style="margin-top:10px">הוספת רכיב קיים<select id="pk-add"><option value="">בחרו פריט…</option>
        ${own.length ? html`<optgroup label="ציוד מחלקתי של ${p.name}">${own.map((i) => html`<option value="${i.id}">${i.name} · ${i.category}</option>`)}</optgroup>` : ''}
        ${general.length ? html`<optgroup label="מלאי כללי">${general.map((i) => html`<option value="${i.id}">${i.name} · ${i.category}</option>`)}</optgroup>` : ''}
      </select></label>
      <details class="pk-new" style="margin-top:10px"><summary class="link-btn">+ רכיב חדש שלא קיים במלאי</summary>
        <div class="stack" style="margin-top:8px">
          <div class="row"><label style="flex:2">שם הרכיב<input id="pk-new-name" maxlength="80" placeholder="לדוגמה: קנה מרגמה"></label>
            <label>קטגוריה<input id="pk-new-cat" maxlength="40" value="${p.name}"></label></div>
          <div class="row"><label class="check"><input type="checkbox" id="pk-new-ser"> לפי מספר סידורי</label>
            <label id="pk-new-qty-wrap">כמות במלאי<input id="pk-new-qty" type="number" min="0" value="0"></label>
            <label id="pk-new-ser-wrap" hidden>מספרים סידוריים (מופרדים בפסיק)<input id="pk-new-serials" dir="ltr"></label></div>
          <div><button type="button" class="secondary small" id="pk-new-add">יצירת הרכיב והוספה לערכה</button>
            <span class="sub" style="margin:0">ייווצר כציוד מחלקתי של ${p.name}</span></div>
        </div></details>
      ${kit?.updated_at ? html`<p class="kit-note">עודכן לאחרונה ${fmtDate(kit.updated_at)}${kit.updated_by ? ` ע"י ${kit.updated_by}` : ''}</p>` : ''}
      <div class="actions" style="margin-top:12px"><button id="pk-save">שמירת הערכה</button><button class="secondary" data-close>ביטול</button></div>`);
    const nameInp = modalBody.querySelector('#pk-name');
    nameInp.addEventListener('input', () => { name = nameInp.value; });
    modalBody.querySelectorAll('[data-pq]').forEach((inp) => inp.addEventListener('change', () => { lines[Number(inp.dataset.pq)].quantity = Number(inp.value); }));
    modalBody.querySelectorAll('[data-pdel]').forEach((b) => b.addEventListener('click', () => { lines.splice(Number(b.dataset.pdel), 1); draw(); }));
    modalBody.querySelector('#pk-add').addEventListener('change', (e) => {
      const it = allItems.find((i) => i.id === Number(e.target.value));
      if (it) { lines.push({ item_id: it.id, name: it.name, serialized: it.serialized, quantity: 1 }); draw(); }
    });
    const ser = modalBody.querySelector('#pk-new-ser');
    ser.addEventListener('change', () => {
      modalBody.querySelector('#pk-new-qty-wrap').hidden = ser.checked;
      modalBody.querySelector('#pk-new-ser-wrap').hidden = !ser.checked;
    });
    modalBody.querySelector('#pk-new-add').addEventListener('click', async (e) => {
      const nm = modalBody.querySelector('#pk-new-name').value.trim();
      if (!nm) return toast('יש לכתוב שם לרכיב', true);
      e.target.disabled = true;
      try {
        const body = { name: nm, category: modalBody.querySelector('#pk-new-cat').value.trim() || p.name, serialized: ser.checked, platoon_id: p.id };
        if (ser.checked) body.serials = modalBody.querySelector('#pk-new-serials').value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
        else body.quantity = Number(modalBody.querySelector('#pk-new-qty').value) || 0;
        const it = await api('/items', { method: 'POST', body });
        allItems = await api('/items');
        lines.push({ item_id: it.id, name: it.name, serialized: it.serialized, quantity: 1 });
        toast(`${it.name} נוסף לציוד המחלקתי ולערכה`);
        draw();
      } catch (err) { toast(err.message, true); e.target.disabled = false; }
    });
    modalBody.querySelector('#pk-save').addEventListener('click', async (e) => {
      if (!name.trim()) return toast('יש לתת שם לערכה', true);
      e.target.disabled = true;
      try {
        const body = { name: name.trim(), items: lines.map(({ item_id, quantity }) => ({ item_id, quantity })) };
        await api(kit ? `/kits/${kit.id}` : `/platoons/${p.id}/kits`, { method: kit ? 'PUT' : 'POST', body });
        modal.close();
        toast(`${body.name} נשמרה`);
        after();
      } catch (err) { toast(err.message, true); e.target.disabled = false; }
    });
  };
  draw();
}

async function kitDialog(allItems) {
  const kit = await api('/kit');
  const lines = kit.items.map((k) => ({ item_id: k.item_id, name: k.name, serialized: k.serialized, quantity: k.quantity }));
  const choosable = allItems.filter((i) => !i.platoon_id);
  const draw = () => {
    const used = new Set(lines.map((l) => l.item_id));
    openModal(html`<h2>🎖️ ציוד לוחם מלא</h2>
      <p class="kit-note">הרשימה שמוחתמת בלחיצה אחת בדף כל חייל. לפריטים עם מספר סידורי המערכת בוחרת אוטומטית מספר זמין.</p>
      <table class="kit-edit"><tbody>
      ${lines.length ? lines.map((l, k) => html`<tr><td>${l.name}${l.serialized ? html` <span class="badge">מס' סידורי</span>` : ''}</td>
        <td class="num"><input type="number" min="1" max="999" value="${l.quantity}" data-kq="${k}" style="width:70px"></td>
        <td class="num"><button type="button" class="secondary small" data-kdel="${k}">הסר</button></td></tr>`)
        : raw('<tr><td class="empty">הרשימה ריקה</td></tr>')}
      </tbody></table>
      <div class="row" style="margin-top:10px">
        <label style="flex:2">הוספת פריט<select id="kit-add"><option value="">בחרו פריט…</option>
          ${choosable.filter((i) => !used.has(i.id)).map((i) => html`<option value="${i.id}">${i.name} · ${i.category}</option>`)}</select></label>
      </div>
      ${kit.updated_at ? html`<p class="kit-note">עודכן לאחרונה ${fmtDate(kit.updated_at)}${kit.updated_by ? ` ע"י ${kit.updated_by}` : ''}</p>` : ''}
      <div class="actions" style="margin-top:12px"><button id="kit-save">שמירת הרשימה</button><button class="secondary" data-close>ביטול</button></div>`);
    modalBody.querySelectorAll('[data-kq]').forEach((inp) => inp.addEventListener('change', () => { lines[Number(inp.dataset.kq)].quantity = Number(inp.value); }));
    modalBody.querySelectorAll('[data-kdel]').forEach((b) => b.addEventListener('click', () => { lines.splice(Number(b.dataset.kdel), 1); draw(); }));
    modalBody.querySelector('#kit-add').addEventListener('change', (e) => {
      const it = choosable.find((i) => i.id === Number(e.target.value));
      if (it) { lines.push({ item_id: it.id, name: it.name, serialized: it.serialized, quantity: 1 }); draw(); }
    });
    modalBody.querySelector('#kit-save').addEventListener('click', async () => {
      try {
        await api('/kit', { method: 'PUT', body: { items: lines.map(({ item_id, quantity }) => ({ item_id, quantity })) } });
        modal.close();
        toast('רשימת "ציוד לוחם מלא" נשמרה');
      } catch (err) { toast(err.message, true); }
    });
  };
  draw();
}

// ---------- חייל ----------
async function renderSoldier(soldierId) {
  const [s, items, platoons] = await Promise.all([api('/soldiers/' + soldierId), api('/items'), api('/platoons')]);
  const cart = [];

  view.innerHTML = html`
    <div class="crumbs"><a href="#/">מחלקות</a> / <a href="#/platoon/${s.platoon_id}">${s.platoon_name}</a> / ${fullName(s)}</div>
    <div class="actions" style="justify-content:space-between">
      <h1>${isGuardian(s) ? raw(WINGS_SVG.replace('class="wings"', 'class="wings big"')) : ''}${fullName(s)}${s.losses.some((l) => l.marked) ? html` <span class="loss-mark big" title="אובדן ציוד" aria-label="אובדן ציוד">🚫</span>` : ''} <span id="name-mark">${confirmMark(s)}</span></h1>
      <div class="actions edit-only">
        <button class="summon-btn" id="summon" ${isGuardian(s) ? raw('hidden') : ''} title="שליחת הודעה לחייל להגיע לחתום על ציוד">📣 זימון לחתימה</button>
        <button class="secondary" id="edit-soldier">עריכת פרטים</button>
        <button class="secondary danger-outline" id="delete-soldier" ${isGuardian(s) ? raw('hidden') : ''} ${s.equipment.length ? raw('disabled title="יש לזכות את כל הציוד לפני מחיקה"') : ''}>מחיקה</button>
      </div>
    </div>
    ${((active) => active.length ? html`<a class="lost-alert" href="#soldier-losses" data-jump-soldier-losses>🚫 אובדן ציוד · ${((n) => (n === 1 ? 'פריט אחד דווח כאבד' : `${n} פריטים דווחו כאבודים`))(active.reduce((n, l) => n + l.quantity, 0))}${
      active.some((l) => l.status === 'held') ? ` (${active.filter((l) => l.status === 'held').reduce((n, l) => n + l.quantity, 0)} עדיין בחתימה)` : ' – זוכו ונגרעו מהמלאי'} – לפירוט ↓</a>` : '')(s.losses.filter((l) => l.marked))}
    <div class="grid two" style="margin-top:12px">
      <div class="panel">
        <h2>פרטים אישיים</h2>
        <dl class="info-list">
          <dt>מחלקה</dt><dd>${s.platoon_name}</dd>
          <dt>תפקיד</dt><dd>${roleText(s)}</dd>
          <dt>מספר אישי</dt><dd>${s.personal_number ? html`<span class="mono">${s.personal_number}</span>` : html`<span class="warn-text">חסר – יש להשלים ב"עריכת פרטים"</span>`}</dd>
          <dt>תעודת זהות</dt><dd class="mono">${s.id_number ?? '—'}</dd>
          <dt>טלפון</dt><dd>${s.phone ? html`<span class="mono">${fmtPhone(s.phone)}</span>` : isGuardian(s) ? '—'
            : html`<span class="warn-text">אין מספר – לא ניתן לשלוח הודעות. הוסיפו ב"עריכת פרטים".</span>`}</dd>
          <dt>פריטים בחתימה</dt><dd>${s.equipment.reduce((n, e) => n + e.quantity, 0)}</dd>
          <dt>אישור החייל</dt><dd id="confirm-box">${confirmBox(s)}</dd>
        </dl>
      </div>
      <div class="panel edit-only" ${isGuardian(s) ? raw('hidden') : ''}>
        <h2>החתמה על ציוד</h2>
        <div class="kit-bar">
          <button type="button" id="add-kit" class="kit-btn">🎖️ ציוד לוחם מלא</button>
          <button type="button" id="edit-kit" class="link-btn">עריכת הרשימה</button>
        </div>
        ${s.kits?.length ? html`<div class="kit-bar pkit-bar">
          ${s.kits.map((k) => html`<button type="button" class="kit-btn pkit-btn" data-pkit="${k.id}" ${k.items.length ? '' : raw('disabled title="אין רכיבים בערכה – הוסיפו בעמוד המחלקה"')}>🧰 ${k.name}${k.items.length ? html` <span class="pkit-n">${k.items.length} רכיבים</span>` : ''}</button>`)}
          <a class="link-btn" href="#/platoon/${s.platoon_id}" data-jump-kits>עריכת הערכות</a>
        </div>` : ''}
        <form id="add-line" class="stack">
          <div class="row">
            <label style="flex:2">פריט
              <div class="combo">
                <input id="item-search" type="search" placeholder="הקלידו שם פריט, קטגוריה או מספר סידורי" autocomplete="off"
                  role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="item-list">
                <input type="hidden" name="item_id">
                <ul id="item-list" class="combo-list" role="listbox" hidden></ul>
              </div>
            </label>
            <label id="qty-wrap">כמות<input name="quantity" type="number" min="1" value="1"></label>
            <label id="serial-wrap" hidden>מספר סידורי<input name="serial" list="serial-opts" placeholder="הקלידו או בחרו מהרשימה" autocomplete="off" inputmode="text"></label>
            <datalist id="serial-opts"></datalist>
          </div>
          <div class="actions"><button type="submit" class="secondary">הוסף לרשימה</button></div>
        </form>
        <table class="cart"><tbody id="cart"></tbody></table>
        <div class="actions" style="margin-top:12px">
          <button id="do-sign" disabled>החתם ושלח הודעה לחייל</button>
        </div>
      </div>
    </div>

    <div class="panel" style="margin-top:16px">
      <h2>ציוד בחתימת החייל</h2>
      ${s.equipment.length ? html`
      <form id="return-form">
        <table>
          <thead><tr><th style="width:36px" class="edit-only"></th><th>פריט</th><th>קטגוריה</th><th>מספר סידורי</th><th class="num">כמות</th><th>תאריך חתימה</th><th class="num edit-only">כמות לזיכוי</th><th class="edit-only">מצב בזיכוי</th></tr></thead>
          <tbody>
          ${s.equipment.map((e) => html`
            <tr class="${e.lost_at ? 'lost-item' : ''}">
              <td class="edit-only"><input type="checkbox" name="ret" value="${e.assignment_id}" ${e.lost_at ? raw('title="אבד – בזיכוי לא יחזור למחסן אלא ייגרע מהמלאי"') : ''}></td>
              <td>${e.item_name}${e.kit_name ? html` <span class="kit-tag" title="הוחתם כחלק מ${e.kit_name}">🧰 ${e.kit_name}</span>` : ''}${e.lost_at ? html` <span class="lost-badge" title="${e.lost_note ?? ''}">אבד · ${fmtDate(e.lost_at)}</span> <span class="sub" style="margin:0">בזיכוי ייגרע מהמלאי</span>` : ''}</td><td>${e.category}</td>
              <td class="mono">${e.serial ?? '—'}</td><td class="num">${e.quantity}</td>
              <td>${fmtDate(e.signed_at)}</td>
              <td class="num edit-only">${e.lost_at ? e.quantity : e.serialized || e.quantity === 1 ? '1' : raw(`<input type="number" name="q-${e.assignment_id}" min="1" max="${e.quantity}" value="${e.quantity}" style="width:70px">`)}</td>
              <td class="edit-only">${e.lost_at ? '—' : html`<div class="cond" role="radiogroup" aria-label="מצב הפריט בזיכוי">
                <label><input type="radio" name="cond-${e.assignment_id}" value="ok" checked><span>תקין</span></label>
                <label class="w"><input type="radio" name="cond-${e.assignment_id}" value="wear"><span>🔧 בלאי</span></label></div>`}</td>
            </tr>`)}
          </tbody>
        </table>
        <div class="actions edit-only" style="margin-top:12px">
          <button type="button" class="secondary small" id="select-all">סמן הכל</button>
          ${[...new Set(s.equipment.filter((e) => e.kit_name && !e.lost_at).map((e) => e.kit_name))].map((n) => html`<button type="button" class="secondary small" data-select-kit="${n}">סמן את ${n}</button>`)}
          <button type="submit">זיכוי הפריטים המסומנים</button>
          <button type="button" class="secondary danger-outline" id="return-all">זיכוי כל הציוד</button>
          <button type="button" class="secondary" id="resend">שלח שוב הודעה עם רשימת הציוד</button>
          <button type="button" class="secondary transfer-btn" id="transfer-btn" title="העברת פריטים מחתימת החייל לחייל אחר">🔄 החלפת חתימות</button>
          <button type="button" class="lost-btn" id="lost-btn" title="סמנו את הפריטים שהחייל איבד">🚫 אובדן ציוד</button>
        </div>
      </form>` : raw('<div class="empty">אין ציוד בחתימת החייל</div>')}
    </div>

    ${s.payments.length ? paymentsPanel(s) : ''}
    ${s.losses.length ? html`<div class="panel losses-panel${s.losses.some((l) => l.active) ? ' has-losses' : ''}" id="soldier-losses" style="margin-top:16px">
      <h2>🚫 היסטוריית אובדן ציוד</h2>
      ${lossesTable(s.losses, { withSoldier: false })}
    </div>` : ''}
    <div class="grid" style="margin-top:16px">
      <div class="panel">
        <h2>יומן החייל</h2>
        ${s.journal.length ? html`
        <table><thead><tr><th>תאריך ושעה</th><th>בוצע ע"י</th><th>פעולה</th><th>פירוט</th></tr></thead><tbody>
        ${s.journal.map((j) => html`<tr><td class="when">${fmtDate(j.created_at)}</td><td class="who">${j.user_name ?? (j.action === 'confirm' ? 'החייל' : '—')}</td>
          <td>${actionBadge(j.action)}</td><td>${j.details}</td></tr>`)}
        </tbody></table>` : raw('<div class="empty">אין פעולות</div>')}
      </div>
      <div class="panel">
        <h2>הודעות שנשלחו</h2>
        ${s.messages.length ? s.messages.map((m) => html`
          <details style="margin-bottom:8px">
            <summary>${fmtDate(m.created_at)} · ${m.user_name ?? ''} · <span class="badge ${m.status}">${STATUS_LABEL[m.status] ?? m.status}</span></summary>
            <div class="msg-preview">${m.body}</div>
          </details>`) : raw('<div class="empty">לא נשלחו הודעות</div>')}
      </div>
    </div>`;

  // החייל השיב "מאשר" בוואטסאפ: המשתמש מסמן את האישור (נרשם ביומן בשמו)
  view.querySelector('#confirm-box').addEventListener('click', async (e) => {
    if (!e.target.closest('[data-reply-confirm]')) return;
    const ok = await askConfirm(`לסמן ש${fullName(s)} השיב/ה "מאשר" בוואטסאפ על הציוד שבחתימתו/ה?`, 'כן, החייל אישר');
    if (!ok) return;
    try {
      const fresh = await api(`/soldiers/${soldierId}/confirm`, { method: 'POST' });
      Object.assign(s, fresh);
      document.getElementById('name-mark').innerHTML = confirmMark(fresh);
      document.getElementById('confirm-box').innerHTML = confirmBox(fresh);
      toast(`האישור של ${fullName(fresh)} נרשם ★`);
    } catch (err) { toast(err.message, true); }
  });

  startPoll(async () => {
    const fresh = await api('/soldiers/' + soldierId);
    if (fresh.confirm_status === s.confirm_status && fresh.confirmed_at === s.confirmed_at) return;
    Object.assign(s, fresh);
    document.getElementById('name-mark').innerHTML = confirmMark(fresh);
    document.getElementById('confirm-box').innerHTML = confirmBox(fresh);
    if (fresh.confirm_status === 'confirmed') toast(`${fullName(fresh)} אישר/ה את קבלת הציוד ★`);
  });

  // --- רשימת החתמה ---
  const lineForm = document.getElementById('add-line');
  const itemSelect = lineForm.item_id;
  const serialSelect = lineForm.serial;
  const itemById = Object.fromEntries(items.map((i) => [i.id, i]));

  let wantedSerial = null; // מספר סידורי שנבחר ישירות מתוצאות החיפוש
  itemSelect.addEventListener('change', async () => {
    const item = itemById[itemSelect.value];
    const serialized = item?.serialized;
    document.getElementById('qty-wrap').hidden = !!serialized;
    document.getElementById('serial-wrap').hidden = !serialized;
    if (serialized) {
      const serials = await serialsOf(item.id);
      serialLists[item.id] = serials;
      const taken = new Set(cart.filter((c) => c.item_id === item.id).map((c) => c.serial));
      document.getElementById('serial-opts').innerHTML = serials.filter((x) => !taken.has(x)).map((x) => `<option value="${esc(x)}">`).join('');
      serialSelect.value = wantedSerial ?? '';
      wantedSerial = null;
    }
  });

  // --- חיפוש פריט בהקלדה ---
  // חייל יכול לחתום על ציוד כללי ועל הציוד הייעודי של היחידה שלו
  const signable = items.filter((i) => !i.platoon_id || i.platoon_id === s.platoon_id);
  const serialCache = {};
  const serialsOf = (id) => (serialCache[id] ??= api(`/items/${id}/available-serials`));
  const search = document.getElementById('item-search');
  const list = document.getElementById('item-list');
  let options = [];
  let active = -1;
  let searchSeq = 0; // כל סגירה או חיפוש חדש מבטלים חיפוש קודם שעוד רץ

  async function suggest() {
    const seq = ++searchSeq;
    const q = normalize(search.value);
    const inCart = new Set(cart.filter((c) => c.serial).map((c) => c.serial));
    options = signable
      .filter((i) => !q || q.split(' ').every((w) => normalize(`${i.name} ${i.category} ${i.platoon_name ?? ''}`).includes(w)))
      .sort((a, b) => (b.available > 0) - (a.available > 0) || !!b.platoon_id - !!a.platoon_id
        || normalize(b.name).startsWith(q) - normalize(a.name).startsWith(q))
      .map((i) => ({ item: i }));
    // חיפוש לפי מספר סידורי (מ-2 תווים)
    if (q.length >= 2) {
      const serialized = signable.filter((i) => i.serialized && i.available > 0);
      const lists = await Promise.all(serialized.map((i) => serialsOf(i.id)));
      if (seq !== searchSeq || document.activeElement !== search) return; // בוטל בינתיים
      const words = q.split(' ');
      serialized.forEach((i, k) => lists[k]
        .filter((sn) => {
          if (inCart.has(sn)) return false;
          const n = normalize(sn);
          const text = normalize(`${i.name} ${i.category}`);
          // מספר צ' מלא או חלקי, ואפשר בצירוף שם הפריט (למשל "רובה 0951")
          return words.some((w) => w.length >= 2 && n.includes(w)) && words.every((w) => n.includes(w) || text.includes(w));
        })
        .slice(0, 8)
        .forEach((sn) => options.push({ item: i, serial: sn })));
    }
    // הקלדה של מספר (או צירוף שיש בו ספרה): התאמות מספר צ' קודמות לשמות הפריטים
    if (/\d/.test(q)) options.sort((a, b) => !!b.serial - !!a.serial);
    options = options.slice(0, 40);
    active = options.findIndex((o) => o.item.available > 0);
    drawList();
  }

  function drawList() {
    list.innerHTML = options.length ? options.map((o, k) => html`
      <li role="option" id="opt-${k}" data-k="${k}" aria-selected="${k === active}" aria-disabled="${o.item.available <= 0}">
        <span class="opt-name">${o.item.platoon_id ? html`<span class="badge dedicated">ייעודי</span> ` : ''}${o.item.name}${o.serial ? html` · צ' <bdi class="mono">${o.serial}</bdi>` : ''}</span>
        <span class="opt-meta ${stockLevelOf(o.item)}">${o.item.category} · ${o.item.available > 0 ? `זמין: ${o.item.available}${o.item.available <= LOW_STOCK ? ' (מלאי נמוך)' : ''}` : 'אזל מהמלאי'}</span>
      </li>`).join('') : '<li class="combo-empty">לא נמצא פריט מתאים</li>';
    list.hidden = false;
    search.setAttribute('aria-expanded', 'true');
    search.setAttribute('aria-activedescendant', active >= 0 ? `opt-${active}` : '');
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  function closeList() {
    searchSeq++;
    list.hidden = true;
    search.setAttribute('aria-expanded', 'false');
  }

  function choose(k) {
    const o = options[k];
    if (!o || o.item.available <= 0) return;
    wantedSerial = o.serial ?? null;
    itemSelect.value = o.item.id;
    search.value = o.item.name;
    closeList();
    itemSelect.dispatchEvent(new Event('change'));
    (o.item.serialized ? lineForm.querySelector('button[type=submit]') : lineForm.quantity).focus();
    if (!o.item.serialized) lineForm.quantity.select();
  }

  search.addEventListener('input', () => { itemSelect.value = ''; itemSelect.dispatchEvent(new Event('change')); suggest(); });
  search.addEventListener('click', () => { if (list.hidden) suggest(); });
  search.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== search) closeList(); }, 150));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (!list.hidden) { e.preventDefault(); closeList(); } return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.hidden) return suggest();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      for (let k = active + step; k >= 0 && k < options.length; k += step) {
        if (options[k].item.available > 0) { active = k; break; }
      }
      drawList();
    } else if (e.key === 'Enter' && !list.hidden) {
      e.preventDefault();
      choose(active);
    }
  });
  list.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li[data-k]');
    if (li) { e.preventDefault(); choose(Number(li.dataset.k)); }
  });

  function drawCart() {
    document.getElementById('cart').innerHTML = cart.map((c, i) => html`
      <tr><td>${c.name}${c.kit_name ? html` <span class="kit-tag">🧰 ${c.kit_name}</span>` : ''}${c.serial ? (serialLists[c.item_id] ? html` <label class="inline-serial">צ' <select data-serial-of="${i}">${raw(serialChoices(c, i))}</select></label>` : ` (צ' ${c.serial})`) : ''}</td><td class="num">${c.quantity}</td>
      <td class="num"><button type="button" class="secondary small" data-remove="${i}">הסר</button></td></tr>`).join('');
    document.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => {
      cart.splice(Number(b.dataset.remove), 1);
      drawCart();
      itemSelect.dispatchEvent(new Event('change'));
    }));
    document.querySelectorAll('[data-serial-of]').forEach((sel) => sel.addEventListener('change', () => {
      cart[Number(sel.dataset.serialOf)].serial = sel.value;
      drawCart();
      itemSelect.dispatchEvent(new Event('change'));
    }));
    document.getElementById('do-sign').disabled = cart.length === 0;
  }

  // מספרים סידוריים זמינים לשורה: כל הזמינים, חוץ מאלה שכבר נבחרו בשורות אחרות
  const serialLists = {};
  function serialChoices(c, i) {
    const taken = new Set(cart.filter((x, k) => k !== i && x.item_id === c.item_id).map((x) => x.serial));
    return serialLists[c.item_id].filter((sn) => !taken.has(sn))
      .map((sn) => `<option ${sn === c.serial ? 'selected' : ''}>${esc(sn)}</option>`).join('');
  }

  /**
   * מוסיף רשימת פריטים (ציוד לוחם מלא / ערכה מחלקתית) לרשימת ההחתמה. מה שכבר בחתימה לא נוסף שוב.
   * kitName: לערכה מחלקתית – השורות מסומנות בשמה, ו"כבר בחתימה" נספר רק מתוך אותה ערכה.
   */
  async function addListToCart(list, { kitName = null, label }) {
    const held = {};
    for (const eq of s.equipment) if (!kitName || eq.kit_name === kitName) held[eq.item_id] = (held[eq.item_id] ?? 0) + eq.quantity;
    let added = 0;
    const short = [];
    const already = [];
    for (const k of list) {
      const item = itemById[k.item_id];
      if (!item || (item.platoon_id && item.platoon_id !== s.platoon_id)) continue;
      const mine = (c) => c.item_id === item.id && (c.kit_name ?? null) === kitName;
      const inCart = cart.filter(mine).reduce((n, c) => n + c.quantity, 0);
      const inCartAll = cart.filter((c) => c.item_id === item.id).reduce((n, c) => n + c.quantity, 0);
      const need = k.quantity - (held[item.id] ?? 0) - inCart;
      if (need <= 0) { if (held[item.id]) already.push(item.name); continue; }
      if (item.serialized) {
        serialLists[item.id] = await serialsOf(item.id);
        const taken = new Set(cart.filter((c) => c.item_id === item.id).map((c) => c.serial));
        const free = serialLists[item.id].filter((sn) => !taken.has(sn)).slice(0, need);
        free.forEach((serial) => cart.push({ item_id: item.id, name: item.name, serial, quantity: 1, kit_name: kitName }));
        added += free.length;
        if (free.length < need) short.push(`${item.name} (חסרים ${need - free.length})`);
      } else {
        const qty = Math.min(need, item.available - inCartAll);
        if (qty > 0) {
          const existing = cart.find((c) => mine(c) && !c.serial);
          if (existing) existing.quantity += qty;
          else cart.push({ item_id: item.id, name: item.name, quantity: qty, kit_name: kitName });
          added += qty;
        }
        if (qty < need) short.push(`${item.name} (חסרים ${need - Math.max(qty, 0)})`);
      }
    }
    drawCart();
    itemSelect.dispatchEvent(new Event('change'));
    if (short.length) toast(`נוספו ${added} פריטים. אין מספיק במלאי: ${short.join(', ')}`, true);
    else if (added) toast(`${label} נוסף לרשימה (${added} פריטים)${already.length ? ' · מה שכבר בחתימה לא נוסף שוב' : ''}${cart.some((c) => c.serial) ? '. מספרים סידוריים נבחרו – אפשר להחליף ברשימה' : ''}`);
    else toast(`כל ${label} כבר בחתימת החייל או ברשימת ההחתמה`);
  }

  // --- ציוד לוחם מלא: כל הרשימה נכנסת לרשימת ההחתמה בלחיצה אחת ---
  document.getElementById('add-kit').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const kit = await api('/kit');
      if (!kit.items.length) return toast('רשימת "ציוד לוחם מלא" ריקה – לחצו "עריכת הרשימה"', true);
      await addListToCart(kit.items, { label: 'ציוד לוחם מלא' });
    } catch (err) { toast(err.message, true); } finally { e.target.disabled = false; }
  });

  // --- ערכות מחלקתיות: הערכה כולה נכנסת לרשימת ההחתמה כיחידה אחת; אפשר להוסיף עוד פריטים או להסיר ---
  const addPlatoonKit = async (kitId, btn) => {
    const kit = s.kits.find((k) => k.id === Number(kitId));
    if (!kit) return;
    if (btn) btn.disabled = true;
    try { await addListToCart(kit.items, { kitName: kit.name, label: kit.name }); } catch (err) { toast(err.message, true); } finally { if (btn) btn.disabled = false; }
  };
  view.querySelectorAll('[data-pkit]').forEach((b) => b.addEventListener('click', () => addPlatoonKit(b.dataset.pkit, b)));
  view.querySelector('[data-jump-kits]')?.addEventListener('click', () => sessionStorage.setItem('maflag-scroll', 'kits'));
  // הגיעו מכפתור "החתמה" של ערכה בעמוד המחלקה
  const pendingKit = sessionStorage.getItem('maflag-pending-kit');
  if (pendingKit) {
    sessionStorage.removeItem('maflag-pending-kit');
    const [sid, kid] = pendingKit.split(':');
    if (Number(sid) === s.id) addPlatoonKit(kid).then(() => document.getElementById('cart')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  }
  document.getElementById('edit-kit').addEventListener('click', () => kitDialog(items));

  lineForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const item = itemById[itemSelect.value];
    if (!item) return;
    if (item.serialized) {
      // מספר צ' מוקלד: התאמה מלאה, או חלק מהמספר שמתאים ליחידה זמינה אחת בלבד
      const typed = normalize(serialSelect.value);
      const taken = new Set(cart.filter((c) => c.item_id === item.id).map((c) => c.serial));
      const free = (serialLists[item.id] ?? []).filter((x) => !taken.has(x));
      if (!free.length) return toast('אין יחידות זמינות לפריט זה', true);
      if (!typed) { serialSelect.focus(); return toast(`הקלידו מספר צ' של ${item.name}, או בחרו מהרשימה`, true); }
      const exact = free.find((x) => normalize(x) === typed);
      const partial = free.filter((x) => normalize(x).includes(typed));
      const serial = exact ?? (partial.length === 1 ? partial[0] : null);
      if (!serial) {
        const unit = item.units?.find((u) => normalize(u.serial) === typed);
        serialSelect.focus();
        if (partial.length > 1) return toast(`יש ${partial.length} יחידות שמתאימות ל-${serialSelect.value}: ${partial.slice(0, 5).join(', ')}${partial.length > 5 ? '…' : ''}. הקלידו עוד ספרות`, true);
        if (taken.has(unit?.serial)) return toast(`צ' ${unit.serial} כבר ברשימת ההחתמה`, true);
        if (unit?.holder) return toast(`${item.name} צ' ${unit.serial} כבר חתום על ${unit.holder}`, true);
        if (unit?.worn) return toast(`${item.name} צ' ${unit.serial} בבלאי וממתין להחלפה`, true);
        return toast(`לא נמצא ${item.name} זמין עם מספר צ' ${serialSelect.value}`, true);
      }
      cart.push({ item_id: item.id, name: item.name, serial, quantity: 1 });
    } else {
      const qty = Number(lineForm.quantity.value);
      const inCart = cart.filter((c) => c.item_id === item.id).reduce((n, c) => n + c.quantity, 0);
      if (!Number.isInteger(qty) || qty < 1) return toast('כמות לא תקינה', true);
      if (qty + inCart > item.available) return toast(`במלאי זמינות רק ${item.available} יחידות של ${item.name}`, true);
      const existing = cart.find((c) => c.item_id === item.id);
      if (existing) existing.quantity += qty;
      else cart.push({ item_id: item.id, name: item.name, quantity: qty });
    }
    drawCart();
    itemSelect.value = '';
    search.value = '';
    lineForm.quantity.value = 1;
    itemSelect.dispatchEvent(new Event('change'));
    search.focus();
  });

  document.getElementById('do-sign').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const result = await api(`/soldiers/${soldierId}/sign`, {
        method: 'POST',
        body: { lines: cart.map((c) => ({ ...(c.serial ? { item_id: c.item_id, serial: c.serial } : { item_id: c.item_id, quantity: c.quantity }), kit_name: c.kit_name })) },
      });
      showMessageResult('החתימה בוצעה והמלאי עודכן', result.message);
      renderSoldier(soldierId);
    } catch (err) {
      toast(err.message, true);
      e.target.disabled = false;
    }
  });

  bindLossActions(() => renderSoldier(soldierId));
  bindPayments(s, () => renderSoldier(soldierId));
  view.querySelector('[data-jump-soldier-losses]')?.addEventListener('click', (e) => {
    e.preventDefault();
    document.getElementById('soldier-losses').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // --- זיכוי ---
  const returnForm = document.getElementById('return-form');
  if (returnForm) {
    document.getElementById('select-all').addEventListener('click', () => {
      const boxes = returnForm.querySelectorAll('input[name=ret]');
      const all = [...boxes].every((b) => b.checked);
      boxes.forEach((b) => (b.checked = !all));
    });
    // סימון כל הפריטים של ערכה מחלקתית – לזיכוי הערכה כולה (או לבטל סימון ולזכות אחד אחד)
    view.querySelectorAll('[data-select-kit]').forEach((btn) => btn.addEventListener('click', () => {
      const boxes = [...returnForm.querySelectorAll('input[name=ret]')]
        .filter((b) => s.equipment.find((e) => e.assignment_id === Number(b.value))?.kit_name === btn.dataset.selectKit && !b.disabled);
      const all = boxes.every((b) => b.checked);
      boxes.forEach((b) => (b.checked = !all));
    }));
    // מצב הפריט בזיכוי: תקין (ברירת מחדל) / בלאי. בחירת "בלאי" מסמנת גם את השורה לזיכוי
    const isWorn = (aid) => returnForm.querySelector(`input[name="cond-${aid}"]:checked`)?.value === 'wear';
    returnForm.querySelectorAll('.cond input').forEach((r) => r.addEventListener('change', () => {
      const aid = r.name.slice(5);
      if (r.value === 'wear') { const box = returnForm.querySelector(`input[name=ret][value="${aid}"]`); if (box) box.checked = true; }
      r.closest('tr').classList.toggle('worn-row', r.value === 'wear');
    }));
    const doReturn = async (lines, title) => {
      try {
        const result = await api(`/soldiers/${soldierId}/return`, { method: 'POST', body: { lines } });
        await renderSoldier(soldierId);
        showMessageResult(title, result.message);
      } catch (err) { toast(err.message, true); }
    };
    returnForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const lines = [...returnForm.querySelectorAll('input[name=ret]:checked')].map((b) => {
        const qInput = returnForm.querySelector(`[name="q-${b.value}"]`);
        return { assignment_id: Number(b.value), ...(qInput ? { quantity: Number(qInput.value) } : {}), ...(isWorn(b.value) ? { wear: true } : {}) };
      });
      if (!lines.length) return toast('לא סומנו פריטים לזיכוי', true);
      const lost = s.equipment.filter((x) => x.lost_at && lines.some((l) => l.assignment_id === x.assignment_id));
      if (lost.length && !(await askConfirm(`${lost.length === 1
        ? `פריט שסומן כאבד (${lost[0].item_name}) יזוכה אך לא יחזור למחסן – הוא ייגרע מהמלאי.`
        : `${lost.length} פריטים שסומנו כאבודים (${lost.map((x) => x.item_name).join(', ')}) יזוכו אך לא יחזרו למחסן – הם ייגרעו מהמלאי.`} היסטוריית האובדן והסימון האדום יישארו.`, 'זיכוי'))) return;
      doReturn(lines, lost.length ? 'הזיכוי בוצע (פריטים שאבדו נגרעו מהמלאי)'
        : lines.some((l) => l.wear) ? 'הזיכוי בוצע · פריטים בבלאי נכנסו לרשימת הבלאי' : 'הזיכוי בוצע והציוד הוחזר למלאי');
    });
    document.getElementById('return-all').addEventListener('click', async () => {
      const lostN = s.equipment.filter((e) => e.lost_at).length;
      const ok = await askConfirm(`לזכות את ${fullName(s)} על כל הציוד שבחתימתו (${s.equipment.length} שורות)?${lostN ? ` ${lostN === 1 ? 'פריט אחד שאבד' : `${lostN} פריטים שאבדו`} לא יחזרו למחסן אלא ייגרעו מהמלאי; היסטוריית האובדן תישמר.` : ''} תישלח אליו הודעה על הזיכוי.`, 'זיכוי כל הציוד');
      if (!ok) return;
      const all = s.equipment.map((e) => ({ assignment_id: e.assignment_id, quantity: e.quantity, ...(isWorn(e.assignment_id) ? { wear: true } : {}) }));
      doReturn(all, lostN ? 'כל הציוד זוכה (פריטים שאבדו נגרעו מהמלאי)'
        : all.some((l) => l.wear) ? 'כל הציוד זוכה · פריטים בבלאי נכנסו לרשימת הבלאי' : 'כל הציוד זוכה והוחזר למלאי');
    });
    document.getElementById('lost-btn').addEventListener('click', async () => {
      const lines = [...returnForm.querySelectorAll('input[name=ret]:checked')].map((b) => {
        const qInput = returnForm.querySelector(`[name="q-${b.value}"]`);
        const e = s.equipment.find((x) => x.assignment_id === Number(b.value));
        return { assignment_id: e.assignment_id, quantity: qInput ? Number(qInput.value) : e.quantity, e };
      }).filter((l) => !l.e.lost_at);
      if (!lines.length) return toast('סמנו בטבלה את הפריטים שהחייל איבד, ואז לחצו "אובדן ציוד"', true);
      let platoon;
      try { platoon = await api(`/platoons/${s.platoon_id}`); } catch (err) { return toast(err.message, true); }
      const c = platoon.commander;
      openModal(html`
        <h2 class="lost-title">🚫 אובדן ציוד</h2>
        <p>הפריטים יסומנו כאבודים: הם יישארו רשומים על <b>${fullName(s)}</b>, לא יהיה אפשר לזכות עליהם,
          והשורה שלו בעמוד ${platoon.name} תסומן באדום.</p>
        <ul class="lost-list">${lines.map((l) => html`<li>${l.e.item_name}${l.e.serial ? html` (צ' <span class="mono">${l.e.serial}</span>)` : ''}${l.quantity > 1 ? ` × ${l.quantity}` : ''}</li>`)}</ul>
        <form id="lost-form" class="stack">
          ${c ? html`<p class="sub" style="margin:0">ההודעה תישלח בוואטסאפ למפקד המחלקה: <b>${fullName(c)}</b>${c.phone ? html` · <span class="mono">${fmtPhone(c.phone)}</span>` : html` · <span class="warn-text">אין לו טלפון במערכת</span>`}</p>`
            : html`<label>מפקד ${platoon.name} (יקבל את ההודעה, ויישמר למחלקה)<select name="commander">
                <option value="">בחרו מפקד…</option>
                ${platoon.soldiers.filter((x) => !isGuardian(x) && x.id !== s.id).map((x) => html`<option value="${x.id}">${fullName(x)}${x.role ? ` · ${x.role}` : ''}${x.phone ? '' : ' (אין טלפון)'}</option>`)}
              </select></label>`}
          <label>מה קרה? (לא חובה)<textarea name="note" rows="2" maxlength="500" placeholder="למשל: אבד בתרגיל לילה"></textarea></label>
          <div class="actions"><button type="submit" class="lost-btn">🚫 דיווח אובדן ציוד</button><button type="button" class="secondary" data-close>ביטול</button></div>
        </form>`);
      document.getElementById('lost-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const btn = ev.target.querySelector('button[type=submit]');
        btn.disabled = true;
        try {
          if (!c && ev.target.commander?.value) {
            await api(`/platoons/${s.platoon_id}/commander`, { method: 'PUT', body: { soldier_id: Number(ev.target.commander.value) } });
          }
          const result = await api(`/soldiers/${soldierId}/lost`, { method: 'POST',
            body: { lines: lines.map(({ assignment_id, quantity }) => ({ assignment_id, quantity })), note: ev.target.note.value } });
          await renderSoldier(soldierId);
          showMessageResult('🚫 אובדן ציוד – הדיווח נשמר', result.message, { commander: result.commander });
        } catch (err) { toast(err.message, true); btn.disabled = false; }
      });
    });
    document.getElementById('transfer-btn').addEventListener('click', () => {
      const picked = new Set([...returnForm.querySelectorAll('input[name=ret]:checked')].map((b) => Number(b.value)));
      transferDialog(s, picked, () => renderSoldier(soldierId));
    });
    document.getElementById('resend').addEventListener('click', async () => {
      try {
        const { message } = await api(`/soldiers/${soldierId}/notify`, { method: 'POST' });
        showMessageResult('הודעה עם רשימת הציוד', message);
        renderSoldier(soldierId);
      } catch (err) { toast(err.message, true); }
    });
  }

  // --- זימון לחתימה ---
  // אחרי השליחה מרעננים את הדף (רשימת ההודעות), אלא אם יש פריטים ברשימת ההחתמה – כדי לא לאבד אותם
  document.getElementById('summon').addEventListener('click', () => summonSoldier(s, () => { if (!cart.length) renderSoldier(soldierId); }));

  // --- עריכה / מחיקה ---
  document.getElementById('edit-soldier').addEventListener('click', () => {
    openModal(html`
      <h2>עריכת פרטי חייל</h2>
      <form id="edit-form" class="stack">
        ${raw(soldierFields(s))}
        <label>מחלקה<select name="platoon_id">${platoons.map((p) => html`<option value="${p.id}" ${p.id === s.platoon_id ? 'selected' : ''}>${p.name}</option>`)}</select></label>
        <div class="actions"><button type="submit">שמירה</button><button type="button" class="secondary" data-close>ביטול</button></div>
      </form>`);
    document.getElementById('edit-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/soldiers/' + soldierId, { method: 'PUT', body: { ...formData(e.target), platoon_id: Number(e.target.platoon_id.value) } });
        modal.close();
        toast('הפרטים נשמרו');
        renderSoldier(soldierId);
      } catch (err) { toast(err.message, true); }
    });
  });

  document.getElementById('delete-soldier').addEventListener('click', async () => {
    if (!(await askConfirm(`למחוק את ${fullName(s)} מהמערכת?`, 'מחיקה'))) return;
    try {
      await api('/soldiers/' + soldierId, { method: 'DELETE' });
      toast('החייל נמחק');
      location.hash = '#/platoon/' + s.platoon_id;
    } catch (err) { toast(err.message, true); }
  });
}

/** זימון החייל להגיע למפל"ג מסייעת לחתום על ציוד – הודעה קצרה בוואטסאפ. */
async function summonSoldier(s, after) {
  if (!await askConfirm(`לשלוח ל${fullName(s)} הודעה להגיע למפל"ג מסייעת לחתום על ציוד?${s.phone ? '' : ' (לחייל אין טלפון במערכת – ההודעה תוצג להעתקה)'}`, '📣 שליחת הזימון')) return;
  try {
    const { message } = await api(`/soldiers/${s.id}/summon`, { method: 'POST' });
    showMessageResult('📣 זימון לחתימה', message);
    after?.();
  } catch (err) { toast(err.message, true); }
}

/**
 * החלפת חתימות: בוחרים פריטים מחתימת החייל ואת החייל המקבל.
 * החייל המוסר מקבל הודעת זיכוי, והמקבל – הודעת חתימה רגילה עם קישור אישור.
 */
async function transferDialog(s, picked, done) {
  const items = s.equipment.filter((e) => !e.lost_at);
  if (!items.length) return toast('אין פריטים שאפשר להעביר (פריטים שאבדו לא מועברים)', true);
  let all;
  try { all = (await api('/soldiers?q=')).filter((x) => x.id !== s.id && !isGuardian(x)); } catch (err) { return toast(err.message, true); }
  // החיפוש מחזיר עד 30 – לכן מחפשים מחדש בשרת לפי מה שמקלידים
  openModal(html`
    <h2>🔄 החלפת חתימות</h2>
    <p class="sub" style="margin-top:0">מעבירים פריטים מחתימת <b>${fullName(s)}</b> לחייל אחר.
      ${fullName(s)} יקבל הודעת זיכוי, והחייל המקבל יקבל הודעת חתימה רגילה עם קישור לאישור.</p>
    <form id="transfer-form" class="stack">
      <div class="tr-items">
        <table><thead><tr><th style="width:36px"></th><th>פריט</th><th>מספר סידורי</th><th class="num">להעברה</th></tr></thead><tbody>
        ${items.map((e) => html`<tr>
          <td><input type="checkbox" name="tr" value="${e.assignment_id}" ${picked.has(e.assignment_id) ? 'checked' : ''}></td>
          <td>${e.item_name}${e.kit_name ? html` <span class="kit-tag">🧰 ${e.kit_name}</span>` : ''}${e.item_platoon_id ? html` <span class="badge dedicated">ייעודי</span>` : ''}</td>
          <td class="mono">${e.serial ?? '—'}</td>
          <td class="num">${e.serialized || e.quantity === 1 ? '1' : raw(`<input type="number" name="tq-${e.assignment_id}" min="1" max="${e.quantity}" value="${e.quantity}" style="width:70px"> <span class="sub">מתוך ${e.quantity}</span>`)}</td>
        </tr>`)}
        </tbody></table>
        <button type="button" class="secondary small" id="tr-all">סמן הכל</button>
      </div>
      <label>החייל המקבל<input type="search" id="tr-search" placeholder="חיפוש לפי שם, מ.א. או טלפון" autocomplete="off"></label>
      <div class="tr-picked" id="tr-picked" hidden></div>
      <div class="tr-results" id="tr-results"></div>
      <label>הערה (לא חובה)<input name="note" maxlength="300" placeholder="למשל: החלפת עמדה"></label>
      <div class="actions"><button type="submit">🔄 העברת החתימה</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('transfer-form');
  const results = document.getElementById('tr-results');
  const pickedBox = document.getElementById('tr-picked');
  const search = document.getElementById('tr-search');
  let target = null;
  const showList = (list) => {
    results.innerHTML = list.length ? String(html`${list.slice(0, 30).map((x) => html`<button type="button" class="tr-option" data-to="${x.id}">
      <b>${fullName(x)}</b> <span class="sub">${x.platoon_name}${x.personal_number ? ` · מ.א. ${x.personal_number}` : ''}${x.role ? ` · ${x.role}` : ''}</span></button>`)}`)
      : '<div class="empty">לא נמצאו חיילים</div>';
    results.querySelectorAll('[data-to]').forEach((b) => b.addEventListener('click', () => {
      target = list.find((x) => x.id === Number(b.dataset.to));
      pickedBox.hidden = false;
      pickedBox.innerHTML = String(html`החייל המקבל: <b>${fullName(target)}</b> · ${target.platoon_name}
        <button type="button" class="secondary small" id="tr-change">החלפה</button>`);
      results.hidden = true; search.closest('label').hidden = true;
      document.getElementById('tr-change').addEventListener('click', () => {
        target = null; pickedBox.hidden = true; results.hidden = false; search.closest('label').hidden = false; search.focus();
      });
    }));
  };
  const samePlatoonFirst = (list) => [...list].sort((a, b) => (b.platoon_id === s.platoon_id) - (a.platoon_id === s.platoon_id));
  showList(samePlatoonFirst(all));
  let timer;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try { showList(samePlatoonFirst((await api(`/soldiers?q=${encodeURIComponent(search.value)}`)).filter((x) => x.id !== s.id && !isGuardian(x)))); }
      catch (err) { toast(err.message, true); }
    }, 200);
  });
  document.getElementById('tr-all').addEventListener('click', () => {
    const boxes = form.querySelectorAll('input[name=tr]');
    const every = [...boxes].every((b) => b.checked);
    boxes.forEach((b) => (b.checked = !every));
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const lines = [...form.querySelectorAll('input[name=tr]:checked')].map((b) => {
      const qInput = form.querySelector(`[name="tq-${b.value}"]`);
      return { assignment_id: Number(b.value), ...(qInput ? { quantity: Number(qInput.value) } : {}) };
    });
    if (!lines.length) return toast('סמנו את הפריטים להעברה', true);
    if (!target) return toast('בחרו את החייל המקבל', true);
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const r = await api(`/soldiers/${s.id}/transfer`, { method: 'POST', body: { to_soldier_id: target.id, lines, note: form.note.value } });
      await done();
      showMessageResult(`🔄 החתימה הועברה · הודעת זיכוי ל${fullName(s)}`, r.from_message, {
        next: { label: `המשך – הודעת חתימה ל${fullName(target)} ←`,
          run: () => showMessageResult(`🔄 החתימה הועברה · הודעת חתימה ל${fullName(target)}`, r.to_message) },
      });
    } catch (err) { toast(err.message, true); btn.disabled = false; }
  });
}

function showMessageResult(title, message, { commander, next } = {}) {
  if (!message) { toast(title); return next?.run(); }
  const forCommander = commander !== undefined;
  const statusText = forCommander ? {
    sent: 'ההודעה נשלחה למפקד המחלקה.',
    simulated: window.MAFLAG_DEMO ? 'בגרסת ההדגמה לא נשלחות הודעות אמיתיות. זו ההודעה שמפקד המחלקה יקבל.'
      : isPhone() && window.parent === window ? 'וואטסאפ נפתח עם ההודעה למפקד המחלקה – לחצו "שלח". אם לא נפתח, לחצו על "שליחה בוואטסאפ".'
        : 'לחצו על "שליחה בוואטסאפ" כדי לשלוח את ההודעה למפקד המחלקה.',
    no_phone: 'למפקד המחלקה אין מספר טלפון במערכת, ולכן ההודעה לא נשלחה. הוסיפו לו טלפון, או העתיקו את ההודעה ושלחו ידנית.',
    no_commander: 'לא הוגדר מפקד למחלקה, ולכן ההודעה לא נשלחה. הגדירו מפקד בעמוד המחלקה, או העתיקו את ההודעה ושלחו ידנית.',
    failed: `השליחה האוטומטית נכשלה (${message.error ?? ''}). אפשר לשלוח בוואטסאפ.`,
  }[message.status] : {
    sent: message.channel === 'whatsapp' ? 'ההודעה נשלחה לחייל בוואטסאפ.' : 'ההודעה נשלחה לחייל ב-SMS.',
    simulated: window.MAFLAG_DEMO
      ? (message.refill_url ? 'בגרסת ההדגמה לא נשלחות הודעות אמיתיות. אפשר לפתוח את ההודעה כאילו הייתם סמל המחלקה ולמלא את הדרישות.'
        : message.confirm_url ? 'בגרסת ההדגמה לא נשלחות הודעות אמיתיות. אפשר לפתוח את ההודעה כאילו הייתם החייל ולאשר.'
        : 'בגרסת ההדגמה לא נשלחות הודעות אמיתיות. זו ההודעה שהחייל יקבל.')
      : window.MAFLAG_SHARED ? `${isIos() && window.parent === window
        ? `לחצו "שליחה בוואטסאפ למספר החייל" – הצ׳אט נפתח לפי המספר שבמערכת, גם אם החייל לא שמור באנשי הקשר. אם נפתח וואטסאפ עסקי, אפשר "שיתוף" ולבחור בסמל הירוק (שם צריך לבחור את החייל מאנשי הקשר).`
        : isPhone() && window.parent === window
        ? 'וואטסאפ נפתח עם ההודעה לחייל – לחצו "שלח". אם לא נפתח, לחצו על "שליחה בוואטסאפ".'
        : 'לחצו על "שליחה בוואטסאפ" כדי לשלוח לחייל את ההודעה.'}${/מאשר$/m.test(message.body)
        ? ' כשהחייל ישיב "מאשר", סמנו זאת בעמוד החייל (כפתור ליד "אישור החייל").' : ''}`
      : message.confirm_url ? 'לחצו על "שליחה בוואטסאפ" כדי לשלוח לחייל את ההודעה עם קישור האישור.'
        : 'לחצו על "שליחה בוואטסאפ" כדי לשלוח לחייל את ההודעה.',
    no_phone: `לחייל אין מספר טלפון במערכת, ולכן ההודעה לא נשלחה. הוסיפו טלפון ב"עריכת פרטים" בעמוד החייל, או העתיקו את ההודעה ושלחו ידנית.`,
    failed: `השליחה האוטומטית נכשלה (${message.error ?? ''}). אפשר לשלוח בוואטסאפ.`,
  }[message.status];
  const localLink = !window.MAFLAG_DEMO && message.confirm_url && /\/\/(localhost|127\.|\[::1\])/.test(message.confirm_url);
  openModal(html`
    <h2>${title}</h2>
    <p>${statusText} ${message.phone ? html`<span class="mono">${fmtPhone(message.phone)}</span>` : ''}</p>
    <div class="msg-preview">${message.body}</div>
    ${localLink ? html`<p class="warn-box">שימו לב: קישור האישור מפנה לכתובת מקומית (${new URL(message.confirm_url).host}) ולא ייפתח בטלפון של החייל.
      יש להגדיר PUBLIC_URL לכתובת שנגישה מהטלפון (ראו README).</p>` : ''}
    <div class="actions" style="margin-top:14px">
      ${window.MAFLAG_DEMO && message.refill_url
        ? html`<a class="btn" href="#/r/${message.refill_url.split('/r/')[1]}" data-close>פתיחת ההודעה בטלפון של הסמל (הדגמה)</a>`
        : window.MAFLAG_DEMO && message.confirm_url
        ? html`<a class="btn" href="#/c/${message.confirm_url.split('/c/')[1]}" data-close>פתיחת ההודעה בטלפון של החייל (הדגמה)</a>`
        : message.status === 'no_phone' || message.status === 'no_commander' ? html`<button type="button" class="btn secondary" data-copy="${message.body}">העתקת ההודעה</button>`
        : message.status !== 'sent' && !window.MAFLAG_DEMO ? waButtons(message.whatsapp_url, message.body, false, forCommander ? 'שליחה בוואטסאפ למספר המפקד' : undefined) : ''}
      ${next ? html`<button type="button" data-msg-next>${next.label}</button>` : html`<button class="secondary" data-close>סגירה</button>`}
    </div>`);
  document.querySelector('[data-msg-next]')?.addEventListener('click', () => next.run());
  // בטלפון: וואטסאפ של המנהל נפתח מיד, עם החייל וההודעה מוכנים – נשאר רק ללחוץ "שלח"
  if (!['sent', 'no_phone', 'no_commander'].includes(message.status) && !window.MAFLAG_DEMO) openWhatsAppApp(message.whatsapp_url);
}

const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const isAndroid = () => /Android/i.test(navigator.userAgent);
/**
 * כתובת שפותחת את וואטסאפ הפרטי (לא העסקי) עם החייל וההודעה.
 * אנדרואיד: intent לאפליקציה com.whatsapp בלבד (וואטסאפ עסקי הוא com.whatsapp.w4b), ואם אינה מותקנת – wa.me.
 * אייפון: whatsapp:// . במחשב: wa.me (וואטסאפ ווב / דסקטופ).
 */
function personalWhatsAppUrl(url) {
  const m = /^https:\/\/wa\.me\/(\d+)\?text=(.*)$/.exec(url ?? '');
  if (!m || window.parent !== window) return url;
  if (isAndroid()) {
    return `intent://send?phone=${m[1]}&text=${m[2]}#Intent;scheme=whatsapp;package=com.whatsapp;`
      + `S.browser_fallback_url=${encodeURIComponent(url)};end`;
  }
  if (isPhone()) return `whatsapp://send?phone=${m[1]}&text=${m[2]}`;
  return url;
}
/** קישור "שליחה בוואטסאפ": בטלפון – לוואטסאפ הפרטי, בלי לשונית חדשה. */
const waLink = (url, label, cls = 'btn') => {
  const href = personalWhatsAppUrl(url);
  return href === url
    ? html`<a class="${cls}" target="_blank" rel="noopener" href="${url}" data-wa>${label}</a>`
    : html`<a class="${cls}" href="${href}" data-wa>${label}</a>`;
};
/**
 * כפתורי השליחה. באייפון: "שיתוף" (תפריט השיתוף של האייפון, שבו וואטסאפ הרגיל והעסקי הם שני סמלים נפרדים),
 * פתיחה ישירה של הצ'אט (האייפון בוחר את האפליקציה) והעתקת ההודעה.
 */
function waButtons(url, body, small = false, mainLabel = 'שליחה בוואטסאפ למספר החייל') {
  const cls = small ? 'btn small' : 'btn';
  if (!isIos() || window.parent !== window) return waLink(url, 'שליחה בוואטסאפ', cls);
  // ראשי: פתיחה לפי מספר הטלפון שבמערכת – עובד גם כשהחייל לא שמור באנשי הקשר
  return html`${waLink(url, mainLabel, cls)}
    <button type="button" class="${cls} secondary" data-wa data-share="${body}">שיתוף (בחירת אפליקציה)</button>
    ${small ? '' : html`<button type="button" class="btn secondary" data-copy="${body}">העתקת ההודעה</button>`}`;
}
// לחיצות על "שיתוף" ו"העתקה" בכל מקום במערכת
document.addEventListener('click', async (e) => {
  const share = e.target.closest('[data-share]');
  if (share) {
    try { await navigator.share({ text: share.dataset.share }); } catch (err) {
      if (err?.name !== 'AbortError') toast('השיתוף לא זמין במכשיר הזה. השתמשו ב"העתקת ההודעה".', true);
    }
    return;
  }
  const copy = e.target.closest('[data-copy]');
  if (copy) {
    try { await navigator.clipboard.writeText(copy.dataset.copy); toast('ההודעה הועתקה – הדביקו אותה בצ׳אט עם החייל'); }
    catch { toast('לא הצלחנו להעתיק', true); }
  }
});

/** פותח את וואטסאפ הפרטי בטלפון מיד אחרי הפעולה. במחשב או בתוך מסגרת – לא נפתח לבד. */
function openWhatsAppApp(url) {
  const href = personalWhatsAppUrl(url);
  // באייפון אי אפשר לבחור בין וואטסאפ לוואטסאפ עסקי – לא פותחים לבד, המשתמש בוחר בכפתורים
  if (!isPhone() || isIos() || href === url) return;
  setTimeout(() => { location.href = href; }, 400);
}

// ---------- הוספה למסך הבית (כמו אפליקציה) ----------
let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; updateInstallUi(); });
window.addEventListener('appinstalled', () => { installEvent = null; updateInstallUi(); toast('המערכת נוספה למסך הבית 📱'); });
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = () => /iPhone|iPad|iPod/i.test(navigator.userAgent);
const canOfferInstall = () => !window.MAFLAG_DEMO && window.parent === window && !isStandalone();
const INSTALL_DISMISSED = 'maflag-install-dismissed';

function updateInstallUi() {
  document.querySelectorAll('[data-install]').forEach((el) => { el.hidden = !canOfferInstall(); });
}

async function installApp() {
  if (installEvent) { // אנדרואיד/Chrome: חלון ההתקנה של הדפדפן
    installEvent.prompt();
    await installEvent.userChoice.catch(() => {});
    installEvent = null;
    updateInstallUi();
    return;
  }
  openModal(html`
    <h2>📱 הוספה למסך הבית</h2>
    ${!isPhone() && !installEvent ? html`
      <p>במחשב (Chrome / Edge): לוחצים על סמל ההתקנה בצד שורת הכתובת, או בתפריט ⋮ ← "הוספה למסך / התקנה".</p>
      <p>בטלפון: פותחים את אותה כתובת בטלפון, ובעמוד הראשי מופיע הכפתור "הוספה למסך הבית".</p>` : isIos() ? html`
      <ol class="install-steps">
        <li>פותחים את האתר ב-<b>Safari</b> (לא בתוך וואטסאפ או אפליקציה אחרת).</li>
        <li>לוחצים על כפתור <b>השיתוף</b> (ריבוע עם חץ למעלה) בתחתית המסך.</li>
        <li>גוללים ובוחרים <b>"הוספה למסך הבית"</b> ← <b>"הוסף"</b>.</li>
      </ol>` : html`
      <ol class="install-steps">
        <li>פותחים את האתר ב-<b>Chrome</b>.</li>
        <li>לוחצים על התפריט <b>⋮</b> בפינה העליונה.</li>
        <li>בוחרים <b>"הוספה למסך הבית"</b> או <b>"התקנת אפליקציה"</b> ← <b>"הוסף"</b>.</li>
      </ol>`}
    <p class="sub">אחרי זה המערכת תיפתח מהאייקון במסך הבית, במסך מלא, כמו אפליקציה.</p>
    <div class="actions"><button class="secondary" data-close>סגירה</button></div>`);
}

function showInstallBanner() {
  let dismissed = false;
  try { dismissed = localStorage.getItem(INSTALL_DISMISSED) === '1'; } catch { /* ignore */ }
  if (READ_ONLY || dismissed || !canOfferInstall()) return;
  const bar = document.createElement('div');
  bar.className = 'install-banner';
  bar.dataset.install = '';
  bar.innerHTML = html`<span>📱 אפשר להוסיף את המערכת למסך הבית ולפתוח אותה כמו אפליקציה.</span>
    <span class="install-actions"><button type="button" class="small" id="install-now">הוספה למסך הבית</button>
    <button type="button" class="small secondary" id="install-later">לא עכשיו</button></span>`;
  view.prepend(bar);
  bar.querySelector('#install-now').addEventListener('click', installApp);
  bar.querySelector('#install-later').addEventListener('click', () => {
    try { localStorage.setItem(INSTALL_DISMISSED, '1'); } catch { /* ignore */ }
    bar.remove();
  });
}

// ---------- טופס פריט חדש (משותף לעמוד המלאי ולעמוד היחידה) ----------
/**
 * בחירת קטגוריה מתוך הקטגוריות הקיימות (וציוד לוחם / ציוד לוגיסטי), או "קטגוריה חדשה" בהקלדה.
 * הערך הנבחר נשמר בשדה מוסתר בשם category – מחברים עם bindCategoryPicker(form).
 */
function categoryPicker(categories, current, label = 'קטגוריה') {
  const cats = withMainCategories([...categories, current]);
  return html`
    <label>${label}<select name="category_pick" data-cat-pick>
      ${cats.map((c) => html`<option value="${c}" ${c === current ? 'selected' : ''}>${c === 'כללי' ? 'כללי (תפזורת)' : c}</option>`)}
      <option value="__new">➕ קטגוריה חדשה…</option>
    </select></label>
    <label data-cat-new hidden>שם הקטגוריה החדשה<input name="category_new" maxlength="40" autocomplete="off"></label>
    <input type="hidden" name="category" value="${current}">`;
}
function bindCategoryPicker(form) {
  const pick = form.category_pick;
  const sync = () => {
    const isNew = pick.value === '__new';
    form.querySelector('[data-cat-new]').hidden = !isNew;
    form.category_new.required = isNew;
    form.category.value = isNew ? form.category_new.value.trim() : pick.value;
  };
  pick.addEventListener('change', () => { sync(); if (pick.value === '__new') form.category_new.focus(); });
  form.category_new.addEventListener('input', sync);
  sync();
}

function newItemFields(categories, platoonSelect = '', defaultCategory = 'כללי') {
  return html`
    <div class="row">
      <label style="flex:2">שם הפריט<input name="name" required></label>
      ${categoryPicker(categories, defaultCategory)}
      <label>אופן ניהול<select name="serialized"><option value="">כמותי</option><option value="1">לפי מספר סידורי</option></select></label>
      ${raw(platoonSelect)}
    </div>
    <label data-new="qty">כמות התחלתית<input name="quantity" type="number" min="0" value="0"></label>
    <label data-new="serials" hidden>מספרים סידוריים (מופרדים בפסיק, רווח או שורה חדשה)<textarea name="serials" rows="3"></textarea></label>`;
}

function bindNewItemForm(form, fixed, done) {
  bindCategoryPicker(form);
  form.serialized.addEventListener('change', () => {
    form.querySelector('[data-new=qty]').hidden = !!form.serialized.value;
    form.querySelector('[data-new=serials]').hidden = !form.serialized.value;
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(form);
    try {
      await api('/items', { method: 'POST', body: {
        name: d.name, category: form.category.value || 'כללי', serialized: !!d.serialized, quantity: Number(d.quantity) || 0, serials: d.serials,
        platoon_id: Number(d.platoon_id) || null, ...fixed,
      } });
      toast(`הפריט ${d.name} נוסף`);
      done();
    } catch (err) { toast(err.message, true); }
  });
}

const assignLabel = (i) => (i.platoon_name ? html`<span class="badge dedicated">ציוד מחלקתי · ${i.platoon_name}</span>` : html`<span class="badge">מלאי כללי</span>`);

/** עריכת פריט (מנהל בלבד): שם, קטגוריה ושיוך – מלאי כללי או ציוד מחלקתי של כל מחלקה. */
async function editItemDialog(item, after) {
  const [platoons, items] = await Promise.all([api('/platoons'), api('/items')]);
  const holders = item.holders ?? (await api('/items/' + item.id)).holders;
  const holderUnits = [...new Set(holders.map((h) => h.platoon_name))];
  openModal(html`
    <h2>עריכת פריט</h2>
    <form id="edit-item" class="stack">
      <label>שם הפריט<input name="name" required maxlength="80" value="${item.name}"></label>
      ${categoryPicker(items.map((i) => i.category), item.category, 'קטגוריה (העברה לקטגוריה אחרת)')}
      <label>שיוך
        <select name="platoon_id">
          <option value="">מלאי כללי – כל המחלקות יכולות לחתום</option>
          ${platoons.map((p) => html`<option value="${p.id}" ${p.id === item.platoon_id ? 'selected' : ''}>ציוד מחלקתי – ${p.name}</option>`)}
        </select></label>
      <p class="sub" style="margin:0">אופן ניהול: ${item.serialized ? 'לפי מספר סידורי' : 'כמותי'} (לא ניתן לשינוי). כמויות מעדכנים ב"עדכון מלאי" בעמוד הפריט.</p>
      ${holderUnits.length ? html`<p class="sub" style="margin:0">כרגע חתום אצל חיילים מ: ${holderUnits.join(', ')}.
        שיוך לציוד מחלקתי של מחלקה אחרת יתאפשר רק אחרי זיכוי.</p>` : ''}
      <p class="sub" style="margin:0">כל שינוי נרשם ביומן הפעולות ובהיסטוריית הפריט, עם הערך הקודם והחדש.</p>
      <div class="actions"><button type="submit">שמירת שינויים</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('edit-item');
  bindCategoryPicker(form);
  form.name.select();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(form);
    try {
      const updated = await api('/items/' + item.id, { method: 'PUT', body: { name: d.name, category: form.category.value, platoon_id: Number(d.platoon_id) || null } });
      modal.close();
      toast(`${updated.name} עודכן`);
      after(updated);
    } catch (err) { toast(err.message, true); }
  });
}

/** מחיקת פריט מהמלאי (מנהל בלבד). פריט שנמצא בחתימת חייל לא ניתן למחוק. */
function deleteItemFlow(item, after) {
  if (item.assigned > 0) {
    openModal(html`<h2>לא ניתן למחוק את ${item.name}</h2>
      <p>${item.assigned} יחידות של הפריט עדיין בחתימת חיילים. יש לזכות אותן קודם, ואז אפשר יהיה למחוק.</p>
      <div class="actions"><a class="btn" href="#/item/${item.id}" data-close>לרשימת החותמים</a><button class="secondary" data-close>סגירה</button></div>`);
    return;
  }
  openModal(html`<h2>מחיקת ${item.name}</h2>
    <p>הפריט יוסר מהמלאי (${item.serialized ? `${item.total} יחידות לפי מספר סידורי` : `כמות ${item.total}`}) ולא ניתן יהיה להחתים עליו.
       ההיסטוריה שלו (חתימות וזיכויים קודמים) נשמרת ביומן. המחיקה תירשם ביומן הפעולות בשמך.</p>
    <form id="del-item" class="stack">
      <label>סיבת המחיקה (לא חובה)<input name="reason" maxlength="200" placeholder="לדוגמה: הוצא משימוש, הועבר לגדוד"></label>
      <div class="actions"><button type="submit" class="danger">מחיקת הפריט</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  document.getElementById('del-item').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/items/' + item.id, { method: 'DELETE', body: { reason: e.target.reason.value } });
      modal.close();
      toast(`${item.name} נמחק מהמלאי`);
      after();
    } catch (err) { toast(err.message, true); }
  });
}

// ---------- מלאי ----------
/** קטגוריות קבועות במלאי – מוצעות תמיד, ולכל אחת לשונית משלה. */
const MAIN_CATEGORIES = [
  { name: 'ציוד לוחם', tab: 'inv-fighter', icon: '🪖', text: 'ציוד אישי של הלוחם.' },
  { name: 'ציוד לוגיסטי', tab: 'inv-logistic', icon: '🚛', text: 'ציוד לוגיסטי של הפלוגה.' },
];
const withMainCategories = (cats) => [...new Set([...MAIN_CATEGORIES.map((c) => c.name), ...cats.filter(Boolean)])];
/** תפזורת: ציוד כללי בלי קטגוריה (ריק או ברירת המחדל "כללי") ובלי שיוך למחלקה. */
const isLoose = (i) => !i.platoon_id && (!i.category || i.category.trim() === 'כללי');
async function renderInventory() {
  const [items, platoons, wear] = await Promise.all([api('/items'), api('/platoons'), api('/wear')]);
  // תפזורת: ציוד כללי בלי קטגוריה (ברירת המחדל "כללי") ובלי שיוך למחלקה
  const spread = items.filter(isLoose);
  const isAdmin = !READ_ONLY;
  const wearQty = wear.items.reduce((n, w) => n + w.quantity, 0); // מלאי: לכל המשתמשים אותן הרשאות כמו למנהל (חוץ מתצוגה בלבד)
  // המלאי הכללי כולל גם את הציוד הייעודי של המחלקות (מסומן "ייעודי"), ובנוסף יש פירוט לפי מחלקה
  const general = items;
  const allCats = withMainCategories(items.map((i) => i.category));
  const mainCats = MAIN_CATEGORIES.map((c) => ({ ...c, items: items.filter((i) => i.category === c.name) }));
  const dedicatedCount = items.filter((i) => i.platoon_id).length;
  const units = platoons.map((p) => ({ ...p, items: items.filter((i) => i.platoon_id === p.id) }));
  const unitTotal = units.reduce((n, u) => n + u.items.length, 0);

  const itemTable = (list, id = '', withOwner = false) => html`
    <table class="inv-table" ${raw(id ? `id="${id}"` : '')}>
      <thead><tr><th>פריט</th><th>קטגוריה</th>${withOwner ? html`<th>שיוך</th>` : ''}<th>ניהול</th><th class="num">סה"כ</th><th class="num">בחתימה</th><th class="num">בבלאי</th><th class="num">זמין</th>${isAdmin ? html`<th></th>` : ''}</tr></thead>
      <tbody>
      ${list.map((i) => html`
        <tr class="clickable ${stockRowClass(i)}" data-href="#/item/${i.id}" data-item="${i.id}" data-text="${normalize(`${i.name} ${i.category} ${isLoose(i) ? 'תפזורת' : ''} ${i.platoon_name ?? 'כללי'} ${{ out: 'אזל', low: 'נמוך' }[stockLevelOf(i)] ?? ''}`)}">
          <td>${i.platoon_id && withOwner ? html`<span class="badge dedicated">ייעודי</span> ` : ''}${i.name}${i.serialized ? html`<div class="serial-hits" hidden></div>` : ''}</td><td>${isAdmin ? html`<select class="cat-inline" data-cat-item="${i.id}" title="העברה לקטגוריה אחרת" aria-label="קטגוריה של ${i.name}">
            ${allCats.map((c) => html`<option value="${c}" ${c === i.category ? 'selected' : ''}>${c === 'כללי' ? 'כללי (תפזורת)' : c}</option>`)}
            <option value="__new">➕ קטגוריה חדשה…</option></select>`
            : isLoose(i) ? html`<span class="sub" style="margin:0">🧺 תפזורת</span>` : i.category}</td>
          ${withOwner ? html`<td>${i.platoon_id ? html`<a href="#/platoon/${i.platoon_id}">${i.platoon_name}</a>` : html`<span class="sub" style="margin:0">כללי</span>`}</td>` : ''}
          <td>${i.serialized ? 'לפי מספר סידורי' : 'כמותי'}</td>
          <td class="num">${i.total}</td><td class="num">${i.assigned}</td>
          <td class="num">${i.worn ? html`<span class="wear-chip" title="ממתין להחלפה">🔧 ${i.worn}</span>` : '—'}</td>
          <td class="num">${stockCell(i)}</td>
          ${isAdmin ? html`<td class="num row-actions"><button class="small secondary" data-edit-item="${i.id}" title="עריכת שם, קטגוריה ושיוך">עריכה</button>
            <button class="small secondary danger-outline" data-del-item="${i.id}"
            title="${i.assigned ? 'יש לזכות את כל היחידות לפני מחיקה' : 'מחיקת הפריט מהמלאי'}">מחיקה</button></td>` : ''}
        </tr>`)}
      </tbody>
    </table>`;

  view.innerHTML = html`
    <h1>מלאי המחסן</h1>
    <p class="sub">המלאי הזמין מתעדכן אוטומטית בכל חתימה וזיכוי. המלאי הכללי כולל את כל הציוד, וממנו נגזרות שאר הלשוניות: ציוד לוחם, ציוד לוגיסטי, תפזורת (ציוד כללי בלי קטגוריה ובלי שיוך), בלאי וציוד מחלקתי.</p>
    <div class="panel inv-toolbar">
      <label style="flex:1 1 320px">חיפוש פריט
        <input id="inv-search" type="search" placeholder="הקלידו שם פריט, קטגוריה, מחלקה או מספר צ'" autocomplete="off">
      </label>
      <span class="sub" id="inv-count" style="margin:0;align-self:end"></span>
      <button type="button" class="secondary small edit-only" id="cat-rename" style="align-self:end">✏️ שינוי שם קטגוריה</button>
    </div>
    <nav class="inv-tabs" role="tablist">
      <button type="button" role="tab" data-tab="inv-general">📦 מלאי כללי <span>${general.length}</span></button>
      ${mainCats.map((c) => html`<button type="button" role="tab" data-tab="${c.tab}">${c.icon} ${c.name} <span>${c.items.length}</span></button>`)}
      <button type="button" role="tab" data-tab="inv-spread">🧺 תפזורת <span>${spread.length}</span></button>
      <button type="button" role="tab" data-tab="inv-wear">🔧 בלאי <span>${wearQty}</span></button>
      <button type="button" role="tab" data-tab="inv-units">🏷️ ציוד מחלקתי <span>${unitTotal}</span></button>
    </nav>

    <section class="panel inv-section" id="inv-general" style="margin-top:16px">
      <h2>מלאי כללי <span class="sub inv-section-count" data-count-for="inv-general"></span></h2>
      <p class="sub" style="margin-top:0">כל הציוד של הפלוגה. ${dedicatedCount ? `${dedicatedCount} פריטים מסומנים "ייעודי": הם שייכים למחלקה, ורק חיילי המחלקה יכולים לחתום עליהם.` : 'על ציוד כללי כל חייל, מכל מחלקה, יכול לחתום.'}</p>
      ${general.length ? itemTable(general, 'inv-table', true) : raw('<div class="empty">אין פריטים במלאי</div>')}
      <div class="empty" data-none hidden>אין פריטים מתאימים במלאי הכללי</div>
    </section>

    ${mainCats.map((c) => html`<section class="panel inv-section" id="${c.tab}" style="margin-top:16px">
      <div class="actions" style="justify-content:space-between;align-items:center">
        <h2 style="margin:0">${c.icon} ${c.name} <span class="sub inv-section-count" data-count-for="${c.tab}"></span></h2>
        <button type="button" class="secondary small edit-only" data-add-to-cat="${c.name}">+ הוספת פריטים ל${c.name}</button>
      </div>
      <p class="sub">${c.text} כל פריט שהקטגוריה שלו "${c.name}". מוסיפים פריטים בכפתור למעלה, או ב"עריכה" של פריט.</p>
      ${c.items.length ? itemTable(c.items, '', true) : raw(`<div class="empty">אין עדיין פריטים בקטגוריה ${c.name}</div>`)}
      <div class="empty" data-none hidden>אין פריטים מתאימים ב${c.name}</div>
    </section>`)}

    <section class="panel inv-section" id="inv-spread" style="margin-top:16px">
      <h2>🧺 תפזורת <span class="sub inv-section-count" data-count-for="inv-spread"></span></h2>
      <p class="sub" style="margin-top:0">ציוד כללי שאין לו קטגוריה ואין לו שיוך למחלקה. כדי להוציא פריט מהתפזורת, נותנים לו קטגוריה ב"עריכה".</p>
      ${spread.length ? itemTable(spread) : raw('<div class="empty">אין פריטים בתפזורת</div>')}
      <div class="empty" data-none hidden>אין פריטים מתאימים בתפזורת</div>
    </section>

    <section class="panel inv-section" id="inv-units" style="margin-top:16px">
      <h2>ציוד מחלקתי – לפי מחלקה <span class="sub inv-section-count" data-count-for="inv-units"></span></h2>
      <p class="sub" style="margin-top:0">הציוד הייעודי של כל מחלקה. הוא נכלל גם במלאי הכללי שלמעלה, ורק חיילי המחלקה יכולים לחתום עליו.</p>
      ${units.map((u) => html`
        <div class="unit-group" data-unit-group>
          <div class="unit-group-head">
            ${raw(platoonArt(u.name, 'unit-art tiny'))}
            <h3>${u.name}</h3>
            <span class="sub" style="margin:0">${u.items.length} פריטים</span>
            <a class="btn secondary small" href="#/platoon/${u.id}">לעמוד המחלקה</a>
          </div>
          ${u.items.length ? itemTable(u.items) : raw('<div class="empty">אין ציוד ייעודי למחלקה</div>')}
        </div>`)}
      <div class="empty" data-none hidden>אין ציוד מחלקתי מתאים</div>
    </section>

    <section class="panel wear-panel inv-tab-panel" id="inv-wear" style="margin-top:16px">
      <div class="actions" style="justify-content:space-between;align-items:center">
        <h2 style="margin:0">🔧 ציוד בבלאי (${wearQty})</h2>
        <button class="secondary small edit-only" id="inv-wear-add">+ סימון בלאי</button>
      </div>
      <p class="sub">פריטים שחוקים שממתינים להחלפה. הם לא חלק מהמלאי הזמין, אבל עדיין נספרים בסה"כ עד שיוחלפו או ייגרעו.</p>
      ${wear.items.length ? html`${wearSummaryChips(wear.summary)}${wearTable(wear.items)}` : raw('<div class="empty">אין ציוד בבלאי 👍</div>')}
    </section>

    <div class="panel edit-only" style="margin-top:16px">
      <h2>הוספת פריט חדש</h2>
      <form id="add-item" class="stack">
        ${newItemFields([...new Set(items.map((i) => i.category))], html`<label>שיוך<select name="platoon_id">
          <option value="">מלאי כללי (כל המחלקות)</option>
          ${platoons.map((p) => html`<option value="${p.id}">ציוד מחלקתי – ${p.name}</option>`)}</select></label>`)}
        <div class="actions"><button type="submit">הוסף פריט</button></div>
      </form>
    </div>`;
  bindRowLinks();
  // לשוניות: מלאי כללי / תפזורת / בלאי / ציוד מחלקתי – כולן נגזרות מהמלאי הכללי
  const tabs = ['inv-general', ...MAIN_CATEGORIES.map((c) => c.tab), 'inv-spread', 'inv-wear', 'inv-units'];
  const showTab = (id) => {
    if (!tabs.includes(id)) id = 'inv-general';
    sessionStorage.setItem('maflag-inv-tab', id);
    for (const t of tabs) document.getElementById(t).hidden = t !== id;
    view.querySelectorAll('[data-tab]').forEach((b) => { const on = b.dataset.tab === id; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  };
  view.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  showTab(sessionStorage.getItem('maflag-inv-tab') || 'inv-general');
  view.querySelectorAll('[data-del-item]').forEach((b) => b.addEventListener('click', () =>
    deleteItemFlow(items.find((i) => i.id === Number(b.dataset.delItem)), renderInventory)));
  view.querySelectorAll('[data-edit-item]').forEach((b) => b.addEventListener('click', () =>
    editItemDialog(items.find((i) => i.id === Number(b.dataset.editItem)), renderInventory).catch((err) => toast(err.message, true))));
  const invSearch = document.getElementById('inv-search');
  const byId = new Map(items.map((i) => [i.id, i]));
  const filterInventory = () => {
    const words = normalize(invSearch.value).split(' ').filter(Boolean);
    let shown = 0;
    view.querySelectorAll('.inv-table tbody tr[data-text]').forEach((tr) => {
      const text = tr.dataset.text;
      // חיפוש לפי מספר צ': יחידות שהמספר הסידורי שלהן (יחד עם שם הפריט) מתאים לכל המילים
      const item = byId.get(Number(tr.dataset.item));
      const hits = words.length && item?.units ? item.units.filter((u) => {
        const sn = normalize(u.serial);
        return words.some((w) => sn.includes(w)) && words.every((w) => sn.includes(w) || text.includes(w));
      }) : [];
      const ok = words.every((w) => text.includes(w)) || hits.length > 0;
      tr.hidden = !ok;
      const box = tr.querySelector('.serial-hits');
      if (box) {
        box.hidden = !hits.length;
        box.innerHTML = hits.length ? String(html`${hits.slice(0, 6).map((u) => html`<div>צ' <bdi class="mono">${u.serial}</bdi> · ${u.soldier_id
          ? html`בחתימת <a href="#/soldier/${u.soldier_id}">${u.holder}</a>` : u.worn ? '🔧 בבלאי' : 'במחסן (זמין)'}</div>`)}${hits.length > 6 ? html`<div>ועוד ${hits.length - 6}…</div>` : ''}`) : '';
      }
      if (tr.closest('#inv-general')) shown += ok;
    });
    // מסתירים קבוצות מחלקה ריקות בזמן חיפוש, ומעדכנים את המונה של כל חלק
    view.querySelectorAll('[data-unit-group]').forEach((g) => {
      g.hidden = words.length > 0 && !g.querySelector('tbody tr:not([hidden])');
    });
    view.querySelectorAll('.inv-section').forEach((sec) => {
      const total = sec.querySelectorAll('tbody tr[data-text]').length;
      const visible = sec.querySelectorAll('tbody tr[data-text]:not([hidden])').length;
      sec.querySelector('.inv-section-count').textContent = words.length ? `(${visible} מתוך ${total})` : `(${total})`;
      sec.querySelector('[data-none]').hidden = !(words.length && total && !visible);
    });
    document.getElementById('inv-count').textContent = words.length ? `${shown} מתוך ${items.length} פריטים` : `${items.length} פריטים בסך הכל`;
  };
  invSearch.addEventListener('input', filterInventory);
  filterInventory();
  bindNewItemForm(document.getElementById('add-item'), {}, renderInventory);
  bindWearActions(renderInventory);
  document.getElementById('cat-rename').addEventListener('click', () => renameCategoryDialog(items, renderInventory));
  // העברת פריט לקטגוריה ישירות מהטבלה
  view.querySelectorAll('[data-cat-item]').forEach((sel) => {
    const item = items.find((i) => i.id === Number(sel.dataset.catItem));
    sel.addEventListener('change', async () => {
      let category = sel.value;
      if (category === '__new') {
        category = (await askText(`קטגוריה חדשה ל${item.name}`, 'שם הקטגוריה'))?.trim();
        if (!category) { sel.value = item.category; return; }
      }
      try {
        await api('/items/' + item.id, { method: 'PUT', body: { category } });
        toast(`${item.name} הועבר לקטגוריה ${category}`);
        renderInventory();
      } catch (err) { toast(err.message, true); sel.value = item.category; }
    });
  });
  view.querySelectorAll('[data-add-to-cat]').forEach((b) => b.addEventListener('click', () => addToCategoryDialog(b.dataset.addToCat, items, renderInventory)));
  document.getElementById('inv-wear-add')?.addEventListener('click', () => {
    openModal(html`<h2>🔧 סימון בלאי</h2>
      <form id="wear-pick" class="stack"><label>פריט<select name="item" required><option value="">בחרו פריט…</option>
        ${items.filter((i) => i.available > 0).map((i) => html`<option value="${i.id}">${i.name} · ${i.platoon_name ?? 'מלאי כללי'} (זמין ${i.available})</option>`)}
      </select></label>
      <div class="actions"><button type="submit">המשך</button><button type="button" class="secondary" data-close>ביטול</button></div></form>`);
    document.getElementById('wear-pick').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { reportWearDialog(await api('/items/' + e.target.item.value), renderInventory); } catch (err) { toast(err.message, true); }
    });
  });
}

/** הוספת כמה פריטים בבת אחת לקטגוריה (למשל "ציוד לוחם"). */
function addToCategoryDialog(category, items, done) {
  const list = items.filter((i) => i.category !== category);
  if (!list.length) return toast(`כל הפריטים כבר בקטגוריה ${category}`);
  openModal(html`
    <h2>הוספת פריטים ל${category}</h2>
    <p class="sub" style="margin-top:0">סמנו את הפריטים שיעברו לקטגוריה "${category}". הקטגוריה הקודמת שלהם מוצגת ליד השם.</p>
    <form id="cat-add-form" class="stack">
      <input type="search" id="cat-add-search" placeholder="חיפוש פריט" autocomplete="off">
      <div class="cat-add-list">
        ${list.map((i) => html`<label class="cat-add-row" data-text="${normalize(`${i.name} ${i.category} ${i.platoon_name ?? ''}`)}">
          <input type="checkbox" name="it" value="${i.id}"> <span>${i.name}</span>
          <span class="sub" style="margin:0">${isLoose(i) ? '🧺 תפזורת' : i.category}${i.platoon_name ? ` · ${i.platoon_name}` : ''}</span></label>`)}
      </div>
      <div class="actions"><button type="submit">העברה ל${category}</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('cat-add-form');
  document.getElementById('cat-add-search').addEventListener('input', (e) => {
    const words = normalize(e.target.value).split(' ').filter(Boolean);
    form.querySelectorAll('.cat-add-row').forEach((r) => { r.hidden = !words.every((w) => r.dataset.text.includes(w)); });
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ids = [...form.querySelectorAll('input[name=it]:checked')].map((b) => Number(b.value));
    if (!ids.length) return toast('לא סומנו פריטים', true);
    try {
      const r = await api('/items/category', { method: 'POST', body: { ids, category } });
      modal.close();
      toast(`${r.changed} פריטים הועברו ל${category}`);
      done();
    } catch (err) { toast(err.message, true); }
  });
}

/** שינוי שם קטגוריה – מתעדכן בכל הפריטים שבה. שם של קטגוריה קיימת = איחוד הקטגוריות. */
function renameCategoryDialog(items, done) {
  const counts = new Map();
  items.forEach((i) => counts.set(i.category, (counts.get(i.category) ?? 0) + 1));
  const cats = [...counts.keys()].sort((a, b) => a.localeCompare(b, 'he'));
  openModal(html`
    <h2>✏️ שינוי שם קטגוריה</h2>
    <form id="cat-form" class="stack">
      <label>קטגוריה<select name="from" required>
        ${cats.map((c) => html`<option value="${c}">${c} (${counts.get(c)} פריטים)</option>`)}
      </select></label>
      <label>שם חדש<input name="to" required maxlength="40" list="cat-names" autocomplete="off"></label>
      <datalist id="cat-names">${withMainCategories(cats).map((c) => html`<option value="${c}">`)}</datalist>
      <p class="sub" style="margin:0" id="cat-hint">השם יתעדכן בכל הפריטים שבקטגוריה. בחירת שם של קטגוריה קיימת תאחד את שתיהן.</p>
      <div class="actions"><button type="submit">שמירה</button><button type="button" class="secondary" data-close>ביטול</button></div>
    </form>`);
  const form = document.getElementById('cat-form');
  form.to.value = form.from.value;
  form.from.addEventListener('change', () => { form.to.value = form.from.value; form.to.select(); });
  form.to.focus(); form.to.select();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const from = form.from.value; const to = form.to.value.trim();
    if (!to) return toast('יש להזין שם חדש', true);
    if (to === from) return toast('השם לא השתנה', true);
    if (counts.has(to) && !(await askConfirm(`הקטגוריה "${to}" כבר קיימת. לאחד את "${from}" (${counts.get(from)} פריטים) לתוכה?`, 'איחוד'))) return;
    try {
      const r = await api('/categories/rename', { method: 'POST', body: { from, to } });
      modal.close();
      toast(`הקטגוריה "${from}" שונתה ל"${to}" (${r.changed} פריטים)`);
      done();
    } catch (err) { toast(err.message, true); }
  });
}

async function renderItem(itemId) {
  const item = await api('/items/' + itemId);
  view.innerHTML = html`
    <div class="crumbs"><a href="#/inventory">מלאי</a> / ${item.platoon_name ? html`ציוד מחלקתי · <a href="#/platoon/${item.platoon_id}">${item.platoon_name}</a> / ` : 'מלאי כללי / '}${item.name}</div>
    <div class="actions" style="justify-content:space-between">
      <h1>${item.name}</h1>
      <div class="actions edit-only">
        <button class="secondary" id="wear-item-btn" title="פריט שחוק במחסן – יוצא מהמלאי הזמין עד החלפה">🔧 סימון בלאי</button>
        <button class="secondary" id="edit-item-btn">עריכת פריט ושיוך</button>
        <button class="secondary danger-outline" id="delete-item">מחיקת פריט</button></div>
    </div>
    <p class="sub">${item.category} · ${item.serialized ? 'מנוהל לפי מספר סידורי' : 'פריט כמותי'} · ${assignLabel(item)}</p>
    <div class="stats">
      <div class="stat"><div class="v">${item.total}</div><div class="l">סה"כ במלאי</div></div>
      <div class="stat"><div class="v">${item.assigned}</div><div class="l">בחתימה</div></div>
      ${item.worn ? html`<div class="stat wear"><div class="v">${item.worn}</div><div class="l">🔧 בבלאי</div></div>` : ''}
      <div class="stat ${stockLevelOf(item)}"><div class="v">${item.available}</div><div class="l">${{ out: 'זמין · אזל מהמלאי', low: 'זמין · מלאי נמוך' }[stockLevelOf(item)] ?? 'זמין'}</div></div>
    </div>
    <div class="grid two">
      <div class="panel edit-only">
        <h2>עדכון מלאי</h2>
        <form id="stock" class="stack">
          ${item.serialized ? raw(html`
            <label>הוספת מספרים סידוריים<textarea name="add_serials" rows="3"></textarea></label>
            <label>הוצאת מספרים סידוריים מהמלאי (רק יחידות שאינן בחתימה)<textarea name="remove_serials" rows="2"></textarea></label>`) : raw(html`
            <label>שינוי כמות (מספר חיובי להוספה, שלילי להוצאה)<input name="delta" type="number" required></label>`)}
          <label>הערה<input name="note" placeholder="למשל: קליטה מאגד"></label>
          <div class="actions"><button type="submit">עדכן מלאי</button></div>
        </form>
      </div>
      <div class="panel">
        <h2>חתום אצל</h2>
        ${item.holders.length ? html`
        <table><thead><tr><th>חייל</th><th>מחלקה</th>${item.serialized ? raw('<th>מספר סידורי</th>') : ''}<th class="num">כמות</th></tr></thead><tbody>
        ${item.holders.map((h) => html`<tr class="clickable" data-href="#/soldier/${h.soldier_id}">
          <td>${h.first_name} ${h.last_name}</td><td>${h.platoon_name}</td>
          ${item.serialized ? raw(html`<td class="mono">${h.serial}</td>`) : ''}<td class="num">${h.quantity}</td></tr>`)}
        </tbody></table>` : raw('<div class="empty">לא חתום אצל אף חייל</div>')}
      </div>
    </div>
    ${item.serialized ? html`
    <div class="panel" style="margin-top:16px">
      <h2>יחידות זמינות (${item.available})</h2>
      <div class="mono" style="line-height:1.9">${item.units.filter((u) => !u.soldier_id && !u.worn).map((u) => u.serial).join(' · ') || '—'}</div>
    </div>` : ''}
    ${item.wear.length ? html`<div class="panel wear-panel" style="margin-top:16px">
      <h2>🔧 בבלאי – ממתין להחלפה (${item.worn})</h2>
      ${wearTable(item.wear, { withItem: false })}
    </div>` : ''}
    <div class="panel" style="margin-top:16px">
      <h2>היסטוריית הפריט</h2>
      <p class="sub" style="margin-top:0">כל מה שקרה לפריט: הוספה, עריכה ושיוך, עדכוני מלאי, חתימות וזיכויים – מי ביצע ומתי.</p>
      ${item.history.length ? html`
      <table class="log-table">
        <thead><tr><th style="width:170px">תאריך ושעה</th><th style="width:170px">בוצע ע"י</th><th style="width:120px">פעולה</th><th>פירוט</th></tr></thead>
        <tbody>
        ${item.history.map((j) => html`
          <tr ${raw(j.soldier_id ? `class="clickable" data-href="#/soldier/${j.soldier_id}"` : '')}>
            <td class="when">${fmtDate(j.created_at)}</td>
            <td class="who">${j.user_name ?? '—'}${j.user_role ? html`<div class="sub" style="margin:0;font-size:.78rem">${ROLE_NAME[j.user_role]}</div>` : ''}</td>
            <td>${actionBadge(j.action)}</td><td>${j.details}</td>
          </tr>`)}
        </tbody>
      </table>` : raw('<div class="empty">אין היסטוריה עדיין</div>')}
    </div>`;
  bindRowLinks();
  document.getElementById('delete-item')?.addEventListener('click', () =>
    deleteItemFlow(item, () => { location.hash = '#/inventory'; }));
  bindWearActions(() => renderItem(itemId));
  document.getElementById('wear-item-btn')?.addEventListener('click', () => reportWearDialog(item, () => renderItem(itemId)));
  document.getElementById('edit-item-btn')?.addEventListener('click', () =>
    editItemDialog(item, () => renderItem(itemId)).catch((err) => toast(err.message, true)));
  document.getElementById('stock').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (d.delta !== undefined) d.delta = Number(d.delta);
    try {
      await api(`/items/${itemId}/stock`, { method: 'POST', body: d });
      toast('המלאי עודכן');
      renderItem(itemId);
    } catch (err) { toast(err.message, true); }
  });
}

// ---------- יומנים ----------
/** תאריך מקומי (שעון ישראל, YYYY-MM-DD) → חותמת UTC של חצות באותו יום, כפי שנשמרת במסד. */
function israelMidnightUtc(day) {
  const [y, m, d] = day.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jerusalem', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return new Date(guess - (local - guess)).toISOString().replace('T', ' ').replace('Z', '');
}
const nextDay = (day) => new Date(Date.UTC(...day.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0))) + 864e5).toISOString().slice(0, 10);
const parseUtc = (s) => new Date(s.replace(' ', 'T') + 'Z');
const israelDay = (s) => parseUtc(s).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const fmtDay = (s) => parseUtc(s).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtTime = (s) => parseUtc(s).toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const ROLE_NAME = { admin: 'מנהל מרכזי', operator: 'משתמש' };
const who = (j) => (j.user_name ? j.user_name : j.action === 'confirm' ? 'החייל (אישור בקישור)'
  : ['refill_answered', 'payment_paid', 'refill_received'].includes(j.action) ? 'סמל המחלקה (בקישור)' : '—');

async function renderLog() {
  const isAdmin = true; // יומן: כולם רואים את הפעולות של כולם
  const f = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] || ''));
  const LIMIT = 1000;
  const qs = new URLSearchParams({ limit: LIMIT });
  if (f.user) qs.set('user_id', f.user);
  if (f.cat) qs.set('category', f.cat);
  if (f.from) qs.set('from', israelMidnightUtc(f.from));
  if (f.to) qs.set('to', israelMidnightUtc(nextDay(f.to)));
  if (f.q) qs.set('q', f.q);
  const [rows, summary] = await Promise.all([api('/audit?' + qs), api('/audit/summary')]);
  const link = (changes) => {
    const next = new URLSearchParams({ ...f, ...changes });
    for (const [k, v] of [...next]) if (!v) next.delete(k);
    return '#/log' + (String(next) ? '?' + next : '');
  };
  const MAIN_CATS = ['sign', 'return', 'add', 'delete'];
  const catLabel = Object.fromEntries(summary.categories.map((c) => [c.key, c.label]));
  const userName = summary.users.find((u) => String(u.id) === f.user)?.display_name ?? (f.user === 'none' ? 'חיילים (אישורים)' : '');

  // קיבוץ לפי ימים, כדי שהיומן יהיה מסודר וקריא
  const days = [];
  for (const r of rows) {
    const key = israelDay(r.created_at);
    if (days.at(-1)?.key !== key) days.push({ key, label: fmtDay(r.created_at), rows: [] });
    days.at(-1).rows.push(r);
  }
  const target = (j) => {
    if (j.first_name) return html`<a href="#/soldier/${j.soldier_id}">${j.first_name} ${j.last_name}</a>`;
    if (j.item_id && j.item_name) return j.item_deleted ? html`<span class="sub">${j.item_name}</span>` : html`<a href="#/item/${j.item_id}">${j.item_name}</a>`;
    return '—';
  };
  const active = f.user || f.cat || f.from || f.to || f.q;

  view.innerHTML = html`
    <h1>יומן פעולות</h1>
    <p class="sub">${isAdmin ? 'כל פעולה במערכת נרשמת כאן: מי ביצע, מה בדיוק ומתי (שעון ישראל, כולל שניות). לחצו על משתמש כדי לראות רק את הפעולות שלו.'
      : 'הפעולות שביצעת במערכת.'}</p>

    <div class="log-users">
      ${summary.users.map((u) => html`
        <a class="log-user ${String(u.id) === f.user ? 'active' : ''}" href="${link({ user: String(u.id) === f.user ? '' : String(u.id) })}">
          <div class="log-user-head">
            <strong>${u.display_name}</strong>
            <span class="badge ${u.role === 'admin' ? 'confirm' : ''}">${ROLE_NAME[u.role]}</span>
            ${u.active ? '' : html`<span class="badge low">מושבת</span>`}
          </div>
          <div class="sub mono" style="margin:0">${u.username}</div>
          <div class="log-user-stats">
            ${MAIN_CATS.map((c) => html`<span><b>${u[c] ?? 0}</b> ${catLabel[c]}</span>`)}
          </div>
          <div class="sub" style="margin:0">${u.total} פעולות${u.last_at ? ` · אחרונה: ${fmtDate(u.last_at)}` : ''}</div>
        </a>`)}
      ${summary.soldiers?.total ? html`
        <a class="log-user ${f.user === 'none' ? 'active' : ''}" href="${link({ user: f.user === 'none' ? '' : 'none' })}">
          <div class="log-user-head"><strong>חיילים</strong><span class="badge confirm">אישור ציוד</span></div>
          <div class="sub" style="margin:0">אישורים שהחיילים ביצעו בקישור ששלחנו להם</div>
          <div class="sub" style="margin:0">${summary.soldiers.total} אישורים · אחרון: ${fmtDate(summary.soldiers.last_at)}</div>
        </a>` : ''}
    </div>

    <form id="log-filter" class="panel log-filter">
      ${isAdmin ? html`<label>בוצע ע"י
        <select name="user"><option value="">כל המשתמשים</option>
          ${summary.users.map((u) => html`<option value="${u.id}" ${String(u.id) === f.user ? 'selected' : ''}>${u.display_name} (${ROLE_NAME[u.role]})</option>`)}
          <option value="none" ${f.user === 'none' ? 'selected' : ''}>חיילים (אישורים)</option>
        </select></label>` : ''}
      <label>סוג פעולה
        <select name="cat"><option value="">כל הפעולות</option>
          ${summary.categories.map((c) => html`<option value="${c.key}" ${c.key === f.cat ? 'selected' : ''}>${c.label}</option>`)}
        </select></label>
      <label>מתאריך<input type="date" name="from" value="${f.from ?? ''}"></label>
      <label>עד תאריך<input type="date" name="to" value="${f.to ?? ''}"></label>
      <label style="flex:2 1 200px">חיפוש חופשי<input type="search" name="q" value="${f.q ?? ''}" placeholder="שם חייל, פריט, מספר סידורי..."></label>
      <div class="actions" style="align-self:end">
        <button type="submit">סינון</button>
        ${active ? html`<a class="btn secondary" href="#/log">ניקוי</a>` : ''}
      </div>
    </form>

    <div class="panel" style="margin-top:16px">
      <div class="actions" style="justify-content:space-between;margin-bottom:8px">
        <div class="sub" style="margin:0">
          ${rows.length} פעולות${userName ? ` של ${userName}` : ''}${f.cat ? ` · ${catLabel[f.cat]}` : ''}${rows.length >= LIMIT ? ` (מוצגות ${LIMIT} האחרונות, צמצמו בעזרת הסינון)` : ''}
        </div>
        ${rows.length ? html`<button class="secondary small" id="log-csv">ייצוא לאקסל (CSV)</button>` : ''}
      </div>
      ${rows.length ? html`
      <table class="log-table">
        <thead><tr><th style="width:90px">שעה</th><th style="width:190px">בוצע ע"י</th><th style="width:120px">פעולה</th><th style="width:170px">חייל / פריט</th><th>פירוט</th></tr></thead>
        ${days.map((d) => html`
        <tbody>
          <tr class="day-row"><td colspan="5">${d.label} <span class="sub">· ${d.rows.length} פעולות</span></td></tr>
          ${d.rows.map((j) => html`
          <tr class="${['message', 'login', 'logout'].includes(j.action) ? 'minor' : ''}">
            <td class="when mono">${fmtTime(j.created_at)}</td>
            <td class="who">${who(j)}${j.user_role ? html`<div class="sub" style="margin:0;font-size:.78rem">${ROLE_NAME[j.user_role]}</div>` : ''}</td>
            <td>${actionBadge(j.action)}</td>
            <td>${target(j)}</td>
            <td>${j.details}</td>
          </tr>`)}
        </tbody>`)}
      </table>` : raw('<div class="empty">לא נמצאו פעולות</div>')}
    </div>`;

  const form = document.getElementById('log-filter');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(form);
    location.hash = link({ user: d.user ?? '', cat: d.cat, from: d.from, to: d.to, q: d.q.trim() });
  });
  form.querySelectorAll('select, input[type=date]').forEach((el) => el.addEventListener('change', () => form.requestSubmit()));
  document.getElementById('log-csv')?.addEventListener('click', () => {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['תאריך ושעה', 'בוצע ע"י', 'תפקיד במערכת', 'פעולה', 'חייל', 'פריט', 'פירוט'].map(cell).join(',')];
    for (const j of rows) {
      lines.push([fmtDate(j.created_at), who(j), ROLE_NAME[j.user_role] ?? '', (ACTION_LABEL[j.action] ?? [j.action])[0],
        j.first_name ? `${j.first_name} ${j.last_name} (${j.personal_number ?? 'ללא מ.א.'})` : '', j.item_name ?? '', j.details].map(cell).join(','));
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `יומן-פעולות-${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' })}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}

function stockBanners(summary) {
  const names = (list) => list.slice(0, 5).map((i) => i.name).join(', ') + (list.length > 5 ? ` ועוד ${list.length - 5}` : '');
  return html`
    ${summary.out_of_stock.length ? html`<a class="stock-alert out" href="#/alerts">
      <b>אזל מהמלאי: ${summary.out_of_stock.length} פריטים</b> – ${names(summary.out_of_stock)}</a>` : ''}
    ${summary.low_stock.length ? html`<a class="stock-alert low" href="#/alerts">
      <b>מלאי עומד להיגמר: ${summary.low_stock.length} פריטים</b> (${LOW_STOCK} יחידות זמינות ומטה) – ${names(summary.low_stock)}</a>` : ''}
    ${summary.loss_reminders ? html`<a class="stock-alert remind" href="#/alerts">
      <b>📞 ${summary.loss_reminders === 1 ? 'תזכורת אחת' : `${summary.loss_reminders} תזכורות`}: ליצור קשר עם הסמג"ד</b> – פריטים שאבדו (טרם נשפט / טרם התקבל)</a>` : ''}
    ${summary.payments_to_buy || summary.payments_to_deliver ? html`<a class="stock-alert buy" href="#/alerts" data-scroll-buy>
      <b>🛒 ${summary.payments_to_buy ? `${summary.payments_to_buy === 1 ? 'פריט אחד שולם' : `${summary.payments_to_buy} פריטים שולמו`} – לקנות` : ''}${summary.payments_to_buy && summary.payments_to_deliver ? ' · ' : ''}${summary.payments_to_deliver ? `${summary.payments_to_deliver === 1 ? 'פריט אחד נקנה' : `${summary.payments_to_deliver} פריטים נקנו`} – להעביר למחלקה` : ''}</b>
      – הסמל אישר שהחייל שילם</a>` : ''}
    ${(summary.refills_pending ?? []).map((r) => html`<a class="stock-alert refill" href="#/platoon/${r.platoon_id}" data-scroll-refills>
      <b>🔄 ${r.platoon_name} מילאו דרישות "מלא מחדש"</b> – ${r.n === 1 ? 'פריט אחד ממתין' : `${r.n} פריטים ממתינים`} להחלטה מה יקבלו</a>`)}`;
}

async function renderAlerts() {
  const [data, refills, toFulfil] = await Promise.all([api('/alerts'), api('/refills?open=1'), api('/payments?stage=fulfil')]);
  const table = (list, empty) => (list.length ? html`
    <table><thead><tr><th>פריט</th><th>שיוך</th><th class="num">זמין</th><th class="num">בחתימה</th><th class="num">סה"כ</th></tr></thead><tbody>
    ${list.map((i) => html`<tr class="clickable ${stockRowClass(i)}" data-href="#/item/${i.id}">
      <td>${i.name}</td><td>${i.platoon_name ?? 'כללי'}</td><td class="num">${stockCell(i)}</td>
      <td class="num">${i.assigned}</td><td class="num">${i.total}</td></tr>`)}
    </tbody></table>` : html`<div class="empty">${empty}</div>`);
  view.innerHTML = html`
    <h1>הודעות מערכת</h1>
    <p class="sub">התראות על מצב המלאי: <span class="badge warn">כתום</span> = ${LOW_STOCK} יחידות זמינות ומטה,
      <span class="badge out">אדום</span> = אזל מהמלאי. ההתראה נשלחת לכל משתמשי המערכת ברגע שפריט מגיע למצב הזה.</p>
    <div class="grid two">
      <div class="panel alert-panel out"><h2>אזל מהמלאי (${data.out_of_stock.length})</h2>${table(data.out_of_stock, 'אין פריטים שאזלו')}</div>
      <div class="panel alert-panel low"><h2>עומד להיגמר (${data.low_stock.length})</h2>${table(data.low_stock, 'אין פריטים במלאי נמוך')}</div>
    </div>
    <div class="panel reminders-panel" id="alerts-reminders" style="margin-top:16px">
      <h2>📞 תזכורות – ליצור קשר עם הסמג"ד (${data.reminders.length})</h2>
      <p class="sub" style="margin-bottom:10px">פריטים שאבדו והחייל טרם נשפט, או שנשפט והפריט טרם התקבל. כשמסמנים "התקבל" הפריט חוזר מיד למלאי.</p>
      ${data.reminders.length ? lossesTable(data.reminders, { withPlatoon: true }) : raw('<div class="empty">אין תזכורות פתוחות 👍</div>')}
    </div>
    <div class="panel losses-panel${data.lost_items.some((l) => l.active) ? ' has-losses' : ''}" id="alerts-losses" style="margin-top:16px">
      <h2>🚫 פריטים שאבדו (${data.lost_items.reduce((n, l) => n + l.quantity, 0)})</h2>
      <p class="sub" style="margin-bottom:10px">כל הפריטים שדווחו כאבודים בכל המחלקות: מה שעדיין בחתימת החיילים ומה שזוכה ונגרע מהמלאי.</p>
      ${data.lost_items.length ? html`
        ${((byItem) => html`<div class="loss-summary">${byItem.map(([name, n]) => html`<span class="loss-sum-chip">${name} <b>× ${n}</b></span>`)}</div>`)(
          Object.entries(data.lost_items.reduce((m, l) => ({ ...m, [l.item_name]: (m[l.item_name] ?? 0) + l.quantity }), {})).sort((a, b) => b[1] - a[1]))}
        ${lossesTable(data.lost_items, { withPlatoon: true })}` : raw('<div class="empty">לא דווחו פריטים שאבדו 👍</div>')}
    </div>
    <div class="panel buy-panel" id="alerts-buy" style="margin-top:16px">
      <h2>🛒 שולם – לקנות ולהעביר למחלקה (${toFulfil.length})</h2>
      <p class="sub">פריטים שאין במלאי ונקנים עבור חיילים (מ"מלא מחדש"). מופיעים כאן רק אחרי שסמל המחלקה אישר שהחייל שילם.</p>
      ${toFulfil.length ? html`<table class="pay-table">
        <thead><tr><th>פריט</th><th>עבור</th><th class="num">סכום</th><th>מצב</th><th></th></tr></thead>
        <tbody>${toFulfil.map((p) => html`<tr class="pay-row ${p.status}">
          <td data-label="פריט"><b>${p.item_name}</b>${p.quantity > 1 ? ` × ${p.quantity}` : ''}${p.note ? html`<div class="sub" style="margin:0">${p.note}</div>` : ''}</td>
          <td data-label="עבור">${p.soldier_id ? html`<a href="#/soldier/${p.soldier_id}">${p.soldier_name}</a>` : p.soldier_name}<div class="sub" style="margin:0">${p.platoon_name ?? ''}</div></td>
          <td data-label="סכום" class="num">${fmtShekel(p.amount)}</td>
          <td data-label="מצב"><span class="pay-st ${PAY_STATUS[p.status][1]}">${PAY_STATUS[p.status][0]}</span>${payTimeline(p)}</td>
          <td class="num row-actions edit-only">${payActions(p)}</td>
        </tr>`)}</tbody></table>` : raw('<div class="empty">אין פריטים שממתינים לקנייה</div>')}
    </div>
    <div class="panel refill-panel" id="alerts-refills" style="margin-top:16px">
      <h2>🔄 מלא מחדש – בקשות פתוחות (${refills.length})</h2>
      <p class="sub">בקשות שנשלחו לסמלי המחלקות ועדיין לא נסגרו. לחצו על שורה לפירוט ולסימון מה יקבלו.</p>
      ${refills.length ? html`<table class="refill-table">
        <thead><tr><th>מחלקה</th><th>נשלחה ההודעה</th><th>הסמל מילא</th><th>מצב</th><th></th></tr></thead>
        <tbody>${refills.map((r) => html`<tr class="clickable${refillRowClass(r)}" data-refill="${r.id}" tabindex="0">
          <td data-label="מחלקה"><a href="#/platoon/${r.platoon_id}" data-scroll-refills><b>${r.platoon_name}</b></a><div class="sub" style="margin:0">${r.soldier_name ?? ''}</div></td>
          <td data-label="נשלחה ההודעה">${fmtDate(r.created_at)}</td>
          <td data-label="הסמל מילא">${r.answered_at ? fmtDate(r.answered_at) : html`<span class="sub" style="margin:0">טרם מולא</span>`}</td>
          <td data-label="מצב">${refillKind(r.kind)} <span class="${REFILL_STATUS[r.status][1]}">${REFILL_STATUS[r.status][0]}</span> ${refillCounts(r)}</td>
          <td class="num rf-row-actions"><button type="button" class="small secondary" data-refill="${r.id}">פירוט ›</button><button type="button" class="small secondary danger-outline edit-only rf-del" data-refill-del="${r.id}" title="מחיקת הבקשה (נדרש קוד המנהל המרכזי)">🗑️ מחיקה</button></td>
        </tr>`)}</tbody></table>` : raw('<div class="empty">אין בקשות פתוחות</div>')}
    </div>
    <div class="panel wear-panel" id="alerts-wear" style="margin-top:16px">
      <div class="actions" style="justify-content:space-between;align-items:center">
        <h2 style="margin:0">🔧 בלאי ממתין להחלפה (${data.wear.reduce((n, w) => n + w.quantity, 0)})</h2>
        ${data.wear.length ? html`<div class="actions"><button class="secondary small" id="wear-pdf">📄 PDF</button><button class="secondary small" id="wear-csv">ייצוא לאקסל (CSV)</button></div>` : ''}
      </div>
      <p class="sub">פריטים שזוכו שחוקים או סומנו בבלאי במחסן, וממתינים להחלפה. הרשימה מוכנה לשליחה לגדוד.</p>
      ${data.wear.length ? html`${wearSummaryChips(data.wear_summary)}${wearTable(data.wear)}` : raw('<div class="empty">אין בלאי ממתין 👍</div>')}
    </div>
    <div class="panel" style="margin-top:16px">
      <h2>היסטוריית התראות</h2>
      ${data.notifications.length ? html`<ul class="alert-list">
        ${data.notifications.map((n) => html`
        <li class="${n.kind === 'refill_urgent' ? 'urgent' : n.kind === 'stock_out' ? 'out' : 'low'} ${n.unread ? 'unread' : ''}">
          <span class="badge ${n.kind === 'stock_low' ? 'warn' : 'out'}">${{ stock_out: 'אזל', stock_low: 'מלאי נמוך', refill_urgent: '🔴 מבצעי' }[n.kind]}</span>
          <span class="alert-text">${n.kind === 'refill_urgent' ? html`<a href="#/platoon/${n.platoon_id}" data-scroll-refills>${n.details}</a>`
            : n.item_deleted ? alertText(n) : html`<a href="#/item/${n.item_id}">${alertText(n)}</a>`}
            ${n.unread ? html`<span class="badge confirm">חדש</span>` : ''}</span>
          <span class="sub" style="margin:0">${fmtDate(n.created_at)}${n.user_name ? ` · בעקבות פעולה של ${n.user_name}` : ''}</span>
        </li>`)}
      </ul>` : raw('<div class="empty">עדיין לא היו התראות</div>')}
    </div>`;
  bindRowLinks();
  bindLossActions(() => renderAlerts());
  bindWearActions(() => renderAlerts());
  bindPaymentActions(toFulfil, () => renderAlerts());
  if (sessionStorage.getItem('maflag-scroll') === 'buy') { sessionStorage.removeItem('maflag-scroll'); document.getElementById('alerts-buy').scrollIntoView({ block: 'start' }); }
  view.querySelectorAll('#alerts-refills tr[data-refill]').forEach((tr) => tr.addEventListener('click', (e) => {
    if (e.target.closest('a, [data-refill-del]')) return;
    refillDialog(Number(tr.dataset.refill), () => renderAlerts());
  }));
  view.querySelectorAll('#alerts-refills [data-refill-del]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = refills.find((x) => x.id === Number(b.dataset.refillDel));
    deleteRefillFlow(r, r.platoon_name, () => renderAlerts());
  }));
  document.getElementById('wear-csv')?.addEventListener('click', () => exportWearCsv(data.wear));
  document.getElementById('wear-pdf')?.addEventListener('click', (e) => exportWearPdf(e.currentTarget));
  if (!READ_ONLY && data.notifications.some((n) => n.unread)) await api('/alerts/seen', { method: 'POST' });
}

async function renderMessages() {
  const rows = await api('/messages?limit=200');
  view.innerHTML = html`
    <h1>הודעות לחיילים</h1>
    <p class="sub">כל ההודעות שנשלחו לחיילים לאחר חתימה או זיכוי.</p>
    <div class="panel">
      ${rows.length ? rows.map((m) => html`
        <details style="margin-bottom:8px">
          <summary>${fmtDate(m.created_at)} · ${m.first_name} ${m.last_name} · <span class="mono">${fmtPhone(m.phone)}</span> · נשלחה ע"י ${m.user_name ?? '—'} ·
            <span class="badge ${m.status}">${STATUS_LABEL[m.status] ?? m.status}</span></summary>
          <div class="msg-preview">${m.body}</div>
          ${m.error ? html`<p class="sub">${m.error}</p>` : ''}
        </details>`) : raw('<div class="empty">לא נשלחו הודעות עדיין</div>')}
    </div>`;
}

async function renderSearch(q) {
  const term = decodeURIComponent(q);
  const rows = await api('/soldiers?q=' + encodeURIComponent(term));
  view.innerHTML = html`
    <h1>תוצאות חיפוש: ${term}</h1>
    <div class="panel">
      ${rows.length ? html`
      <table><thead><tr><th>שם</th><th>מחלקה</th><th>תפקיד</th><th>מספר אישי</th><th>תעודת זהות</th><th>טלפון</th></tr></thead><tbody>
      ${rows.map((s) => html`<tr class="clickable" data-href="#/soldier/${s.id}"><td>${fullName(s)} ${confirmMark(s)}</td><td>${s.platoon_name}</td><td>${roleText(s)}</td>
        <td class="mono">${s.personal_number ?? '—'}</td><td class="mono">${s.id_number ?? '—'}</td><td class="mono">${fmtPhone(s.phone)}</td></tr>`)}
      </tbody></table>` : raw('<div class="empty">לא נמצאו חיילים</div>')}
    </div>`;
  bindRowLinks();
}

// ---------- משתמשים (מנהל מרכזי בלבד) ----------
async function renderUsers() {
  if (currentUser.role !== 'admin') { view.innerHTML = '<div class="panel">עמוד זה זמין למנהל המרכזי בלבד</div>'; return; }
  const all = await api('/users');
  const pending = all.filter((u) => u.pending);
  const users = all.filter((u) => !u.pending);
  view.innerHTML = html`
    <h1>משתמשים עם גישה למערכת</h1>
    <p class="sub">רק המנהל המרכזי מגדיר מי מורשה להשתמש בתוכנה. כל פעולה של כל משתמש נרשמת ביומן עם שמו, תאריך ושעה.</p>
    ${pending.length ? html`
    <div class="panel pending-panel">
      <h2>בקשות הרשמה ממתינות לאישורך (${pending.length})</h2>
      <p class="sub">המשתמש לא יכול להיכנס עד שתאשר. בכניסה הראשונה הסיסמה היא המספר האישי שלו.</p>
      <table><thead><tr><th>שם מלא</th><th>שם משתמש</th><th>מחלקה</th><th>מספר אישי</th><th>נשלחה</th><th></th></tr></thead><tbody>
      ${pending.map((u) => html`<tr>
        <td>${u.soldier ? html`<a href="#/soldier/${u.soldier.id}">${u.display_name}</a>` : u.display_name}</td>
        <td class="mono">${u.username}</td><td>${u.soldier?.platoon_name ?? '—'}</td><td class="mono">${u.soldier?.personal_number ?? '—'}</td>
        <td class="when">${fmtDate(u.created_at)}</td>
        <td class="actions">
          <button class="small" data-approve="${u.id}">אישור</button>
          <button class="small secondary danger-outline" data-reject="${u.id}" data-name="${u.display_name}">דחייה</button>
        </td></tr>`)}
      </tbody></table>
    </div>` : ''}
    <div class="panel" style="margin-top:16px">
      <table><thead><tr><th>שם מלא</th><th>שם משתמש</th><th>תפקיד</th><th>סטטוס</th><th>נוצר</th><th></th></tr></thead><tbody>
      ${users.map((u) => html`<tr>
        <td>${u.display_name}</td><td class="mono">${u.username}</td>
        <td>${u.role === 'admin' ? 'מנהל מרכזי' : 'משתמש'}</td>
        <td>${u.active ? html`<span class="badge sent">פעיל</span>` : html`<span class="badge failed">מושבת</span>`}</td>
        <td class="when">${fmtDate(u.created_at)}</td>
        <td class="actions">
          <a class="btn secondary small" href="#/log?user=${u.id}" style="padding:3px 10px;font-size:.85rem">יומן</a>
          ${u.role !== 'admin' ? html`
            <button class="secondary small" data-reset="${u.id}">איפוס סיסמה</button>
            <button class="small ${u.active ? 'danger' : ''}" data-toggle="${u.id}" data-active="${u.active}">${u.active ? 'השבתה' : 'הפעלה'}</button>` : ''}
        </td></tr>`)}
      </tbody></table>
    </div>
    <div class="panel" style="margin-top:16px">
      <h2>הוספת משתמש</h2>
      <form id="add-user" class="stack">
        <div class="row">
          <label>שם מלא (יופיע ביומן)<input name="display_name" required placeholder='למשל: רס"פ ישראל ישראלי'></label>
          <label>שם משתמש (באנגלית)<input name="username" required autocomplete="off" dir="ltr"></label>
          <label>סיסמה ראשונית<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
        </div>
        <div class="actions"><button type="submit">הוסף משתמש</button></div>
      </form>
    </div>`;
  document.getElementById('add-user').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const u = await api('/users', { method: 'POST', body: formData(e.target) });
      toast(`המשתמש ${u.display_name} נוסף`);
      renderUsers();
    } catch (err) { toast(err.message, true); }
  });
  view.querySelectorAll('[data-approve]').forEach((b) => b.addEventListener('click', async () => {
    try { const u = await api(`/users/${b.dataset.approve}/approve`, { method: 'POST' }); toast(`${u.display_name} אושר ויכול להיכנס`); renderUsers(); refreshPendingUsers(); }
    catch (err) { toast(err.message, true); }
  }));
  view.querySelectorAll('[data-reject]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await askConfirm(`לדחות את בקשת ההרשמה של ${b.dataset.name}?`, 'דחייה'))) return;
    try { await api('/users/' + b.dataset.reject, { method: 'DELETE' }); toast('הבקשה נדחתה'); renderUsers(); refreshPendingUsers(); }
    catch (err) { toast(err.message, true); }
  }));
  view.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', async () => {
    const activate = b.dataset.active !== '1';
    if (!activate && !(await askConfirm('להשבית את המשתמש? הגישה שלו לתוכנה תבוטל מיד.', 'השבתה'))) return;
    try { await api('/users/' + b.dataset.toggle, { method: 'PUT', body: { active: activate } }); renderUsers(); }
    catch (err) { toast(err.message, true); }
  }));
  view.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', async () => {
    const password = await askText('איפוס סיסמה', 'סיסמה חדשה (לפחות 8 תווים)', 'password');
    if (!password) return;
    try { await api('/users/' + b.dataset.reset, { method: 'PUT', body: { password } }); toast('הסיסמה אופסה'); }
    catch (err) { toast(err.message, true); }
  }));
}

// ---------- כניסה ----------
async function showAuth() {
  const status = await api('/auth/status');
  document.body.classList.add('logged-out');
  const setup = status.needs_setup;
  const today = israelNow();
  view.innerHTML = html`
    <div class="auth-screen">
      <div class="auth-card">
        <div class="auth-emblem"><img src="logo.png" alt="סמל ימ&quot;ח מסייעת – לוחם עם קסדה"></div>
        <div class="auth-kicker">פלוגה מסייעת</div>
        <h1 class="auth-title">ימ"ח מסייעת</h1>
        <p class="auth-motto">כל פריט במקומו · כל לוחם מצויד</p>
        <div class="auth-date">${today.gregorian} · ${today.hebrew}</div>
        <div class="auth-divider"><span>${setup ? 'הפעלה ראשונה' : 'כניסה למערכת'}</span></div>
        ${setup ? html`<p class="sub auth-note">המשתמש שייווצר כאן יהיה המנהל המרכזי, והוא יגדיר מי מורשה לגשת למערכת.</p>` : ''}
        <form id="auth-form" class="stack auth-form">
          ${setup ? raw('<label>שם מלא (יופיע ביומן)<input name="display_name" required></label>') : ''}
          <label>שם משתמש<input name="username" required autocomplete="username" dir="ltr"></label>
          <label>סיסמה<input name="password" type="password" required ${raw(setup ? 'minlength="8" autocomplete="new-password"' : 'autocomplete="current-password"')}></label>
          <button type="submit" class="auth-submit">${setup ? 'יצירת מנהל וכניסה' : 'כניסה'}</button>
        </form>
        ${setup ? '' : html`<div class="auth-register"><button type="button" class="link-btn" id="show-register">משתמש חדש? הרשמה למערכת</button></div>`}
        <div class="auth-foot">🔒 גישה למורשים בלבד · כל פעולה מתועדת ביומן</div>
      </div>
    </div>`;
  document.getElementById('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { user } = await api(setup ? '/auth/setup' : '/auth/login', { method: 'POST', body: formData(e.target) });
      onLogin(user);
    } catch (err) { toast(err.message, true); }
  });
  document.getElementById('show-register')?.addEventListener('click', showRegister);
}

/** הרשמה עצמית: הכניסה למערכת רק אחרי אישור המנהל המרכזי. הסיסמה הראשונית = המספר האישי. */
function showRegister() {
  const card = document.querySelector('.auth-card');
  const form = document.getElementById('auth-form');
  card.querySelector('.auth-divider span').textContent = 'הרשמה למערכת';
  document.getElementById('show-register').parentElement.hidden = true;
  form.outerHTML = html`
    <form id="register-form" class="stack auth-form">
      <p class="sub auth-note">כותבים שם פרטי ושם משפחה בדיוק כפי שהם מופיעים ברשימת המחלקה, ובוחרים שם משתמש.
        <b>הסיסמה הראשונית היא המספר האישי שלך</b>, ואפשר לשנות אותה אחרי הכניסה.
        הכניסה תתאפשר רק אחרי אישור המנהל המרכזי.</p>
      <label>שם מלא (פרטי ומשפחה)<input name="display_name" required autocomplete="name"></label>
      <label>שם משתמש (באנגלית)<input name="username" required autocomplete="username" dir="ltr" pattern="[A-Za-z0-9._\-]{3,32}"
        title="3–32 תווים באנגלית, ספרות, נקודה, מקף או קו תחתון"></label>
      <button type="submit" class="auth-submit">שליחת בקשת הרשמה</button>
      <button type="button" class="link-btn" id="back-login">חזרה לכניסה</button>
    </form>`.toString();
  document.getElementById('back-login').addEventListener('click', showAuth);
  document.getElementById('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const { user } = await api('/auth/register', { method: 'POST', body: formData(e.target) });
      e.target.outerHTML = html`
        <div class="auth-done">
          <div class="auth-done-icon">✓</div>
          <p><b>בקשת ההרשמה נשלחה למנהל המרכזי.</b></p>
          <p>אחרי האישור נכנסים עם שם המשתמש <b dir="ltr">${user.username}</b> והסיסמה הראשונית – <b>המספר האישי שלך</b>.</p>
          <button type="button" class="auth-submit" id="back-login2">חזרה לכניסה</button>
        </div>`.toString();
      document.getElementById('back-login2').addEventListener('click', showAuth);
    } catch (err) { toast(err.message, true); btn.disabled = false; }
  });
}

function onLogin(user) {
  currentUser = user;
  lastUnread = null;
  refreshAlerts();
  document.body.classList.remove('logged-out');
  document.getElementById('nav-users').hidden = user.role !== 'admin';
  if (user.role !== 'admin' && location.hash.startsWith('#/users')) history.replaceState(null, '', '#/');
  if (READ_ONLY) {
    document.getElementById('user-box').innerHTML = html`<span class="view-only-pill" title="אין אפשרות לשנות נתונים בגרסה זו">👁️ תצוגה בלבד</span>
      <a class="view-only-pill to-main" href="./" title="המערכת הראשית: החתמה, זיכוי ועריכה (דורש כניסה)">✏️ למערכת המלאה</a>`;
    router();
    return;
  }
  document.getElementById('user-box').innerHTML = html`
    <details class="user-menu">
      <summary title="${user.role === 'admin' ? 'מנהל מרכזי' : 'משתמש'}"><span class="who-icon" aria-hidden="true">👤</span> ${user.display_name} ▾</summary>
      <div class="user-menu-list">
        <div class="sub" style="margin:0 0 6px">${user.role === 'admin' ? 'מנהל מרכזי' : 'משתמש'}</div>
        <button id="change-pass">שינוי סיסמה</button>
        <button id="install-menu" data-install hidden>📱 הוספה למסך הבית</button>
        <button id="logout">יציאה</button>
      </div>
    </details>`;
  const menu = document.querySelector('.user-menu');
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) menu.open = false; });
  menu.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { menu.open = false; }));
  document.getElementById('install-menu').addEventListener('click', installApp);
  updateInstallUi();
  document.getElementById('logout').addEventListener('click', async () => {
    await api('/auth/logout', { method: 'POST' });
    currentUser = null;
    history.replaceState(null, '', '#/');
    showAuth();
  });
  document.getElementById('change-pass').addEventListener('click', () => changePasswordDialog(false));
  function changePasswordDialog(first) {
    openModal(html`
      <h2>${first ? 'ברוך הבא! מומלץ להחליף סיסמה' : 'שינוי סיסמה'}</h2>
      ${first ? html`<p class="sub">הסיסמה הנוכחית שלך היא המספר האישי. כדאי לבחור סיסמה אישית (לפחות 8 תווים).</p>` : ''}
      <form id="pass-form" class="stack">
        <label>סיסמה נוכחית<input name="current_password" type="password" required autocomplete="current-password"></label>
        <label>סיסמה חדשה<input name="new_password" type="password" required minlength="8" autocomplete="new-password"></label>
        <div class="actions"><button type="submit">שמירה</button><button type="button" class="secondary" data-close>${first ? 'אחר כך' : 'ביטול'}</button></div>
      </form>`);
    document.getElementById('pass-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/auth/password', { method: 'POST', body: formData(e.target) });
        modal.close(); toast('הסיסמה עודכנה');
        if (currentUser) currentUser.must_change_password = 0;
      } catch (err) { toast(err.message, true); }
    });
  }
  router();
  if (user.must_change_password) setTimeout(() => changePasswordDialog(true), 600);
  if (user.role === 'admin') refreshPendingUsers();
}

/** בקשות הרשמה שממתינות לאישור: תג בתפריט "משתמשים" ובאנר בעמוד הראשי. */
let pendingUsers = 0;
async function refreshPendingUsers() {
  try { pendingUsers = (await api('/auth/status')).pending_registrations ?? 0; } catch { return; }
  const nav = document.getElementById('nav-users');
  if (nav) nav.dataset.badge = pendingUsers || '';
  const banner = document.getElementById('pending-users-banner');
  if (banner) banner.hidden = !pendingUsers, banner.querySelector('b').textContent = pendingUsers === 1 ? 'בקשת הרשמה אחת ממתינה' : `${pendingUsers} בקשות הרשמה ממתינות`;
}

(async function boot() {
  const status = await api('/auth/status');
  if (status.user) onLogin(status.user);
  else showAuth();
})();
