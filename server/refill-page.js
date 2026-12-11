// העמוד שסמל המחלקה פותח מהקישור של "מלא מחדש": כותב בחופשיות מה המחלקה צריכה.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ST = { give: ['✅ תקבלו', 'give'], later: ['⏸ לא לבינתיים', 'later'] };

/** עמוד פשוט לטלפון, עובד גם בלי JavaScript (טופס POST עם שדה text). */
const PAY_ST = { open: '⏳ ממתין לתשלום', paid: '✓ שולם – נקנה בקרוב', purchased: '🛒 נקנה', delivered: '📦 הועבר למחלקה' };
const shekel = (n) => `${Number.isInteger(Number(n)) ? Number(n) : Number(n).toFixed(2)} ₪`;

/** תשלומים בביט: הסמל מאשר כאן שהחייל שילם – רק אחרי זה הפריט נקנה ומועבר למחלקה. */
function paymentsBlock(payments) {
  if (!payments?.length) return '';
  const open = payments.filter((p) => p.status === 'open');
  return `<section class="pays"><h2>💳 תשלומים בביט</h2>
    ${open.length ? '<p class="muted">כשחייל העביר את התשלום – לחצו "שילם". רק אחרי האישור שלכם נקנה את הפריט ונעביר אותו למחלקה.</p>' : ''}
    <ul class="lines">${payments.map((p) => `<li class="pay ${p.status}"><span><b>${esc(p.soldier_name)}</b><small> · ${esc(p.item_name)}${p.quantity > 1 ? ` × ${p.quantity}` : ''} · ${esc(shekel(p.amount))}</small></span>
      ${p.status === 'open' ? `<form method="post" class="paid-form"><input type="hidden" name="paid" value="${p.id}"><button type="submit" class="small">✓ שילם</button></form>`
        : `<b class="${p.status}">${PAY_ST[p.status]}</b>`}</li>`).join('')}</ul></section>`;
}

/** "בדרך אליך": ציוד שיצא למחלקה – הסמל מאשר שהגיע (כמו חייל שמאשר חתימה). */
function shipmentsBlock(shipments = []) {
  if (!shipments.length) return '';
  const when = (t) => new Date(String(t).replace(' ', 'T') + 'Z')
    .toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const items = (s) => `<ul class="lines">${s.lines.map((l) => `<li><span>${esc(l.name)}${l.quantity > 1 ? ` × ${l.quantity}` : ''}${l.for_soldier_name ? `<small> · ל${esc(l.for_soldier_name)}</small>` : ''}</span></li>`).join('')}</ul>`;
  return [...shipments].reverse().map((s) => (s.received_at
    ? `<section class="ship done"><h2>✓ הציוד הגיע</h2><p class="muted">יצא ב-${esc(when(s.created_at))} · אישרת הגעה ב-${esc(when(s.received_at))}</p>
        <details><summary>מה הגיע (${s.lines.length})</summary>${items(s)}</details></section>`
    : `<section class="ship"><h2>🚚 בדרך אליך</h2><p>הציוד יצא אליכם ב-${esc(when(s.created_at))}:</p>${items(s)}
        <form method="post"><input type="hidden" name="arrived" value="${s.id}"><button type="submit">✓ הציוד הגיע – אישור</button></form>
        <p class="hint">לחצו רק כשהציוד אצלכם.</p></section>`)).join('');
}

