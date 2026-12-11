// העמוד שסמל המחלקה פותח מהקישור של "מלא מחדש": כותב בחופשיות מה המחלקה צריכה.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ST = { give: ['✅ תקבלו', 'give'], later: ['⏸ לא לבינתיים', 'later'] };

/** עמוד פשוט לטלפון, עובד גם בלי JavaScript (טופס POST עם שדה text). */
export function refillHtml(page, { sent = false, paid = false } = {}) {
  let content;
  const PAY = { open: ['⏳ ממתין לתשלום', 'open'], paid: ['✓ שולם – יוצא לקנייה', 'give'], purchased: ['🛒 נקנה', 'give'], delivered: ['📦 הועבר למחלקה', 'give'] };
  // תשלומים בביט: הסמל מסמן כשהחייל העביר, ורק אז הפריט יוצא לקנייה
  const payments = page?.payments?.length ? `<section class="pays"><h2>💳 תשלומים בביט</h2>
      <p class="muted">פריטים שנקנים עבור חיילים. כשהחייל העביר את התשלום – לחצו <b>"התשלום בוצע"</b>, ורק אז הפריט יוצא לקנייה ולהעברה למחלקה.</p>
      <ul class="lines">${page.payments.map((p) => {
        const [t, c] = PAY[p.status] ?? PAY.open;
        return `<li><span>${esc(p.item_name)}${p.quantity > 1 ? ` × ${p.quantity}` : ''}<br><small>${esc(p.soldier_name)}</small><br><b class="amt">${esc(p.amount)} ₪</b></span>
          ${p.status === 'open' ? `<form method="post" class="pay-form"><input type="hidden" name="paid" value="${p.id}"><button type="submit" class="pay-btn">✓ התשלום בוצע</button></form>`
            : `<b class="${c}">${t}</b>`}</li>`;
      }).join('')}</ul></section>` : '';
  const form = (label, button) => `<form method="post">
      <label for="text">${label}</label>
      <textarea id="text" name="text" rows="9" maxlength="4000" required placeholder="למשל:&#10;5 מחסניות&#10;2 שקי שינה&#10;אלונקה&#10;פנס ראש - יוסי כהן"></textarea>
      <p class="hint">🛒 חייל רוצה שנקנה לו פריט שאין במלאי? רשמו את הפריט ואת <b>השם המלא של החייל</b>, למשל: <b>פנס ראש - יוסי כהן</b>. אם צריך לשלם, החייל יקבל הודעה עם הסכום להעברה בביט.</p>
      <button type="submit">${button}</button></form>`;
  if (!page) {
    content = '<h1>הקישור אינו תקף</h1><p>יש לפנות למפל"ג מסייעת.</p>';
  } else {
    const list = page.lines.length ? `<ul class="lines">${page.lines.map((l) => {
      const [t, c] = ST[l.decision] ?? ['⏳ בבדיקה', 'open'];
      return `<li><span>${esc(l.name)}${l.quantity > 1 ? ` × ${l.quantity}` : ''}${l.for_soldier_name ? `<small> · ל${esc(l.for_soldier_name)}</small>` : ''}${l.amount ? `<small> · 💳 ${esc(l.amount)} ₪</small>` : ''}</span><b class="${c}">${t}</b></li>`;
    }).join('')}</ul>` : '';
    if (page.state === 'open') {
      content = `<h1>דבר אליי, מה אתם צריכים? 🔄</h1>
        <p>היי ${esc(page.first_name)}, מלא מחדש ל<b>${esc(page.platoon_name)}</b>. כתבו בחופשיות כל מה שחסר – פריט וכמות, שורה לכל פריט.</p>
        ${form('מה צריך?', 'שליחת הדרישות')}`;
    } else if (page.state === 'answered') {
      content = `${sent ? '<div class="ok">✓ הדרישות התקבלו, תודה!</div>' : '<h1>הדרישות של ' + esc(page.platoon_name) + '</h1>'}
        ${paid ? '<div class="ok">✓ תודה! עדכנו שהתשלום בוצע – הפריט יוצא לקנייה.</div>' : ''}
        <p class="muted">כך סידרנו את מה שכתבת. נעדכן מה תקבלו ומה לא לבינתיים.</p>${list}${payments}
        <details${sent ? '' : ' open'}><summary>שכחת משהו? הוספת דרישות</summary>${form('עוד משהו:', 'הוספה לרשימה')}</details>`;
    } else {
      content = `${paid ? '<div class="ok">✓ תודה! עדכנו שהתשלום בוצע – הפריט יוצא לקנייה.</div>' : ''}<h1>הבקשה נסגרה</h1><p class="muted">${esc(page.platoon_name)} · לבקשה חדשה יש לפנות למפל"ג מסייעת.</p>${list}${payments}`;
    }
  }
  return `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="light only">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Rubik:wght@400;600&display=swap">
<title>מלא מחדש – דבר אליי</title><style>
body{font-family:Rubik,system-ui,Arial,sans-serif;background:#f4f5f0;color:#1f2a1f;margin:0;padding:20px}
main{max-width:480px;margin:0 auto;background:#fff;border:1px solid #d9ddd2;border-radius:10px;padding:20px}
h1{font-size:1.35rem;margin:0 0 8px}label{display:block;font-weight:600;margin:14px 0 6px}
textarea{width:100%;box-sizing:border-box;font:inherit;font-size:1.05rem;padding:10px;border:1px solid #c9cfbf;border-radius:8px;line-height:1.6}
.muted{color:#5d6b5d;font-size:.9rem}
.hint{background:#fff8e1;border:1px solid #f0d27a;border-radius:8px;padding:10px 12px;font-size:.92rem;line-height:1.5;margin:8px 0}
button{width:100%;font:inherit;font-size:1.1rem;padding:14px;border:0;border-radius:8px;background:#4b5d3a;color:#fff;margin-top:12px}
button:disabled{opacity:.6}
.ok{background:#e8f3e3;border:1px solid #9cc28c;border-radius:8px;padding:14px;font-size:1.1rem;font-weight:600;text-align:center;margin-bottom:10px}
.lines{list-style:none;padding:0;margin:12px 0}.lines li{display:flex;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px solid #eceee6}
.lines b{font-size:.85rem;white-space:nowrap;border-radius:999px;padding:2px 10px;background:#f1efe8;color:#6b6450}
.lines b.give{background:#e3efe0;color:#2e6b2e}.lines b.later{background:#ececec;color:#555}
summary{cursor:pointer;font-weight:600;color:#4b5d3a;margin-top:10px}
.pays{margin:18px 0;padding:12px;border:1px solid #c8d9f5;background:#f3f7ff;border-radius:10px}.pays h2{font-size:1.1rem;margin:0 0 6px}
.pays li{align-items:center}.pays b.amt{background:none;padding:0;font-size:1rem;color:#1f2a1f}
.pay-form{margin:0}.pay-btn{width:auto;margin:0;padding:10px 14px;font-size:1rem;white-space:nowrap}
</style></head><body><main><p class="muted">ימ"ח מסייעת – מלא מחדש</p>${content}</main></body></html>`;
}
