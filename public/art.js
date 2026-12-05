// סמלי יחידה: תג (פאץ') בצורת מגן בצבע ייחודי לכל יחידה, עם איור לבן-זהב בהקשר של היחידה.
const L = '#f4ecd6'; // קו בהיר
const G = '#e3b448'; // זהב
const S = (c = L, w = 3.2) => `fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"`;
const F = (c = L) => `fill="${c}"`;

const UNITS = {
  // חפ"ק: מכשיר קשר שדה ששולח גלי שידור
  'חפ"ק': { color: '#1f3b63', body: (D) => `
    <path ${S(G, 3)} d="M84 34 q8 8 0 16 M91 28 q14 14 0 28 M36 34 q-8 8 0 16 M29 28 q-14 14 0 28"/>
    <path ${S(L, 3.5)} d="M68 46 L76 22"/>
    <circle ${F(G)} cx="76" cy="21" r="3"/>
    <rect fill="${D}" ${S(L, 3)} x="38" y="45" width="44" height="36" rx="5"/>
    <rect ${F(G)} x="44" y="51" width="18" height="10" rx="1.5"/>
    <circle ${S(L, 2.6)} cx="72" cy="56" r="5"/>
    <path ${S(L, 2.6)} d="M45 69 H75 M45 75 H60 M64 75 H75"/>` },

  // מפל"ג: אוהל פיקוד, דגל מתנופף וכוכבים
  'מפל"ג': { color: '#4a5a24', body: (D) => `
    <path ${S(L, 3)} d="M82 88 V24"/>
    <path ${F(G)} d="M82 24 Q90 20 98 26 Q92 30 98 36 Q90 32 82 36 Z"/>
    <path fill="${D}" ${S(L, 3.2)} d="M24 88 L52 46 L80 88 Z"/>
    <path ${F(L)} d="M52 60 L44 88 H60 Z" opacity=".9"/>
    <path ${S(L, 2.4)} d="M52 46 L46 39 M52 46 L58 39"/>
    ${star(34, 30, 4, G)}${star(46, 24, 2.6, L)}` },

  // רחפנים: רחפן במבט מלמעלה עם מדחפים מסתובבים ומצלמה
  'רחפנים': { color: '#145a66', body: (D) => `
    <path ${S(L, 4)} d="M52 52 L36 36 M68 52 L84 36 M52 66 L36 82 M68 66 L84 82"/>
    ${[[36, 36], [84, 36], [36, 82], [84, 82]].map(([x, y]) => `
      <circle ${S(G, 2)} stroke-dasharray="4 5" cx="${x}" cy="${y}" r="13"/>
      <path ${S(L, 3)} d="M${x - 10} ${y - 3} L${x + 10} ${y + 3}"/>
      <circle ${F(L)} cx="${x}" cy="${y}" r="3.2"/>`).join('')}
    <rect fill="${D}" ${S(L, 3)} x="48" y="48" width="24" height="22" rx="7"/>
    <circle ${F(G)} cx="60" cy="59" r="5"/><circle fill="${D}" cx="60" cy="59" r="2"/>` },

  // פת"ן (לשעבר האמרים): האמר עם עמדת מקלע, בתנועה
  'פת"ן': { color: '#6e5326', body: (D) => `
    <g transform="translate(60 62) scale(.8) translate(-60 -62)">
    <path ${S(G, 2.6)} opacity=".85" d="M10 64 H22 M6 72 H20 M12 80 H24"/>
    <path ${S(L, 3)} d="M62 40 V34 M56 34 H68 M68 32 H92"/>
    <rect ${F(G)} x="54" y="32" width="14" height="7" rx="1"/>
    <path fill="${D}" ${S(L, 3)} d="M24 78 V62 Q24 58 28 58 H38 L44 48 H84 L88 58 H96 L102 63 V78 Z"/>
    <path ${S(L, 2.4)} d="M47 51 H59 V58 H44 Z M63 51 H75 V58 H63 Z"/>
    <path ${S(G, 2.4)} d="M96 64 V73"/>
    ${[40, 86].map((x) => `<circle fill="${D}" ${S(L, 4.5)} cx="${x}" cy="80" r="9"/><circle ${F(G)} cx="${x}" cy="80" r="3"/>`).join('')}
    </g>` },

  // מרגמות: מרגמה על לוח בסיס, מסלול פגז ופיצוץ
  'מרגמות': { color: '#6a2620', body: (D) => `
    <path ${S(L, 2.4)} stroke-dasharray="3 6" d="M66 34 Q80 14 94 30"/>
    ${burst(94, 34, G)}
    <path ${F(L)} d="M58 30 L68 38 L44 80 L34 74 Z"/>
    <path ${S(G, 2)} d="M52 44 L60 50"/>
    <path ${S(L, 3)} d="M58 52 L50 84 M58 52 L72 84 M53 70 H67"/>
    <path fill="${D}" ${S(L, 3)} d="M24 82 H56 L52 90 H28 Z"/>` },

  // גיל: משגר נ"ט על חצובה וטיל בדרכו
  'גיל': { color: '#2f3539', body: (D) => `
    <path ${S(G, 2.4)} opacity=".8" d="M74 26 H62 M72 32 H56"/>
    <path ${F(G)} d="M76 24 H92 L98 29 L92 34 H76 Z"/>
    <path ${F(L)} d="M80 24 L78 19 H82 Z M80 34 L78 39 H82 Z"/>
    <path fill="${D}" ${S(L, 3)} d="M22 52 L88 44 L90 56 L24 64 Z"/>
    <path ${F(L)} d="M88 44 L98 49 L90 56 Z"/>
    <rect ${F(L)} x="36" y="62" width="18" height="11" rx="2"/>
    <circle ${F(G)} cx="42" cy="67" r="2.5"/>
    <path ${S(L, 3)} d="M60 60 V72 M60 72 L46 90 M60 72 L74 90 M60 72 V90"/>` },

  // צלפים: כוונת עם רשת, זרי עלים (הסוואה) ונקודת מטרה
  'צלפים': { color: '#2c4a30', body: (D) => `
    ${leaves(-1)}${leaves(1)}
    <circle fill="${D}" ${S(L, 3.5)} cx="60" cy="56" r="27"/>
    <circle ${S(G, 1.8)} cx="60" cy="56" r="18"/>
    <path ${S(L, 2.6)} d="M60 29 V48 M60 64 V83 M33 56 H52 M68 56 H87"/>
    ${[-12, -6, 6, 12].map((d) => `<circle ${F(L)} cx="${60 + d}" cy="56" r="1.4"/><circle ${F(L)} cx="60" cy="${56 + d}" r="1.4"/>`).join('')}
    <circle fill="#e0453a" cx="60" cy="56" r="3"/>` },
};

