// בונה את גרסת ההדגמה לתיקייה demo-dist: index.html, app.js, style.css, demo.js
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'demo-dist');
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
  logLevel: 'warning',
});

fs.copyFileSync(path.join(root, 'public/app.js'), path.join(out, 'app.js'));
fs.copyFileSync(path.join(root, 'public/art.js'), path.join(out, 'art.js'));
fs.copyFileSync(path.join(root, 'public/calendar.js'), path.join(out, 'calendar.js'));
for (const f of ['logo.png', 'icon-192.png', 'apple-touch-icon.png']) fs.copyFileSync(path.join(root, 'public', f), path.join(out, f));
fs.writeFileSync(path.join(out, 'style.css'),
  fs.readFileSync(path.join(root, 'public/style.css'), 'utf8') + '\n' + fs.readFileSync(path.join(root, 'demo/demo.css'), 'utf8'));

let html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
html = html
  .replace(/\s*<link rel="manifest"[^>]*>/, '')
  .replace('<title>ימ"ח מסייעת</title>', '<title>ימ"ח מסייעת – הדגמה</title>')
  .replace('<main id="view"></main>', '<main id="view"><div class="panel">טוען את ההדגמה…</div></main>')
  .replace('<script src="app.js" type="module"></script>', '<script src="demo.js"></script>');
fs.writeFileSync(path.join(out, 'index.html'), html);
for (const f of fs.readdirSync(out)) console.log(f, fs.statSync(path.join(out, f)).size);
