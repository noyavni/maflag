// נקודת הכניסה של גרסת ההדגמה: מפעיל SQLite בדפדפן, "שרת" מקומי, ואת הממשק האמיתי (public/app.js).
import './shims/buffer.js';
import initSqlJs from 'sql.js/dist/sql-asm-memory-growth.js';
import { createDemoApi, loadSavedDb, resetDemo, READ_ONLY_ERROR } from './api.js';
import { confirmationHtml } from '../server/confirm-page.js';
import { refillHtml } from '../server/refill-page.js';
import { connectSharedDb, createSync } from './shared.js';
import { connectSupabase } from './supabase-db.js';
import { SUPABASE_CONFIG } from './supabase-config.js';

window.MAFLAG_DEMO = true;

/**
 * האתר העצמאי: אם הטלפון טען עותק ישן מהזיכרון (מטמון), טוענים מחדש את הגרסה העדכנית.
 * כתובת עם ?v=<גרסה> עוקפת את המטמון של הדף עצמו.
 */
async function ensureLatestVersion() {
  if (typeof __SITE__ === 'undefined' || !__SITE__) return;
  try {
    const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    const { version } = await res.json();
    if (!version || version === __VERSION__) return;
    const tried = sessionStorage.getItem('maflag-reload-for');
    if (tried === version) return; // כבר ניסינו פעם אחת – לא נכנסים ללולאה
    sessionStorage.setItem('maflag-reload-for', version);
    location.replace(`${location.pathname}?v=${version}${location.hash}`);
    await new Promise(() => {}); // עוצרים כאן עד שהדף החדש נטען
  } catch { /* בלי רשת או בלי version.json – ממשיכים עם מה שיש */ }
}

(async function start() {
  await ensureLatestVersion();
  globalThis.__SQL = await initSqlJs();
  // בתוך claude.ai: המאגר של ה-artifact. באתר העצמאי: Supabase. אחרת: שמירה מקומית.
  if (window.MAFLAG_PREVIEW) return startPreview(window.MAFLAG_PREVIEW);
  const sharedDb = await connectSharedDb();
  if (sharedDb) return startShared(sharedDb, { confirmLinks: false });
  if (SUPABASE_CONFIG && typeof __SITE__ !== 'undefined' && __SITE__) return startShared(connectSupabase(SUPABASE_CONFIG), { confirmLinks: true });
  // באתר העצמאי (בלי Supabase): גרסה אמיתית שנשמרת במכשיר הזה – בלי סימוני הדגמה, עם שליחה בוואטסאפ
  const site = typeof __SITE__ !== 'undefined' && __SITE__;
  if (site) { window.MAFLAG_DEMO = false; window.MAFLAG_SHARED = true; }
  const options = site ? { shared: true, confirmLinks: false, readOnly: !!window.MAFLAG_READONLY } : {};
  let api;
  try {
    globalThis.__DEMO_DB_BYTES = loadSavedDb();
    api = createDemoApi({ confirmBase: location.href.split('#')[0].replace(/\/$/, ''), ...options });
  } catch (err) {
    console.warn('שמירה קודמת של ההדגמה לא נטענה, מתחילים מחדש', err);
    resetDemo();
    globalThis.__DEMO_DB_BYTES = null;
    api = createDemoApi({ confirmBase: location.href.split('#')[0].replace(/\/$/, ''), ...options });
  }

  // כל בקשה ל-/api נענית מקומית במקום לצאת לרשת.
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (!u.startsWith('/api')) return realFetch(url, opts);
    const [status, data] = api.handle((opts.method || 'GET').toUpperCase(), u.slice(4), opts.body ? JSON.parse(opts.body) : undefined);
    return new Response(status === 204 ? null : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  };

  if (!site) {
    setupBanner();
    setupPhone(api);
  }

  const s = document.createElement('script');
  s.type = 'module';
  s.src = typeof __VERSION__ !== 'undefined' ? `app.js?v=${__VERSION__}` : 'app.js';
  document.body.appendChild(s);
})();