export function refillHtml(page, { sent = false, paid = false, urgent = false, arrived = false } = {}) {
  let content;
  // מבצעי / לוגיסטי: לוגיסטי עד 16:00 בכל יום, מבצעי בכל שעה (והמחסן מקבל התראה מיידית)
  const kindPick = () => `<fieldset class="kind"><legend>סוג הדרישה</legend>
      <label class="k op"><input type="radio" name="kind" value="operational" required><span>🔴 <b>מבצעי</b><small>בכל שעה · נשלח למנהל המרכזי</small></span></label>
      <label class="k lo${page?.logistic_open === false ? ' closed' : ''}"><input type="radio" name="kind" value="logistic" required${page?.logistic_open === false ? ' disabled' : ''}><span>📦 <b>לוגיסטי</b><small>${page?.logistic_open === false ? 'נעול אחרי 16:00 · נפתח שוב מחר' : 'עד 16:00 היום'}</small></span></label>
    </fieldset>
    ${page?.logistic_open === false ? '<p class="late">⏰ אחרי 16:00 אי אפשר לדרוש פריטים לוגיסטיים – אפשר שוב מחר עד 16:00. דרישה מבצעית אפשר לשלוח בכל שעה.</p>' : ''}`;
  const form = (label, button) => `<form method="post">
      ${kindPick()}
      <label for="text">${label}</label>
      <textarea id="text" name="text" rows="9" maxlength="4000" required placeholder="למשל:&#10;5 מחסניות&#10;2 שקי שינה&#10;אלונקה&#10;פנס ראש - יוסי כהן"></textarea>
      <p class="hint">🛒 חייל רוצה שנקנה לו פריט שאין במלאי? רשמו את הפריט ואת <b>השם המלא של החייל</b>, למשל: <b>פנס ראש - יוסי כהן</b>. אם צריך לשלם, החייל יקבל הודעה עם הסכום להעברה בביט.</p>
      <button type="submit">${button}</button></form>`;
  if (!page) {
    content = '<h1>הקישור אינו תקף</h1><p>יש לפנות למפל"ג מסייעת.</p>';
  } else {
    const list = page.lines.length ? `<ul class="lines">${page.lines.map((l) => {
      const [t, c] = l.ship === 'received' ? ['✓ הגיע', 'give'] : l.ship === 'shipped' ? ['🚚 בדרך', 'give'] : ST[l.decision] ?? ['⏳ בבדיקה', 'open'];
      return `<li><span>${l.kind === 'operational' ? '🔴 ' : ''}${esc(l.name)}${l.quantity > 1 ? ` × ${l.quantity}` : ''}${l.for_soldier_name ? `<small> · ל${esc(l.for_soldier_name)}</small>` : ''}${l.amount ? `<small> · 💳 ${esc(l.amount)} ₪</small>` : ''}</span><b class="${c}">${t}</b></li>`;
    }).join('')}</ul>` : '';
    if (page.state === 'open') {
      content = `<h1>דבר אליי, מה אתם צריכים? 🔄</h1>
        <p>היי ${esc(page.first_name)}, מלא מחדש ל<b>${esc(page.platoon_name)}</b>. כתבו בחופשיות כל מה שחסר – פריט וכמות, שורה לכל פריט.</p>
        ${form('מה צריך?', 'שליחת הדרישות')}`;
    } else if (page.state === 'answered') {
      content = `${sent ? '<div class="ok">✓ הדרישות התקבלו, תודה!</div>' : '<h1>הדרישות של ' + esc(page.platoon_name) + '</h1>'}
        <p class="muted">כך סידרנו את מה שכתבת. נעדכן מה תקבלו ומה לא לבינתיים.</p>${list}${paymentsBlock(page.payments)}
        <details${sent ? '' : ' open'}><summary>שכחת משהו? הוספת דרישות</summary>${form('עוד משהו:', 'הוספה לרשימה')}</details>`;
    } else {
      content = `<h1>הבקשה נסגרה</h1><p class="muted">${esc(page.platoon_name)} · לבקשה חדשה יש לפנות למפל"ג מסייעת.</p>${list}${paymentsBlock(page.payments)}`;
    }
    // דרישה מבצעית: מיד אחרי השליחה – כפתור לשליחה בוואטסאפ למנהל המרכזי
    if (urgent && page.urgent) content = `<div class="urgent"><b>🔴 דרישה מבצעית – עוד צעד אחד</b>
        <p>לחצו כדי לשלוח את הדרישה למנהל המרכזי בוואטסאפ, כדי שלא תתפספס.</p>
        <a class="wa" href="${esc(page.urgent.url)}" target="_blank" rel="noopener">📣 שליחה למנהל המרכזי בוואטסאפ</a></div>${content}`;
    // משלוחים: בראש העמוד, כדי שהסמל יראה מיד מה בדרך ויאשר
    content = shipmentsBlock(page.shipments) + content;
    if (arrived) content = `<div class="ok">✓ תודה! עודכן במערכת שהציוד הגיע.</div>${content}`;
    if (paid) content = `<div class="ok">✓ תודה! עודכן שהתשלום התקבל – נקנה את הפריט ונעביר למחלקה.</div>${content}`;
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
h2{font-size:1.1rem;margin:18px 0 6px}
fieldset.kind{border:0;padding:0;margin:10px 0 0;display:grid;grid-template-columns:1fr 1fr;gap:8px}fieldset.kind legend{font-weight:600;margin-bottom:6px;padding:0}
.k{margin:0;font-weight:400;cursor:pointer;position:relative}.k input{position:absolute;opacity:0}
.k span{display:flex;flex-direction:column;gap:2px;border:2px solid #d9ddd2;border-radius:10px;padding:10px;text-align:center;height:100%;box-sizing:border-box}
.k small{color:#5d6b5d;font-size:.8rem}.k.op input:checked+span{border-color:#c62828;background:#fdecea}.k.lo input:checked+span{border-color:#4b5d3a;background:#eef1e8}
.k input:focus-visible+span{outline:2px solid #1f4a73}.k.closed span{opacity:.5;cursor:not-allowed}
.urgent{background:#fdecea;border:2px solid #b3261e;border-radius:10px;padding:12px;margin:0 0 14px}.urgent b{color:#b3261e;font-size:1.05rem}.urgent p{margin:6px 0 10px}
.urgent .wa{display:block;text-align:center;background:#25d366;color:#fff;font-weight:600;padding:12px;border-radius:8px;text-decoration:none;font-size:1.05rem}
.ship{border:2px solid #4b5d3a;background:#f2f6ec;border-radius:10px;padding:12px;margin:0 0 14px}.ship h2{font-size:1.15rem;margin:0 0 6px}.ship p{margin:4px 0}
.ship.done{border:1px solid #cfe0c6;background:#f8fbf5}.ship.done h2{color:#2e6b2e;font-size:1rem}.ship form{margin-top:10px}
.late{background:#fff4e0;border:1px solid #e6a23c;border-radius:8px;padding:8px 10px;font-size:.9rem;margin:8px 0 0}.pays{border-top:1px solid #e3e6da;margin-top:16px}
.lines li.pay{align-items:center}.paid-form{margin:0;flex:none}.paid-form button{width:auto;margin:0;padding:8px 16px;font-size:.95rem;background:#2e7d32}
.lines b.paid,.lines b.purchased{background:#e5ecf3;color:#2f4f6b}.lines b.delivered{background:#e3efe0;color:#2e6b2e}
</style></head><body><main><p class="muted">ימ"ח מסייעת – מלא מחדש</p>${content}</main></body></html>`;
}
