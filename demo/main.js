// נקודת הכניסה של גרסת ההדגמה: מפעיל SQLite בדפדפן, "שרת" מקומי, ואת הממשק האמיתי (public/app.js).
import './shims/buffer.js';
import initSqlJs from 'sql.js/dist/sql-asm-memory-growth.js';
import { createDemoApi, loadSavedDb, resetDemo } from './api.js';
import { confirmationHtml } from '../server/confirm-page.js';

window.MAFLAG_DEMO = true;

(async function start() {
  globalThis.__SQL = await initSqlJs();
  let api;
  try {
    globalThis.__DEMO_DB_BYTES = loadSavedDb();
    api = createDemoApi({ confirmBase: location.href.split('#')[0].replace(/\/$/, '') });
  } catch (err) {
    console.warn('שמירה קודמת של ההדגמה לא נטענה, מתחילים מחדש', err);
    resetDemo();
    globalThis.__DEMO_DB_BYTES = null;
    api = createDemoApi({ confirmBase: location.href.split('#')[0].replace(/\/$/, '') });
  }

  // כל בקשה ל-/api נענית מקומית במקום לצאת לרשת.
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (!u.startsWith('/api')) return realFetch(url, opts);
    const [status, data] = api.handle((opts.method || 'GET').toUpperCase(), u.slice(4), opts.body ? JSON.parse(opts.body) : undefined);
    return new Response(status === 204 ? null : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  };

  setupBanner();
  setupPhone(api);

  const s = document.createElement('script');
  s.type = 'module';
  s.src = 'app.js';
  document.body.appendChild(s);
})();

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

  function render() {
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
  window.addEventListener('hashchange', render);
  render();
}