// ---------- תצוגה: המערכת עובדת עם נתוני דוגמה, מחוברת כמנהל או כמשתמש ----------
const PREVIEW_USERS = {
  admin: { username: 'admin', password: 'admin1234', display_name: 'סמל מור צאיירי', label: 'מנהל מרכזי' },
  user: { username: 'user', password: 'user1234', display_name: 'רב"ט נדב פרי', label: 'משתמש' },
};
function startPreview(role) {
  const base = location.href.split('#')[0].replace(/[^/]*$/, '');
  let api;
  try {
    globalThis.__DEMO_DB_BYTES = loadSavedDb();
    api = createDemoApi({ confirmBase: base + 'preview' });
  } catch {
    resetDemo();
    globalThis.__DEMO_DB_BYTES = null;
    api = createDemoApi({ confirmBase: base + 'preview' });
  }
  const call = (method, path, body) => api.handle(method, path, body);
  if (call('GET', '/auth/status')[1].needs_setup) {
    // הפעלה ראשונה: מנהל, משתמש, ומעט פעילות לדוגמה
    call('POST', '/auth/setup', PREVIEW_USERS.admin);
    call('POST', '/users', PREVIEW_USERS.user);
    const platoons = call('GET', '/platoons')[1];
    const items = call('GET', '/items')[1].filter((i) => !i.platoon_id && !i.serialized && i.available > 10);
    for (const [n, p] of platoons.slice(0, 4).entries()) {
      const unit = call('GET', `/platoons/${p.id}`)[1];
      unit.soldiers.slice(0, 3 + n).forEach((s, k) => {
        const lines = items.slice((k + n) % 4, (k + n) % 4 + 2).map((i) => ({ item_id: i.id, quantity: 1 }));
        const r = call('POST', `/soldiers/${s.id}/sign`, { lines });
        if (k % 2 === 0 && r[1]?.message?.confirm_url) api.confirm(r[1].message.confirm_url.split('/c/')[1]);
      });
    }
    call('PUT', `/soldiers/${call('GET', `/platoons/${platoons[2].id}`)[1].soldiers.at(-1).id}`, { role: 'מלאך שומר' });
    call('POST', '/auth/register', { display_name: (() => { const s = call('GET', `/platoons/${platoons[1].id}`)[1].soldiers[4]; return `${s.first_name} ${s.last_name}`; })(), username: 'new.soldier' });
  }
  const me = PREVIEW_USERS[role];
  if (call('GET', '/auth/status')[1].user?.username !== me.username) call('POST', '/auth/login', me);

  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (!u.startsWith('/api')) return realFetch(url, opts);
    const [status, data] = api.handle((opts.method || 'GET').toUpperCase(), u.slice(4), opts.body ? JSON.parse(opts.body) : undefined);
    return new Response(status === 204 ? null : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  };

  const other = role === 'admin' ? 'user' : 'admin';
  const bar = document.createElement('div');
  bar.className = 'demo-bar preview-bar';
  bar.innerHTML = `<span><b>תצוגה: ${me.label}</b> · נתוני דוגמה, לא המערכת האמיתית. הודעות לא נשלחות.
      כניסה: <b dir="ltr">${me.username}</b> / <b dir="ltr">${me.password}</b></span>
    <span class="preview-links">
      <a href="preview-${other}.html">מעבר לתצוגת ${PREVIEW_USERS[other].label}</a>
      <a href="./">למערכת האמיתית</a>
      <button type="button" id="demo-reset">איפוס</button>
    </span>`;
  document.body.prepend(bar);
  const btn = bar.querySelector('#demo-reset');
  btn.addEventListener('click', () => {
    if (btn.dataset.armed) { resetDemo(); localStorage.removeItem(`maflag-preview-session-${other}`); location.hash = ''; location.reload(); return; }
    btn.dataset.armed = '1';
    btn.textContent = 'ללחוץ שוב לאיפוס';
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = 'איפוס'; }, 4000);
  });
  setupPhone(api);
  const s = document.createElement('script');
  s.type = 'module';
  s.src = typeof __VERSION__ !== 'undefined' ? `app.js?v=${__VERSION__}` : 'app.js';
  document.body.appendChild(s);
}

