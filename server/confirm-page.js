// עמוד האישור שהחייל פותח מהקישור שבהודעה.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtIsrael = (s) => new Date(s.replace(' ', 'T') + 'Z').toLocaleString('he-IL', {
  timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

/** עמוד פשוט לטלפון, ללא JavaScript, שבו החייל מאשר את רשימת הציוד. */
export function confirmationHtml(page) {
  let content;
  if (!page) {
    content = '<h1>הקישור אינו תקף</h1><p>יש לפנות למפל"ג מסייעת.</p>';
  } else {
    const s = page.soldier;
    const list = page.equipment.length
      ? `<ul>${page.equipment.map((e) => `<li>${esc(e.item_name)}${e.serial ? ` <span class="ltr">(צ' ${esc(e.serial)})</span>` : ''}${e.quantity > 1 ? ` × ${e.quantity}` : ''}</li>`).join('')}</ul>`
      : '<p>אין ציוד בחתימתך כעת.</p>';
    const head = `<h1>שלום ${esc(s.first_name)} ${esc(s.last_name)}</h1>${s.personal_number ? `<p class="muted">מ.א. ${esc(s.personal_number)}</p>` : ''}`;
    if (page.state === 'confirmed') {
      content = `${head}<div class="ok">★ אישרת את קבלת הציוד<br><small>${esc(fmtIsrael(page.confirmed_at))}</small></div><h2>הציוד שבחתימתך</h2>${list}`;
    } else if (page.state === 'superseded') {
      content = `${head}<p class="warn">נשלחה אליך הודעה חדשה יותר. יש לאשר דרך הקישור שבהודעה האחרונה.</p>`;
    } else {
      content = `${head}<h2>הציוד שבחתימתך</h2>${list}
        <form method="post"><button type="submit">אני מאשר/ת שקיבלתי את הציוד</button></form>
        <p class="muted">במקרה של אי-התאמה אין לאשר, ויש לפנות למפל"ג מסייעת.</p>`;
    }
  }
  return `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="light only">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Rubik:wght@400;600&display=swap">
<title>אישור קבלת ציוד</title><style>
body{font-family:Rubik,system-ui,Arial,sans-serif;background:#f4f5f0;color:#1f2a1f;margin:0;padding:20px}
main{max-width:480px;margin:0 auto;background:#fff;border:1px solid #d9ddd2;border-radius:10px;padding:20px}
h1{font-size:1.3rem;margin:0 0 4px}h2{font-size:1.05rem;margin:18px 0 8px}ul{padding-inline-start:20px;line-height:1.8}
.muted{color:#5d6b5d;font-size:.9rem}.ltr{direction:ltr;unicode-bidi:isolate}
button{width:100%;font:inherit;font-size:1.1rem;padding:14px;border:0;border-radius:8px;background:#4b5d3a;color:#fff;margin-top:12px}
.ok{background:#fff6cc;border:1px solid #e8c547;border-radius:8px;padding:14px;font-size:1.1rem;font-weight:600;text-align:center;margin-top:14px}
.warn{background:#efe8da;padding:12px;border-radius:8px}
</style></head><body><main><p class="muted">ימ"ח מסייעת – אישור קבלת ציוד</p>${content}</main></body></html>`;
}