function star(cx, cy, r, color) {
  const pts = Array.from({ length: 10 }, (_, i) => {
    const a = (Math.PI / 5) * i - Math.PI / 2;
    const rr = i % 2 ? r * 0.45 : r;
    return `${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`;
  });
  return `<polygon fill="${color}" points="${pts.join(' ')}"/>`;
}

function burst(cx, cy, color) {
  const pts = Array.from({ length: 16 }, (_, i) => {
    const a = (Math.PI / 8) * i;
    const rr = i % 2 ? 4 : 9;
    return `${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`;
  });
  return `<polygon fill="${color}" points="${pts.join(' ')}"/><circle fill="${L}" cx="${cx}" cy="${cy}" r="2.5"/>`;
}

function leaves(side) {
  const x = (dx) => 60 + side * dx;
  return [[34, 74, -40], [37, 62, -20], [37, 50, 0], [34, 38, 20]].map(([dx, y, rot]) =>
    `<ellipse fill="${G}" opacity=".9" cx="${x(dx)}" cy="${y}" rx="3.2" ry="7" transform="rotate(${side * rot} ${x(dx)} ${y})"/>`).join('')
    + `<path ${S(G, 2)} d="M${x(30)} 84 Q${x(42)} 60 ${x(32)} 32"/>`;
}

// מחלקה ממוספרת: קסדה עם מספר המחלקה
const helmet = (n) => ({ color: '#3c4a3e', body: (D) => `
  <path fill="${D}" ${S(L, 3)} d="M30 70 Q30 32 60 32 Q90 32 90 70 Z"/>
  <path ${F(L)} d="M22 70 H98 Q98 80 88 80 H32 Q22 80 22 70 Z"/>
  <circle ${F(G)} cx="60" cy="54" r="12"/>
  <text x="60" y="60" text-anchor="middle" font-size="16" font-weight="700" fill="${D}" font-family="inherit">${n}</text>` });

// ברירת מחדל ליחידה חדשה
const generic = { color: '#3a4250', body: () => `${star(60, 58, 22, G)}` };

const escAttr = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const SHIELD = 'M60 6 L106 18 V58 Q106 94 60 114 Q14 94 14 58 V18 Z';
let seq = 0;

/** מחזיר SVG של סמל היחידה לפי שמה. */
export function platoonArt(name, className = 'unit-art') {
  const m = String(name).match(/^מחלקה\s*(\d+)$/);
  const key = String(name).trim().replace(/[״”]/g, '"');
  const unit = m ? helmet(m[1]) : UNITS[key] ?? generic;
  const id = `ua${++seq}`;
  const dark = 'rgba(0,0,0,.28)';
  return `<svg class="${className}" viewBox="0 0 120 120" role="img" aria-label="${escAttr(name)}">
    <defs>
      <linearGradient id="${id}g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${unit.color}" stop-opacity=".82"/><stop offset="1" stop-color="${unit.color}"/>
      </linearGradient>
      <pattern id="${id}p" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="4" height="8" fill="#fff" opacity=".05"/>
      </pattern>
      <clipPath id="${id}c"><path d="${SHIELD}" transform="translate(60 60) scale(.92) translate(-60 -60)"/></clipPath>
    </defs>
    <path d="${SHIELD}" fill="url(#${id}g)" stroke="${G}" stroke-width="3"/>
    <path d="${SHIELD}" fill="url(#${id}p)"/>
    <path d="${SHIELD}" fill="none" stroke="${L}" stroke-width="1.2" stroke-dasharray="3 3" opacity=".55" transform="translate(60 60) scale(.88) translate(-60 -60)"/>
    <path d="M14 18 L60 6 L106 18 V24 H14 Z" fill="${dark}"/>
    ${star(60, 15, 4, G)}
    <g clip-path="url(#${id}c)">${unit.body(dark)}</g>
  </svg>`;
}
