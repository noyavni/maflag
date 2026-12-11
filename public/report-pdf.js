// דו"ח ציוד של מחלקה כקובץ PDF, נבנה כולו בדפדפן בלי ספריות חיצוניות.
// כל עמוד מצויר על canvas (שתומך בעברית ובכיוון ימין-לשמאל), ונשמר בקובץ PDF כתמונה.

const W = 1240, H = 1754;            // A4 ב-150dpi
const M = 70;                        // שוליים
const RIGHT = W - M, LEFT = M, CONTENT_W = W - 2 * M;
const TOP = 210, BOTTOM = H - 90;    // אזור התוכן (מתחת לכותרת העמוד, מעל מספר העמוד)
const FONT = 'Rubik, "Segoe UI", Arial, sans-serif';
const C = {
  ink: '#1f2a1f', muted: '#5d6b5d', line: '#d9ddd2', olive: '#4b5d3a', oliveLight: '#eef1e8',
  gold: '#c9a227', goldLight: '#fff6cc', head: '#f4f5f0', warn: '#8a5a00',
};
const GUARDIAN_ROLE = 'מלאך שומר';
// כנפי מלאך עם הילה (כמו בממשק)
const WINGS = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 40" width="128" height="80">
  <ellipse cx="32" cy="7" rx="9" ry="3" fill="none" stroke="#c9a227" stroke-width="2"/>
  <g fill="#fff8e1" stroke="#c9a227" stroke-width="1.6" stroke-linejoin="round">
    <path d="M30 16 C22 8 10 8 2 14 C8 15 11 17 12 19 C6 19 4 22 3 25 C9 24 12 25 13 27 C9 28 8 31 8 34 C16 31 26 27 30 20 Z"/>
    <path d="M34 16 C42 8 54 8 62 14 C56 15 53 17 52 19 C58 19 60 22 61 25 C55 24 52 25 51 27 C55 28 56 31 56 34 C48 31 38 27 34 20 Z"/>
  </g></svg>`);

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** PDF מינימלי: עמוד לכל תמונת JPEG. */
function buildPdf(jpegs) {
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let length = 0;
  const push = (chunk) => { const b = typeof chunk === 'string' ? enc.encode(chunk) : chunk; parts.push(b); length += b.length; };
  const obj = (n, body) => { offsets[n] = length; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };
  const pw = 595.28, ph = 841.89;
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const pageIds = jpegs.map((_, k) => 3 + k * 3);
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${jpegs.length} >>`));
  jpegs.forEach((jpg, k) => {
    const page = 3 + k * 3, content = page + 1, image = page + 2;
    obj(page, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${image} 0 R >> >> /Contents ${content} 0 R >>`));
    const stream = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    obj(content, () => push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`));
    obj(image, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${jpg.width} /Height ${jpg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.bytes.length} >>\nstream\n`);
      push(jpg.bytes);
      push('\nendstream');
    });
  });
  const count = 3 + jpegs.length * 3;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}

const toJpeg = (canvas) => new Promise((resolve) => canvas.toBlob(async (blob) => {
  resolve({ bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height });
}, 'image/jpeg', 0.9));

/**
 * בונה את הדו"ח. report: מ-/platoons/:id/report.
 * opts: { user, logoUrl, fmtDate(utc), nowText, unitTitle }
 */
export async function platoonReportPdf(report, opts) {
  try { await Promise.all([document.fonts.load(`24px ${FONT}`), document.fonts.load(`bold 24px ${FONT}`)]); } catch { /* גופן ברירת מחדל */ }
  const [logo, wings] = await Promise.all([loadImage(opts.logoUrl), loadImage(WINGS)]);
  const pages = [];
  let ctx, y;

  const font = (size, weight = 'normal') => { ctx.font = `${weight} ${size}px ${FONT}`; };
  const text = (s, x, yy, { size = 22, weight = 'normal', color = C.ink, align = 'right', maxWidth } = {}) => {
    font(size, weight);
    ctx.fillStyle = color;
    ctx.textAlign = align;
    let str = String(s ?? '');
    if (maxWidth && ctx.measureText(str).width > maxWidth) {
      while (str.length > 1 && ctx.measureText(str + '…').width > maxWidth) str = str.slice(0, -1);
      str += '…';
    }
    ctx.fillText(str, x, yy);
  };
  const rect = (x, yy, w, h, fill, stroke) => {
    if (fill) { ctx.fillStyle = fill; ctx.fillRect(x, yy, w, h); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.strokeRect(x + 0.5, yy + 0.5, w - 1, h - 1); }
  };
  /** פסקה עם גלישת שורות; מחזירה את הגובה. */
  const wrapLines = (s, maxWidth, size) => {
    font(size);
    const lines = [];
    let line = '';
    for (const word of String(s).split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width > maxWidth && line) { lines.push(line); line = word; } else line = next;
    }
    if (line) lines.push(line);
    return lines;
  };

  function newPage() {
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    ctx = canvas.getContext('2d');
    ctx.direction = 'rtl';
    ctx.textBaseline = 'alphabetic';
    rect(0, 0, W, H, '#fff');
    // כותרת העמוד
    const first = pages.length === 0;
    const logoSize = first ? 130 : 84;
    if (logo) ctx.drawImage(logo, RIGHT - logoSize, M - 20, logoSize, logoSize);
    const tx = RIGHT - logoSize - 24;
    text(opts.unitTitle, tx, M + (first ? 18 : 10), { size: first ? 24 : 20, color: C.muted });
    text(`דו"ח ציוד – ${report.name}`, tx, M + (first ? 66 : 48), { size: first ? 44 : 30, weight: 'bold' });
    if (first) text(`הופק ${opts.nowText}${opts.user ? ` ע"י ${opts.user}` : ''}`, tx, M + 104, { size: 20, color: C.muted });
    ctx.fillStyle = C.gold;
    ctx.fillRect(LEFT, first ? 205 : 170, CONTENT_W, 4);
    pages.push(canvas);
    y = first ? 250 : 210;
  }
  const ensure = (h) => { if (y + h > BOTTOM) { newPage(); return true; } return false; };

  function sectionTitle(title, sub) {
    ensure(110);
    y += 10;
    text(title, RIGHT, y + 30, { size: 30, weight: 'bold', color: C.olive });
    if (sub) text(sub, RIGHT, y + 64, { size: 19, color: C.muted, maxWidth: CONTENT_W });
    y += sub ? 84 : 52;
  }

  /** טבלה עם כותרת שחוזרת בכל עמוד. cols: [{ title, w, align, get }] (מימין לשמאל). */
  function table(cols, rows, { rowH = 44, onNewPage } = {}) {
    const totalW = cols.reduce((n, c) => n + c.w, 0);
    const scale = CONTENT_W / totalW;
    const xs = [];
    let x = RIGHT;
    for (const c of cols) { xs.push(x); x -= c.w * scale; }
    const cell = (c, k, value, yy, opt) => {
      const w = c.w * scale;
      const pad = 12;
      const ax = c.align === 'center' ? xs[k] - w / 2 : xs[k] - pad;
      text(value, ax, yy, { align: c.align === 'center' ? 'center' : 'right', maxWidth: w - 2 * pad, ...opt });
    };
    const header = () => {
      rect(LEFT, y, CONTENT_W, rowH, C.head, C.line);
      cols.forEach((c, k) => cell(c, k, c.title, y + rowH - 14, { size: 19, weight: 'bold', color: C.muted }));
      y += rowH;
    };
    header();
    rows.forEach((r, i) => {
      if (ensure(rowH)) { onNewPage?.(); header(); }
      rect(LEFT, y, CONTENT_W, rowH, i % 2 ? '#fbfbf8' : '#fff');
      ctx.fillStyle = C.line; ctx.fillRect(LEFT, y + rowH - 1, CONTENT_W, 1);
      cols.forEach((c, k) => cell(c, k, c.get(r, i), y + rowH - 14, { size: 21, ...(c.style?.(r) ?? {}) }));
      y += rowH;
    });
  }

  // ---------- עמוד ראשון: סיכום ----------
  newPage();
  // ציוד מחלקתי: רק פריטים שחלק מהם בחתימה
  const unitGear = report.equipment.filter((i) => i.assigned > 0);
  const counted = report.soldiers.filter((s) => s.role !== GUARDIAN_ROLE);
  const guardians = report.soldiers.filter((s) => s.role === GUARDIAN_ROLE);
  const withGear = report.soldiers.filter((s) => s.equipment.length);
  const signedUnits = withGear.reduce((n, s) => n + s.equipment.reduce((m, e) => m + e.quantity, 0), 0);
  const pending = withGear.filter((s) => s.confirm_status === 'pending').length;
  const stats = [
    ['חיילים במצבה', counted.length],
    ['חיילים עם ציוד', withGear.length],
    ['פריטים בחתימה', signedUnits],
    ['ציוד מחלקתי בחתימה', unitGear.length],
    ['ממתינים לאישור', pending],
  ];
  const boxW = (CONTENT_W - 4 * 16) / 5;
  stats.forEach(([label, n], k) => {
    const x = RIGHT - (k + 1) * boxW - k * 16;
    rect(x, y, boxW, 110, C.oliveLight, C.line);
    text(n, x + boxW / 2, y + 58, { size: 40, weight: 'bold', color: C.olive, align: 'center' });
    text(label, x + boxW / 2, y + 94, { size: 19, color: C.muted, align: 'center' });
  });
  y += 140;
  if (report.wear_count) { // מונה בלאי קטן בלבד – בלי פירוט ובלי סימון חיילים
    text(`🔧 בלאי ממתין להחלפה מהמחלקה: ${report.wear_count} פריטים`, RIGHT, y - 6, { size: 19, color: '#6b5233' });
    y += 30;
  }

  // ---------- ציוד מחלקתי ----------
  sectionTitle(`ציוד מחלקתי – ${report.name}`, 'ציוד ששייך למחלקה ונחתם על חיילי המחלקה.');
  if (unitGear.length) {
    table([
      { title: 'פריט', w: 34, get: (i) => i.name },
      { title: 'קטגוריה', w: 18, get: (i) => i.category },
      { title: 'ניהול', w: 13, get: (i) => (i.serialized ? 'לפי מס\' צ\'' : 'כמותי') },
      { title: 'סה"כ', w: 10, align: 'center', get: (i) => i.total },
      { title: 'בחתימה', w: 11, align: 'center', get: (i) => i.assigned },
      { title: 'זמין', w: 10, align: 'center', get: (i) => i.available,
        style: (i) => (i.available <= 0 ? { color: '#b3261e', weight: 'bold' } : {}) },
    ], unitGear);
    y += 20;
  } else {
    text('אין ציוד מחלקתי בחתימה.', RIGHT, y + 26, { color: C.muted });
    y += 50;
  }

  // ---------- ציוד בחתימת החיילים ----------
  sectionTitle('ציוד בחתימת החיילים', `${withGear.length} חיילים עם ציוד בחתימה, לפי סדר החיילים במחלקה.`);
  const statusOf = (s) => (s.confirm_status === 'confirmed' ? { t: `★ אישר ${opts.fmtDate(s.confirmed_at).replace(/[, ].*$/, '')}`, c: '#8a6d0f' }
    : s.confirm_status === 'pending' ? { t: '⏳ ממתין לאישור החייל', c: C.warn } : { t: '', c: C.muted });
  if (!withGear.length) {
    text('אין ציוד בחתימת חיילי המחלקה.', RIGHT, y + 26, { color: C.muted });
    y += 50;
  }
  withGear.forEach((s, n) => {
    const barH = 56, rowH = 42;
    const blockH = barH + 44 + s.equipment.length * rowH + 24;
    // חייל שלם באותו עמוד, אם הוא נכנס בעמוד אחד
    if (y + Math.min(blockH, barH + 44 + 3 * rowH) > BOTTOM || (blockH <= BOTTOM - TOP && y + blockH > BOTTOM)) newPage();
    const bar = (cont) => {
      rect(LEFT, y, CONTENT_W, barH, C.oliveLight);
      ctx.fillStyle = C.olive; ctx.fillRect(RIGHT - 6, y, 6, barH);
      const name = `${n + 1}. ${s.first_name} ${s.last_name}${cont ? ' (המשך)' : ''}`;
      text(name, RIGHT - 20, y + 38, { size: 25, weight: 'bold' });
      font(25, 'bold');
      const nameW = ctx.measureText(name).width;
      const details = [s.personal_number ? `מ.א. ${s.personal_number}` : null, s.role || null].filter(Boolean).join(' · ');
      text(details, RIGHT - 40 - nameW, y + 37, { size: 20, color: C.muted, maxWidth: CONTENT_W - nameW - 360 });
      const st = statusOf(s);
      text(st.t, LEFT + 16, y + 37, { size: 19, color: st.c, align: 'left' });
      y += barH;
    };
    bar(false);
    const total = s.equipment.reduce((m, e) => m + e.quantity, 0);
    table([
      { title: '#', w: 5, align: 'center', get: (e, i) => i + 1 },
      { title: 'פריט', w: 36, get: (e) => e.item_name },
      { title: 'קטגוריה', w: 18, get: (e) => e.category },
      { title: 'מס\' צ\'', w: 16, align: 'center', get: (e) => e.serial ?? '—' },
      { title: 'כמות', w: 8, align: 'center', get: (e) => e.quantity },
      { title: 'נחתם', w: 17, align: 'center', get: (e) => opts.fmtDate(e.signed_at).replace(/[, ].*$/, '') },
    ], s.equipment, { rowH, onNewPage: () => bar(true) });
    text(`סה"כ ${total} פריטים`, LEFT + 12, y + 28, { size: 19, color: C.muted, align: 'left' });
    y += 50;
  });

  // ---------- אובדן ציוד (היסטוריה מלאה, גם מה שזוכה ונגרע מהמלאי) ----------
  const losses = (report.losses ?? []);
  if (losses.length) {
    sectionTitle('🚫 אובדן ציוד', `${losses.length} דיווחים · ${losses.reduce((n, l) => n + l.quantity, 0)} פריטים`);
    const ST = { held: 'בחתימת החייל', written_off: 'זוכה – נגרע מהמלאי' };
    table([
      { title: 'חייל', w: 22, get: (l) => l.soldier_name, style: () => ({ weight: 'bold', color: '#b3261e' }) },
      { title: 'פריט', w: 20, get: (l) => l.item_name },
      { title: "מס' צ'", w: 12, get: (l) => l.serial ?? '—' },
      { title: 'כמות', w: 7, align: 'center', get: (l) => l.quantity },
      { title: 'תאריך', w: 13, get: (l) => opts.fmtDate(l.lost_at).replace(/[, ].*$/, '') },
      { title: 'מצב', w: 16, get: (l) => ST[l.status] ?? '' },
      { title: 'הערה', w: 16, get: (l) => l.note ?? '' },
    ], losses);
    y += 20;
  }

  // ---------- חיילים בלי ציוד ומלאכים שומרים ----------
  const noGear = counted.filter((s) => !s.equipment.length);
  if (noGear.length) {
    sectionTitle('חיילים ללא ציוד בחתימה', `${noGear.length} חיילים`);
    for (const line of wrapLines(noGear.map((s) => `${s.first_name} ${s.last_name}`).join(' · '), CONTENT_W, 22)) {
      ensure(36);
      text(line, RIGHT, y + 26, { size: 22 });
      y += 36;
    }
    y += 16;
  }
  if (guardians.length) {
    ensure(120);
    y += 10;
    rect(LEFT, y, CONTENT_W, 90, C.goldLight, C.gold);
    if (wings) ctx.drawImage(wings, RIGHT - 24 - 64, y + 12, 64, 40);
    text(`מלאכים שומרים של ${report.name}`, RIGHT - 24 - 76, y + 38, { size: 24, weight: 'bold', color: '#8a6d0f' });
    text(guardians.map((s) => `${s.first_name} ${s.last_name}`).join(' · '), RIGHT - 24, y + 72, { size: 22, maxWidth: CONTENT_W - 48 });
    y += 120;
  }

  // ---------- חתימה ----------
  ensure(140);
  y += 40;
  text('חתימת האחראי: ______________________', RIGHT, y + 30, { size: 22 });
  text('תאריך: ______________', LEFT + 330, y + 30, { size: 22 });

  // ---------- מספרי עמודים ----------
  pages.forEach((canvas, k) => {
    ctx = canvas.getContext('2d');
    ctx.direction = 'rtl';
    ctx.fillStyle = C.line; ctx.fillRect(LEFT, H - 70, CONTENT_W, 1);
    text(`עמוד ${k + 1} מתוך ${pages.length}`, LEFT, H - 40, { size: 18, color: C.muted, align: 'left' });
    text(`${opts.unitTitle} · דו"ח ציוד ${report.name}`, RIGHT, H - 40, { size: 18, color: C.muted });
  });

  const jpegs = [];
  for (const canvas of pages) jpegs.push(await toJpeg(canvas));
  return buildPdf(jpegs);
}

/**
 * דו"ח PDF על פריט אחד שאבד: פרטי הפריט, פרטי החייל המלאים, המחלקה והמפקד שלה.
 * data: מ-/losses/:id/report. opts: { user, logoUrl, fmtDate(utc), nowText, unitTitle }
 */
export async function lossReportPdf(data, opts) {
  try { await Promise.all([document.fonts.load(`24px ${FONT}`), document.fonts.load(`bold 24px ${FONT}`)]); } catch { /* גופן ברירת מחדל */ }
  const logo = await loadImage(opts.logoUrl);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.direction = 'rtl';
  const RED = '#b3261e';
  const text = (s, x, yy, { size = 22, weight = 'normal', color = C.ink, align = 'right', maxWidth } = {}) => {
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    let str = String(s ?? '');
    if (maxWidth && ctx.measureText(str).width > maxWidth) {
      while (str.length > 1 && ctx.measureText(str + '…').width > maxWidth) str = str.slice(0, -1);
      str += '…';
    }
    ctx.fillText(str, x, yy);
  };
  const rect = (x, yy, w, h, fill, stroke) => {
    if (fill) { ctx.fillStyle = fill; ctx.fillRect(x, yy, w, h); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.strokeRect(x + 0.5, yy + 0.5, w - 1, h - 1); }
  };
  rect(0, 0, W, H, '#fff');

  // כותרת
  if (logo) ctx.drawImage(logo, RIGHT - 130, M - 20, 130, 130);
  const tx = RIGHT - 154;
  text(opts.unitTitle, tx, M + 18, { size: 24, color: C.muted });
  text('🚫 דו"ח אובדן ציוד', tx, M + 66, { size: 44, weight: 'bold', color: RED });
  text(`הופק ${opts.nowText}${opts.user ? ` ע"י ${opts.user}` : ''}`, tx, M + 104, { size: 20, color: C.muted });
  ctx.fillStyle = RED; ctx.fillRect(LEFT, 205, CONTENT_W, 4);
  let y = 245;

  /** קופסת פרטים: כותרת ושורות "תווית: ערך" בשתי עמודות. */
  const box = (title, rows, { accent = C.olive, bg = C.oliveLight } = {}) => {
    const list = rows.filter(([, v]) => v !== null && v !== undefined && v !== '');
    const perCol = Math.ceil(list.length / 2);
    const h = 70 + perCol * 46 + 10;
    rect(LEFT, y, CONTENT_W, h, '#fff', C.line);
    rect(LEFT, y, CONTENT_W, 56, bg);
    ctx.fillStyle = accent; ctx.fillRect(RIGHT - 8, y, 8, h);
    text(title, RIGHT - 28, y + 39, { size: 28, weight: 'bold', color: accent });
    const colW = CONTENT_W / 2;
    list.forEach(([label, value], k) => {
      const col = k < perCol ? 0 : 1;
      const row = k % perCol;
      const x = RIGHT - 28 - col * colW;
      const yy = y + 100 + row * 46;
      text(`${label}:`, x, yy, { size: 21, color: C.muted });
      text(value, x - 190, yy, { size: 23, weight: 'bold', maxWidth: colW - 230 });
    });
    y += h + 28;
  };

  const l = data.loss;
  const s = data.soldier;
  const c = data.commander;
  const fmtPhone = (p) => (p ? String(p).replace(/^(\d{3})(\d{7})$/, '$1-$2') : '');
  const STATUS = { held: 'בחתימת החייל', written_off: 'זוכה – נגרע מהמלאי', received: 'התקבל – חזר למלאי', found: 'נמצא – הסימון בוטל' };

  box('פרטי הפריט שאבד', [
    ['פריט', l.item_name],
    ['קטגוריה', data.item?.category],
    ['מספר סידורי', l.serial || (data.item?.serialized ? '—' : 'פריט כמותי')],
    ['כמות', l.quantity],
    ['תאריך האובדן', opts.fmtDate(l.lost_at)],
    ['דווח ע"י', l.reported_by],
    ['מצב', STATUS[l.status]],
    ['נשפט', l.judged ? `כן${l.judged_at ? ` (${opts.fmtDate(l.judged_at).replace(/[, ].*$/, '')})` : ''}` : 'לא'],
    ['התקבל', l.received ? `כן (${opts.fmtDate(l.received_at).replace(/[, ].*$/, '')})` : 'לא'],
    ['זוכה', l.returned_at ? opts.fmtDate(l.returned_at) : null],
  ], { accent: RED, bg: '#fde8e8' });

  if (l.note) {
    rect(LEFT, y, CONTENT_W, 90, '#fffaf0', C.line);
    text('הערה / מה קרה:', RIGHT - 28, y + 36, { size: 21, color: C.muted });
    text(l.note, RIGHT - 28, y + 72, { size: 23, maxWidth: CONTENT_W - 56 });
    y += 118;
  }

  box('פרטי החייל', [
    ['שם מלא', s.name],
    ['מספר אישי', s.personal_number || '—'],
    ['תעודת זהות', s.id_number || null],
    ['טלפון', fmtPhone(s.phone) || '—'],
    ['תפקיד', s.role || '—'],
    ['מחלקה', s.platoon_name || '—'],
    ['במערכת', s.exists ? null : 'החייל נמחק מהמערכת (פרטים מיום הדיווח)'],
  ]);

  box(`המחלקה: ${data.platoon?.name ?? s.platoon_name ?? '—'}`, [
    ['מפקד המחלקה', c ? `${c.first_name} ${c.last_name}` : 'לא הוגדר'],
    ['מספר אישי', c?.personal_number || (c ? '—' : null)],
    ['טלפון', c ? fmtPhone(c.phone) || '—' : null],
    ['תפקיד', c?.role || null],
  ]);

  if (l.reminder) {
    rect(LEFT, y, CONTENT_W, 76, '#fff4e0', '#e6a23c');
    text(`📞 תזכורת: ${l.reminder}`, RIGHT - 28, y + 48, { size: 25, weight: 'bold', color: C.warn, maxWidth: CONTENT_W - 56 });
    y += 104;
  }

  // חתימות
  y = Math.max(y + 30, H - 300);
  const mid = RIGHT - CONTENT_W / 2 - 20;
  text('חתימת החייל: ________________', RIGHT, y, { size: 22 });
  text('חתימת מפקד המחלקה: ____________', mid, y, { size: 22 });
  text('חתימת האחראי: _______________', RIGHT, y + 70, { size: 22 });
  text('תאריך: _________________', mid, y + 70, { size: 22 });

  ctx.fillStyle = C.line; ctx.fillRect(LEFT, H - 70, CONTENT_W, 1);
  text(`${opts.unitTitle} · דו"ח אובדן ציוד מס' ${l.id}`, RIGHT, H - 40, { size: 18, color: C.muted });
  return buildPdf([await toJpeg(canvas)]);
}

/**
 * דו"ח PDF של הבלאי הממתין להחלפה: סיכום לפי פריט ורשימה מפורטת – לשליחה לגדוד.
 * data: { items, summary } מ-/wear. opts: { user, logoUrl, fmtDate(utc), nowText, unitTitle }
 */
export async function wearReportPdf(data, opts) {
  try { await Promise.all([document.fonts.load(`24px ${FONT}`), document.fonts.load(`bold 24px ${FONT}`)]); } catch { /* גופן ברירת מחדל */ }
  const logo = await loadImage(opts.logoUrl);
  const BROWN = '#6b5233', BROWN_LIGHT = '#f3ece1';
  const pages = [];
  let ctx, y;
  const text = (s, x, yy, { size = 22, weight = 'normal', color = C.ink, align = 'right', maxWidth } = {}) => {
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    let str = String(s ?? '');
    if (maxWidth && ctx.measureText(str).width > maxWidth) {
      while (str.length > 1 && ctx.measureText(str + '…').width > maxWidth) str = str.slice(0, -1);
      str += '…';
    }
    ctx.fillText(str, x, yy);
  };
  const rect = (x, yy, w, h, fill, stroke) => {
    if (fill) { ctx.fillStyle = fill; ctx.fillRect(x, yy, w, h); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.strokeRect(x + 0.5, yy + 0.5, w - 1, h - 1); }
  };
  const newPage = () => {
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    ctx = canvas.getContext('2d');
    ctx.direction = 'rtl';
    rect(0, 0, W, H, '#fff');
    const first = pages.length === 0;
    const logoSize = first ? 130 : 84;
    if (logo) ctx.drawImage(logo, RIGHT - logoSize, M - 20, logoSize, logoSize);
    const tx = RIGHT - logoSize - 24;
    text(opts.unitTitle, tx, M + (first ? 18 : 10), { size: first ? 24 : 20, color: C.muted });
    text('🔧 בלאי ממתין להחלפה', tx, M + (first ? 66 : 48), { size: first ? 44 : 30, weight: 'bold', color: BROWN });
    if (first) text(`הופק ${opts.nowText}${opts.user ? ` ע"י ${opts.user}` : ''}`, tx, M + 104, { size: 20, color: C.muted });
    ctx.fillStyle = BROWN; ctx.fillRect(LEFT, first ? 205 : 170, CONTENT_W, 4);
    pages.push(canvas);
    y = first ? 250 : 210;
  };
  const ensure = (h) => { if (y + h > BOTTOM) { newPage(); return true; } return false; };
  const table = (cols, rows, rowH = 44) => {
    const scale = CONTENT_W / cols.reduce((n, c) => n + c.w, 0);
    const xs = [];
    let x = RIGHT;
    for (const c of cols) { xs.push(x); x -= c.w * scale; }
    const cell = (c, k, value, yy, opt) => {
      const w = c.w * scale;
      const ax = c.align === 'center' ? xs[k] - w / 2 : xs[k] - 12;
      text(value, ax, yy, { align: c.align === 'center' ? 'center' : 'right', maxWidth: w - 24, ...opt });
    };
    const header = () => {
      rect(LEFT, y, CONTENT_W, rowH, BROWN_LIGHT, C.line);
      cols.forEach((c, k) => cell(c, k, c.title, y + rowH - 14, { size: 19, weight: 'bold', color: BROWN }));
      y += rowH;
    };
    header();
    rows.forEach((r, i) => {
      if (ensure(rowH)) header();
      rect(LEFT, y, CONTENT_W, rowH, i % 2 ? '#fbfaf7' : '#fff');
      ctx.fillStyle = C.line; ctx.fillRect(LEFT, y + rowH - 1, CONTENT_W, 1);
      cols.forEach((c, k) => cell(c, k, c.get(r, i), y + rowH - 14, { size: 21, ...(c.style?.(r) ?? {}) }));
      y += rowH;
    });
  };
  const day = (s) => (s ? opts.fmtDate(s).replace(/[, ].*$/, '') : '');

  newPage();
  const items = data.items ?? [];
  const total = items.reduce((n, w) => n + w.quantity, 0);
  text(`סה"כ ${total} פריטים ממתינים להחלפה (${items.length} רשומות)`, RIGHT, y + 26, { size: 24, weight: 'bold' });
  y += 56;

  text('סיכום לפי פריט', RIGHT, y + 30, { size: 30, weight: 'bold', color: BROWN });
  y += 52;
  if (data.summary?.length) {
    table([
      { title: 'פריט', w: 34, get: (r) => r.item_name, style: () => ({ weight: 'bold' }) },
      { title: 'קטגוריה', w: 18, get: (r) => r.category ?? '' },
      { title: 'כמות', w: 10, align: 'center', get: (r) => r.quantity },
      { title: "מספרים סידוריים", w: 38, get: (r) => r.serials ?? '—' },
    ], data.summary);
  } else text('אין בלאי ממתין 👍', RIGHT, y + 26, { color: C.muted });
  y += 40;

  if (items.length) {
    ensure(120);
    text('פירוט', RIGHT, y + 30, { size: 30, weight: 'bold', color: BROWN });
    y += 52;
    const ST = { pending: 'ממתין', sent: 'נשלח להחלפה' };
    table([
      { title: '#', w: 5, align: 'center', get: (w, i) => i + 1 },
      { title: 'פריט', w: 22, get: (w) => w.item_name },
      { title: "מס' צ'", w: 12, align: 'center', get: (w) => w.serial ?? '—' },
      { title: 'כמות', w: 7, align: 'center', get: (w) => w.quantity },
      { title: 'מקור', w: 22, get: (w) => (w.source === 'return' ? `זיכוי · ${w.soldier_name ?? ''}` : 'סימון במחסן') },
      { title: 'דווח', w: 12, align: 'center', get: (w) => day(w.reported_at) },
      { title: 'מצב', w: 12, get: (w) => ST[w.status] ?? '' },
      { title: 'הערה', w: 14, get: (w) => w.note ?? '' },
    ], items);
  }

  ensure(140);
  y += 60;
  text('חתימת האחראי: ______________________', RIGHT, y + 30, { size: 22 });
  text('תאריך: ______________', LEFT + 330, y + 30, { size: 22 });

  pages.forEach((canvas, k) => {
    ctx = canvas.getContext('2d');
    ctx.direction = 'rtl';
    ctx.fillStyle = C.line; ctx.fillRect(LEFT, H - 70, CONTENT_W, 1);
    text(`עמוד ${k + 1} מתוך ${pages.length}`, LEFT, H - 40, { size: 18, color: C.muted, align: 'left' });
    text(`${opts.unitTitle} · בלאי ממתין להחלפה`, RIGHT, H - 40, { size: 18, color: C.muted });
  });
  const jpegs = [];
  for (const canvas of pages) jpegs.push(await toJpeg(canvas));
  return buildPdf(jpegs);
}

/**
 * דו"ח "מלא מחדש" של מחלקה: סיכום, סיכום לפי פריט, ופירוט כל בקשה – מה ביקשו, מה הוחלט, מה יצא ומה הסמל אישר שהגיע.
 * data: { platoon_name, refills } (כמו בעמוד המחלקה). opts: כמו בשאר הדו"חות.
 */
export async function refillReportPdf(data, opts) {
  try { await Promise.all([document.fonts.load(`24px ${FONT}`), document.fonts.load(`bold 24px ${FONT}`)]); } catch { /* גופן ברירת מחדל */ }
  const logo = await loadImage(opts.logoUrl);
  const BLUE = '#1f4a73', BLUE_LIGHT = '#e8f0f8', GREEN = '#2e6b2e', GREEN_LIGHT = '#dff0d8', YELLOW = '#7a5c00', YELLOW_LIGHT = '#fff7d1';
  const pages = [];
  let ctx, y;
  const text = (s, x, yy, { size = 22, weight = 'normal', color = C.ink, align = 'right', maxWidth } = {}) => {
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    let str = String(s ?? '');
    if (maxWidth && ctx.measureText(str).width > maxWidth) {
      while (str.length > 1 && ctx.measureText(str + '…').width > maxWidth) str = str.slice(0, -1);
      str += '…';
    }
    ctx.fillText(str, x, yy);
  };
  const rect = (x, yy, w, h, fill, stroke) => {
    if (fill) { ctx.fillStyle = fill; ctx.fillRect(x, yy, w, h); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.strokeRect(x + 0.5, yy + 0.5, w - 1, h - 1); }
  };
  const title = `🔄 מלא מחדש – ${data.platoon_name}`;
  const newPage = () => {
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    ctx = canvas.getContext('2d');
    ctx.direction = 'rtl';
    rect(0, 0, W, H, '#fff');
    const first = pages.length === 0;
    const logoSize = first ? 130 : 84;
    if (logo) ctx.drawImage(logo, RIGHT - logoSize, M - 20, logoSize, logoSize);
    const tx = RIGHT - logoSize - 24;
    text(opts.unitTitle, tx, M + (first ? 18 : 10), { size: first ? 24 : 20, color: C.muted });
    text(title, tx, M + (first ? 66 : 48), { size: first ? 44 : 30, weight: 'bold', color: BLUE });
    if (first) text(`הופק ${opts.nowText}${opts.user ? ` ע"י ${opts.user}` : ''}`, tx, M + 104, { size: 20, color: C.muted });
    ctx.fillStyle = BLUE; ctx.fillRect(LEFT, first ? 205 : 170, CONTENT_W, 4);
    pages.push(canvas);
    y = first ? 250 : 210;
  };
  const ensure = (h) => { if (y + h > BOTTOM) { newPage(); return true; } return false; };
  const table = (cols, rows, { rowH = 42, fill } = {}) => {
    const scale = CONTENT_W / cols.reduce((n, c) => n + c.w, 0);
    const xs = [];
    let x = RIGHT;
    for (const c of cols) { xs.push(x); x -= c.w * scale; }
    const cell = (c, k, value, yy, opt) => {
      const w = c.w * scale;
      const ax = c.align === 'center' ? xs[k] - w / 2 : xs[k] - 12;
      text(value, ax, yy, { align: c.align === 'center' ? 'center' : 'right', maxWidth: w - 24, ...opt });
    };
    const header = () => {
      rect(LEFT, y, CONTENT_W, rowH, BLUE_LIGHT, C.line);
      cols.forEach((c, k) => cell(c, k, c.title, y + rowH - 13, { size: 18, weight: 'bold', color: BLUE }));
      y += rowH;
    };
    header();
    rows.forEach((r, i) => {
      if (ensure(rowH)) header();
      rect(LEFT, y, CONTENT_W, rowH, fill?.(r) ?? (i % 2 ? '#fbfaf7' : '#fff'));
      ctx.fillStyle = C.line; ctx.fillRect(LEFT, y + rowH - 1, CONTENT_W, 1);
      cols.forEach((c, k) => cell(c, k, c.get(r, i), y + rowH - 13, { size: 20, ...(c.style?.(r) ?? {}) }));
      y += rowH;
    });
  };
  const when = (s) => (s ? opts.fmtDate(s).slice(0, -3) : '—');
  const refills = data.refills ?? [];
  const supply = (r) => {
    const ships = r.shipments ?? [];
    if (!ships.length) return null;
    const shipped = r.lines.filter((l) => l.shipment_id).length;
    if (shipped < r.lines.length) return 'partial';
    return ships.every((s) => s.received_at) ? 'full' : 'transit';
  };
  const SUP = { full: ['✓ סופק במלואו – הסמל אישר', GREEN, GREEN_LIGHT], partial: ['⚠ סופק חלקית', YELLOW, YELLOW_LIGHT], transit: ['🚚 בדרך – ממתין לאישור הסמל', C.warn, '#fff4e0'] };
  const STATUS = { waiting: 'ממתין שהסמל ימלא', answered: 'התקבלו דרישות', closed: 'טופל ונסגר', cancelled: 'בוטל' };
  const lineState = (r, l) => {
    const s = l.shipment_id ? r.shipments.find((x) => x.id === l.shipment_id) : null;
    if (s) return s.received_at ? ['✓ הגיע', GREEN] : ['🚚 בדרך', C.warn];
    if (l.decision === 'give') return [l.payment && !l.payment.purchased_at ? 'יקבל · ממתין לקנייה' : 'יקבל · טרם יצא', C.ink];
    if (l.decision === 'later') return ['⏸ לא לבינתיים', C.muted];
    return ['⏳ טרם הוחלט', C.muted];
  };

  newPage();
  // סיכום
  const allLines = refills.flatMap((r) => r.lines.map((l) => ({ r, l })));
  const n = (f) => allLines.filter(f).length;
  const sups = refills.map(supply);
  const stats = [
    ['בקשות', refills.length], ['פריטים שהתבקשו', allLines.length],
    ['✓ יקבלו', n(({ l }) => l.decision === 'give')], ['⏸ לא לבינתיים', n(({ l }) => l.decision === 'later')],
    ['🚚 יצאו למחלקה', n(({ l }) => l.shipment_id)], ['✓ הגיעו (אישור הסמל)', n(({ r, l }) => l.shipment_id && r.shipments.find((s) => s.id === l.shipment_id)?.received_at)],
    ['בקשות שסופקו במלואן', sups.filter((s) => s === 'full').length], ['בקשות שסופקו חלקית', sups.filter((s) => s === 'partial').length],
  ];
  const boxW = (CONTENT_W - 3 * 16) / 4, boxH = 92;
  stats.forEach(([label, value], i) => {
    const col = i % 4, row = Math.floor(i / 4);
    const x = RIGHT - (col + 1) * boxW - col * 16, yy = y + row * (boxH + 14);
    rect(x, yy, boxW, boxH, i === 6 ? GREEN_LIGHT : i === 7 ? YELLOW_LIGHT : C.head, C.line);
    text(value, x + boxW - 18, yy + 46, { size: 34, weight: 'bold', color: i === 6 ? GREEN : i === 7 ? YELLOW : BLUE });
    text(label, x + boxW - 18, yy + 78, { size: 18, color: C.muted, maxWidth: boxW - 30 });
  });
  y += 2 * (boxH + 14) + 30;

  if (!refills.length) {
    text('עדיין לא נשלחו בקשות "מלא מחדש" למחלקה.', RIGHT, y + 26, { color: C.muted });
  } else {
    // סיכום לפי פריט
    text('סיכום לפי פריט', RIGHT, y + 30, { size: 30, weight: 'bold', color: BLUE });
    y += 52;
    const byItem = new Map();
    for (const { r, l } of allLines) {
      const k = l.name;
      const e = byItem.get(k) ?? { name: k, asked: 0, give: 0, later: 0, shipped: 0, arrived: 0 };
      e.asked += l.quantity;
      if (l.decision === 'give') e.give += l.quantity;
      if (l.decision === 'later') e.later += l.quantity;
      if (l.shipment_id) {
        e.shipped += l.quantity;
        if (r.shipments.find((s) => s.id === l.shipment_id)?.received_at) e.arrived += l.quantity;
      }
      byItem.set(k, e);
    }
    table([
      { title: 'פריט', w: 36, get: (e) => e.name, style: () => ({ weight: 'bold' }) },
      { title: 'התבקש', w: 12, align: 'center', get: (e) => e.asked },
      { title: 'יקבלו', w: 12, align: 'center', get: (e) => e.give || '—' },
      { title: 'לא לבינתיים', w: 14, align: 'center', get: (e) => e.later || '—' },
      { title: 'יצא', w: 12, align: 'center', get: (e) => e.shipped || '—' },
      { title: 'הגיע', w: 12, align: 'center', get: (e) => e.arrived || '—', style: (e) => (e.arrived ? { color: GREEN, weight: 'bold' } : {}) },
    ], [...byItem.values()].sort((a, b) => b.asked - a.asked || a.name.localeCompare(b.name, 'he')));
    y += 40;

    // פירוט כל בקשה
    ensure(160);
    text('פירוט הבקשות', RIGHT, y + 30, { size: 30, weight: 'bold', color: BLUE });
    y += 56;
    for (const r of refills) {
      ensure(200);
      const sup = supply(r);
      const [supText, supColor, supFill] = SUP[sup] ?? [STATUS[r.status], C.ink, C.head];
      rect(LEFT, y, CONTENT_W, 92, supFill, C.line);
      ctx.fillStyle = supColor; ctx.fillRect(RIGHT - 6, y, 6, 92);
      text(`נשלחה ${when(r.created_at)} · ל${r.soldier_name ?? '—'}${r.created_by_name ? ` · ע"י ${r.created_by_name}` : ''}`, RIGHT - 20, y + 36, { size: 22, weight: 'bold', maxWidth: CONTENT_W - 360 });
      text(`${r.kind === 'operational' ? '🔴 מבצעי' : r.kind === 'logistic' ? '📦 לוגיסטי' : ''}${r.answered_at ? ` · הסמל מילא ${when(r.answered_at)}${r.answered_by_name ? ` (הוזן ע"י ${r.answered_by_name})` : ''}` : ' · טרם מולא'}`,
        RIGHT - 20, y + 72, { size: 19, color: C.muted, maxWidth: CONTENT_W - 360 });
      text(supText, LEFT + 20, y + 36, { size: 20, weight: 'bold', color: supColor, align: 'left' });
      text(STATUS[r.status], LEFT + 20, y + 72, { size: 18, color: C.muted, align: 'left' });
      y += 104;
      if (r.lines.length) {
        table([
          { title: 'פריט', w: 30, get: (l) => l.name, style: () => ({ weight: 'bold' }) },
          { title: 'כמות', w: 8, align: 'center', get: (l) => l.quantity },
          { title: 'עבור', w: 18, get: (l) => l.for_soldier_name ?? 'המחלקה' },
          { title: 'תשלום', w: 12, align: 'center', get: (l) => (l.payment ? `${Number(l.payment.amount)} ₪` : '—') },
          { title: 'מצב', w: 32, get: (l) => lineState(r, l)[0], style: (l) => ({ color: lineState(r, l)[1], weight: 'bold' }) },
        ], r.lines, { rowH: 40 });
      }
      for (const s of r.shipments ?? []) {
        ensure(34);
        text(`🚚 יצא ${when(s.created_at)}${s.created_by_name ? ` ע"י ${s.created_by_name}` : ''} – ${s.received_at ? `✓ הסמל אישר הגעה ${when(s.received_at)}` : 'ממתין לאישור הסמל'}`,
          RIGHT - 12, y + 28, { size: 18, color: s.received_at ? GREEN : C.warn, maxWidth: CONTENT_W - 24 });
        y += 34;
      }
      y += 26;
    }
  }

  pages.forEach((canvas, k) => {
    ctx = canvas.getContext('2d');
    ctx.direction = 'rtl';
    ctx.fillStyle = C.line; ctx.fillRect(LEFT, H - 70, CONTENT_W, 1);
    text(`עמוד ${k + 1} מתוך ${pages.length}`, LEFT, H - 40, { size: 18, color: C.muted, align: 'left' });
    text(`${opts.unitTitle} · מלא מחדש – ${data.platoon_name}`, RIGHT, H - 40, { size: 18, color: C.muted });
  });
  const jpegs = [];
  for (const canvas of pages) jpegs.push(await toJpeg(canvas));
  return buildPdf(jpegs);
}
