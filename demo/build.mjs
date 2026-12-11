// בונה את גרסת ההדגמה לתיקייה demo-dist: index.html, app.js, style.css, demo.js
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// --site: אתר עצמאי (site-dist) עם Supabase; בלי – הגרסה ל-claude.ai (demo-dist), בלי Supabase
const site = process.argv.includes('--site');
// גרסה לפי תוכן הקבצים: כל עדכון מגיע לטלפון מיד, בלי להיתקע בזיכרון המטמון של הדפדפן
const VERSION = crypto.createHash('sha1')
  .update(['public/app.js', 'public/art.js', 'public/calendar.js', 'public/sender.js', 'public/roster.js', 'public/report-pdf.js', 'public/style.css', 'demo/demo.css', 'demo/main.js', 'demo/api.js', 'demo/shared.js', 'demo/supabase-config.js', 'server/store.js', 'server/db.js', 'server/validate.js', 'server/confirm-page.js', 'server/refill-page.js', 'server/refill.js', 'server/notify.js', 'server/auth.js']
    .map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n'))
  .digest('hex').slice(0, 10);
const out = path.join(root, site ? 'site-dist' : 'demo-dist');
const noSupabase = {
  name: 'no-supabase',
  setup(b) {
    b.onResolve({ filter: /supabase-db\.js$/ }, () => ({ path: 'supabase-stub', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const connectSupabase = () => null;' }));
  },
};
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);

await build({
  entryPoints: [path.join(root, 'demo/main.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  outfile: path.join(out, 'demo.js'),
  external: ['fs', 'path', 'crypto'],
  alias: {
    'node:sqlite': path.join(root, 'demo/shims/sqlite.js'),
    'node:crypto': path.join(root, 'demo/shims/crypto.js'),
    'node:fs': path.join(root, 'demo/shims/empty.js'),
    'node:path': path.join(root, 'demo/shims/empty.js'),
  },
  plugins: site ? [] : [noSupabase],
  define: { __SITE__: String(site), __VERSION__: JSON.stringify(VERSION) },
  logLevel: 'warning',
});

fs.writeFileSync(path.join(out, 'app.js'), fs.readFileSync(path.join(root, 'public/app.js'), 'utf8')
  .replace("from './art.js'", `from './art.js?v=${VERSION}'`).replace("from './calendar.js'", `from './calendar.js?v=${VERSION}'`).replace("from './sender.js'", `from './sender.js?v=${VERSION}'`).replace("from './roster.js'", `from './roster.js?v=${VERSION}'`).replace("import('./report-pdf.js')", `import('./report-pdf.js?v=${VERSION}')`));
fs.copyFileSync(path.join(root, 'public/art.js'), path.join(out, 'art.js'));
fs.copyFileSync(path.join(root, 'public/calendar.js'), path.join(out, 'calendar.js'));
fs.copyFileSync(path.join(root, 'public/sender.js'), path.join(out, 'sender.js'));
fs.copyFileSync(path.join(root, 'public/roster.js'), path.join(out, 'roster.js'));
fs.copyFileSync(path.join(root, 'public/report-pdf.js'), path.join(out, 'report-pdf.js'));
for (const f of ['logo.png', 'icon-192.png', 'apple-touch-icon.png', ...(site ? ['icon-512.png', 'manifest.webmanifest'] : [])]) fs.copyFileSync(path.join(root, 'public', f), path.join(out, f));
fs.writeFileSync(path.join(out, 'style.css'),
  fs.readFileSync(path.join(root, 'public/style.css'), 'utf8') + '\n' + fs.readFileSync(path.join(root, 'demo/demo.css'), 'utf8'));

let html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
if (!site) html = html.replace(/\s*<link rel="manifest"[^>]*>/, '');
html = html
  .replace('<main id="view"></main>', '<main id="view"><div class="panel">טוען…</div></main>')
  .replace('<link rel="stylesheet" href="style.css">', `<link rel="stylesheet" href="style.css?v=${VERSION}">`)
  .replace('<script src="app.js" type="module"></script>', `<script src="demo.js?v=${VERSION}"></script>`);
fs.writeFileSync(path.join(out, 'index.html'), html);
if (site) fs.writeFileSync(path.join(out, 'version.json'), JSON.stringify({ version: VERSION }));
// תצוגות: המערכת עובדת עם נתוני דוגמה, מחוברת כמנהל או כמשתמש (preview-admin.html, preview-user.html)
if (site) for (const role of ['admin', 'user']) {
  fs.writeFileSync(path.join(out, `preview-${role}.html`), html
    .replace(/\s*<link rel="manifest"[^>]*>/, '')
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta name="robots" content="noindex">`)
    .replace(`<script src="demo.js?v=${VERSION}"></script>`, `<script>window.MAFLAG_PREVIEW = '${role}';</script>\n  <script src="demo.js?v=${VERSION}"></script>`));
}
// תצוגה בלבד: הנתונים האמיתיים, בלי שום אפשרות עריכה (view.html)
if (site) fs.writeFileSync(path.join(out, 'view.html'), html
  .replace(/\s*<link rel="manifest"[^>]*>/, '')
  .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta name="robots" content="noindex">`)
  .replace('<title>ימ"ח מסייעת</title>', '<title>ימ"ח מסייעת · תצוגה בלבד</title>')
  .replace(`<script src="demo.js?v=${VERSION}"></script>`, `<script>window.MAFLAG_READONLY = true;</script>\n  <script src="demo.js?v=${VERSION}"></script>`));
for (const f of fs.readdirSync(out)) console.log(f, fs.statSync(path.join(out, f)).size);