function setupBanner() {
  const bar = document.createElement('div');
  bar.className = 'demo-bar';
  bar.innerHTML = `<span><b>גרסת הדגמה.</b> הנתונים נשמרים רק בדפדפן הזה ולא נשלחות הודעות אמיתיות.
    בפעם הראשונה יוצרים מנהל עם כל שם וסיסמה.</span>
    <button type="button" id="demo-reset">איפוס ההדגמה</button>`;
  document.body.prepend(bar);
  const btn = bar.querySelector('#demo-reset');
  btn.addEventListener('click', () => {
    if (btn.dataset.armed) { resetDemo(); location.hash = ''; location.reload(); return; }
    btn.dataset.armed = '1';
    btn.textContent = 'ללחוץ שוב למחיקת כל הנתונים';
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = 'איפוס ההדגמה'; }, 4000);
  });
}

// "הטלפון של החייל": מציג את אותו עמוד אישור שהשרת מגיש בקישור /c/<token>.
function setupPhone(api) {
  let lastHash = '#/';
  const overlay = document.createElement('div');
  overlay.className = 'phone-overlay';
  overlay.hidden = true;
  overlay.innerHTML = `<div class="phone-side">
      <p>כך החייל רואה את הקישור שקיבל בוואטסאפ, בטלפון שלו.</p>
      <p>אחרי האישור, חזרו למערכת: ליד שם החייל יופיע כוכב צהוב.</p>
      <button type="button" class="phone-back">חזרה למערכת</button>
    </div>
    <div class="phone"><div class="phone-notch"></div><div class="phone-screen"></div></div>`;
  document.body.appendChild(overlay);
  const screen = overlay.querySelector('.phone-screen');
  const shadow = screen.attachShadow({ mode: 'open' });
  overlay.querySelector('.phone-back').addEventListener('click', () => { location.hash = lastHash; });

  function render(sent = false, paid = false, urgent = false, arrived = false) {
    const r = location.hash.match(/^#\/r\/([\w-]+)$/);
    if (r) { // "מלא מחדש": העמוד שסמל המחלקה רואה
      const doc = new DOMParser().parseFromString(refillHtml(api.refillPage(r[1]), { sent, paid, urgent, arrived }), 'text/html');
      const style = doc.querySelector('style').textContent.replace(/\bbody\b/g, ':host > .body');
      shadow.innerHTML = `<style>${style} :host > .body{padding:40px 12px 20px;min-height:100%}</style><div class="body" dir="rtl">${doc.querySelector('main').outerHTML}</div>`;
      shadow.querySelectorAll('form').forEach((f) => f.addEventListener('submit', (e) => {
        e.preventDefault();
        try {
          if (f.arrived) { api.refillArrived(r[1], f.arrived.value); render(false, false, false, true); } // הסמל אישר שהציוד הגיע
          else if (f.paid) { api.refillPaid(r[1], f.paid.value); render(false, true); } // הסמל אישר שהחייל שילם
          else { api.submitRefill(r[1], f.text.value, f.kind?.value); render(true, false, f.kind?.value === 'operational'); }
        } catch (err) { alert(err.message); }
      }));
      const [p1, p2] = overlay.querySelectorAll('.phone-side p');
      p1.textContent = 'כך סמל המחלקה רואה את הקישור שקיבל בוואטסאפ, בטלפון שלו.';
      p2.textContent = 'אחרי השליחה, חזרו למערכת: הדרישות יופיעו מסודרות בעמוד המחלקה.';
      overlay.hidden = false;
      return;
    }
    const [p1, p2] = overlay.querySelectorAll('.phone-side p');
    p1.textContent = 'כך החייל רואה את הקישור שקיבל בוואטסאפ, בטלפון שלו.';
    p2.textContent = 'אחרי האישור, חזרו למערכת: ליד שם החייל יופיע כוכב צהוב.';
    const m = location.hash.match(/^#\/c\/([\w-]+)$/);
    if (!m) {
      lastHash = location.hash || '#/';
      overlay.hidden = true;
      return;
    }
    const token = m[1];
    const doc = new DOMParser().parseFromString(confirmationHtml(api.confirmationPage(token)), 'text/html');
    const style = doc.querySelector('style').textContent.replace(/\bbody\b/g, ':host > .body');
    shadow.innerHTML = `<style>${style} :host > .body{padding:40px 12px 20px;min-height:100%}</style><div class="body" dir="rtl">${doc.querySelector('main').outerHTML}</div>`;
    shadow.querySelector('form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      api.confirm(token);
      render();
    });
    overlay.hidden = false;
  }
  window.addEventListener('hashchange', () => render());
  render();
}

// ---------- מצב משותף: כל המשתמשים עובדים על אותם נתונים ----------
async function startShared(db, { confirmLinks }) {
  // view.html: תצוגה בלבד – קוראים את הנתונים האמיתיים, אף פעם לא כותבים
  const readOnly = !!window.MAFLAG_READONLY;
  window.MAFLAG_DEMO = false;
  window.MAFLAG_SHARED = true;
  const pill = setupSyncPill();
  const sync = createSync(db, { onStatus: pill });
  let api;
  const make = (bytes) => {
    try { globalThis.__DEMO_DB?.db.close(); } catch { /* ignore */ }
    globalThis.__DEMO_DB_BYTES = bytes;
    api = createDemoApi({ confirmBase: location.href.split('#')[0], shared: true, persistLocal: false, confirmLinks, readOnly });
  };
  const exportBytes = () => globalThis.__DEMO_DB.db.export();
  const view = document.getElementById('view');

  try {
    const latest = await sync.loadLatest();
    if (latest) make(latest.bytes);
    else if (readOnly) throw new Error('empty');
    else {
      const existing = await sync.initialize(() => { make(null); return exportBytes(); });
      if (existing) make(existing);
    }
  } catch (err) {
    console.error(err);
    const denied = err?.code === 'invalid_argument';
    view.innerHTML = `<div class="panel"><h2>לא ניתן לטעון את הנתונים</h2><p>${readOnly && err?.message === 'empty' ? 'עדיין אין נתונים במערכת.' : denied
      ? 'אין לך הרשאה לשמור נתונים במערכת. בקשו מבעלי הקישור הרשאת עריכה (Contributor).'
      : 'בדקו את החיבור לאינטרנט ונסו לרענן את הדף.'}</p></div>`;
    return;
  }

  // החייל פתח את קישור האישור שקיבל בוואטסאפ: מציגים רק את עמוד האישור, בלי התחברות
  // סמל המחלקה פתח את הקישור של "מלא מחדש": רק עמוד הדרישות, בלי התחברות
  const refillMatch = location.hash.match(/^#\/r\/([\w-]+)$/);
  if (refillMatch && !readOnly) return refillPublicPage(refillMatch[1], () => api, (token, { text, paid, kind, arrived }) => sync.mutate(make, async () => {
    const result = arrived ? api.refillArrived(token, arrived) : paid ? api.refillPaid(token, paid) : api.submitRefill(token, text, kind);
    return { result, bytes: exportBytes() };
  }));
  const confirmMatch = location.hash.match(/^#\/c\/([\w-]+)$/);
  if (confirmMatch && !readOnly) return soldierConfirmPage(confirmMatch[1], () => api, (token) => sync.mutate(make, async () => {
    const result = api.confirm(token);
    return { result, bytes: exportBytes() };
  }));

  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (!u.startsWith('/api')) return realFetch(url, opts);
    const method = (opts.method || 'GET').toUpperCase();
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    let status, data;
    if (method === 'GET') {
      [status, data] = api.handle(method, u.slice(4), body);
    } else if (readOnly) {
      [status, data] = [403, { error: READ_ONLY_ERROR }];
    } else {
      try {
        [status, data] = await sync.mutate(make, async () => {
          const out = api.handle(method, u.slice(4), body);
          return { result: out, bytes: out[0] < 400 ? exportBytes() : null };
        });
      } catch (err) {
        console.error(err);
        status = 503;
        data = { error: err?.code === 'invalid_argument'
          ? 'אין לך הרשאה לשמור שינויים. בקשו מבעלי הקישור הרשאת עריכה (Contributor).'
          : err?.code === 'quota_exceeded' ? 'מקום האחסון של המערכת התמלא.' : (err?.message || 'השמירה נכשלה, נסו שוב') };
        // הפעולה לא נשמרה במאגר: חוזרים לגרסה המשותפת האחרונה
        try { const l = await sync.loadLatest(); if (l) make(l.bytes); } catch { /* ignore */ }
      }
    }
    return new Response(status === 204 ? null : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  };

  // שינוי של משתמש אחר: מרעננים את המסך (אלא אם המשתמש באמצע מילוי טופס)
  let stale = false;
  const busyUser = () => document.getElementById('modal')?.open
    || (document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName) && document.activeElement.value);
  const refresh = () => {
    if (!stale) return;
    if (busyUser()) return;
    stale = false;
    window.dispatchEvent(new Event('maflag:refresh'));
  };
  setInterval(refresh, 2000);
  sync.watch(async (bytes) => { make(bytes); stale = true; refresh(); });

  const s = document.createElement('script');
  s.type = 'module';
  s.src = typeof __VERSION__ !== 'undefined' ? `app.js?v=${__VERSION__}` : 'app.js';
  document.body.appendChild(s);
}

function setupSyncPill() {
  const el = document.createElement('div');
  el.className = 'sync-pill';
  el.setAttribute('role', 'status');
  document.body.appendChild(el);
  let t;
  return (state) => {
    clearTimeout(t);
    el.dataset.state = state;
    el.textContent = { saving: 'שומר…', saved: 'נשמר ✓', error: 'השמירה נכשלה' }[state] ?? '';
    el.hidden = false;
    if (state === 'saved') t = setTimeout(() => { el.hidden = true; }, 1800);
  };
}

/** עמוד האישור של החייל (כמו /c/<token> בשרת), במסך מלא. */
function soldierConfirmPage(token, getApi, confirm) {
  document.querySelectorAll('link[rel=stylesheet][href^="style.css"], header, .sync-pill').forEach((el) => el.remove());
  const render = () => {
    const doc = new DOMParser().parseFromString(confirmationHtml(getApi().confirmationPage(token)), 'text/html');
    document.title = doc.title;
    document.head.querySelector('style[data-confirm]')?.remove();
    const style = document.createElement('style');
    style.dataset.confirm = '';
    style.textContent = doc.querySelector('style').textContent;
    document.head.appendChild(style);
    document.body.replaceChildren(doc.querySelector('main'));
    document.querySelector('form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      btn.textContent = 'שולח…';
      try { await confirm(token); } catch (err) {
        console.error(err);
        btn.disabled = false;
        btn.textContent = 'לא הצלחנו לשמור, נסו שוב';
        return;
      }
      render();
    });
  };
  render();
}

/** העמוד של סמל המחלקה ב"מלא מחדש" (כמו /r/<token> בשרת), במסך מלא. */
function refillPublicPage(token, getApi, submit) {
  document.querySelectorAll('link[rel=stylesheet][href^="style.css"], header, .sync-pill').forEach((el) => el.remove());
  const render = (sent = false, error = '', paid = false, urgent = false, arrived = false) => {
    const doc = new DOMParser().parseFromString(refillHtml(getApi().refillPage(token), { sent, paid, urgent, arrived }), 'text/html');
    document.title = doc.title;
    document.head.querySelector('style[data-confirm]')?.remove();
    const style = document.createElement('style');
    style.dataset.confirm = '';
    style.textContent = doc.querySelector('style').textContent;
    document.head.appendChild(style);
    document.body.replaceChildren(doc.querySelector('main'));
    if (error) document.querySelector('main h1, main .ok')?.insertAdjacentHTML('afterend', `<p style="color:#b3261e">${error.replace(/</g, '&lt;')}</p>`);
    // כל טופס בעמוד: דרישות (text) או "החייל שילם" (paid)
    document.querySelectorAll('form').forEach((f) => f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = f.querySelector('button');
      const paid = f.paid?.value;
      const arrived = f.arrived?.value;
      const text = f.text?.value;
      const kind = f.kind?.value;
      btn.disabled = true;
      btn.textContent = 'שולח…';
      try { await submit(token, arrived ? { arrived } : paid ? { paid } : { text, kind }); } catch (err) {
        console.error(err);
        btn.disabled = false;
        btn.textContent = 'לא הצלחנו לשמור, נסו שוב';
        if (err?.status && err.message) { render(false, err.message); if (text) document.querySelector('textarea').value = text; }
        return;
      }
      if (arrived) return render(false, '', false, false, true);
      render(!paid, '', !!paid, !paid && kind === 'operational');
    }));
  };
  render();
}
