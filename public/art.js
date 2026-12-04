// איורים למחלקות וליחידות. כל איור הוא SVG פשוט בצבעי המערכת.
const S = 'fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"';
const T = 'fill="var(--art-fill)"'; // מילוי בהיר

const ART = {
  // רחפן (מבט מלמעלה): גוף, ארבע זרועות ומדחפים
  'רחפנים': `
    <path ${S} d="M48 36 L30 22 M72 36 L90 22 M48 50 L30 64 M72 50 L90 64"/>
    <rect ${T} ${S} x="46" y="33" width="28" height="20" rx="6"/>
    <circle fill="currentColor" cx="60" cy="43" r="3.5"/>
    ${[[30, 22], [90, 22], [30, 64], [90, 64]].map(([x, y]) => `
      <ellipse ${T} ${S} cx="${x}" cy="${y}" rx="17" ry="5"/>
      <circle fill="currentColor" cx="${x}" cy="${y}" r="3"/>`).join('')}`,

  // האמר (מבט מהצד): גוף רבוע ונמוך, עמדת מקלע על הגג, גלגלים גדולים
  'האמרים': `
    <path ${S} d="M60 22 V16 M54 16 H66 M66 14 H94"/>
    <rect ${T} ${S} x="48" y="16" width="16" height="8" rx="1"/>
    <path ${T} ${S} d="M8 54 V38 Q8 34 12 34 H26 L32 24 H84 L88 34 H104 L112 40 V54 Z"/>
    <path ${S} stroke-width="2.5" d="M36 27 H52 V34 H33 Z M56 27 H72 V34 H56 Z M76 27 H82 L85 34 H76 Z"/>
    <path ${S} stroke-width="2" d="M104 40 V50 M108 42 V50"/>
    <circle fill="var(--bg-card)" stroke="currentColor" stroke-width="5" cx="30" cy="56" r="11"/><circle fill="currentColor" cx="30" cy="56" r="4"/>
    <circle fill="var(--bg-card)" stroke="currentColor" stroke-width="5" cx="90" cy="56" r="11"/><circle fill="currentColor" cx="90" cy="56" r="4"/>
    <path ${S} stroke-width="2" opacity=".45" d="M2 70 H118"/>`,

  // מרגמה: קנה בזווית, חצובה, לוחית בסיס ומסלול פגז
  'מרגמות': `
    <path ${S} stroke-width="2" stroke-dasharray="2 6" opacity=".6" d="M82 14 Q98 2 112 16"/>
    <path fill="currentColor" d="M73 13 L84 22 L44 64 L34 56 Z"/>
    <path ${S} d="M66 33 L56 66 M66 33 L80 66 M60 52 H74"/>
    <path ${T} ${S} d="M20 64 H52 L48 70 H24 Z"/>`,

  // גיל: משגר נ"ט על חצובה עם יחידת כינון
  'גיל': `
    <path ${T} ${S} d="M22 30 L94 24 L96 36 L24 42 Z"/>
    <path fill="currentColor" d="M94 24 L106 29 L96 36 Z"/>
    <rect ${T} ${S} x="36" y="40" width="20" height="12" rx="2"/>
    <circle fill="currentColor" cx="42" cy="46" r="2.5"/>
    <path ${S} d="M60 39 L60 52 M60 52 L44 70 M60 52 L76 70 M60 52 L60 70"/>`,

  // צלפים: מבט דרך כוונת
  'צלפים': `
    <circle ${T} ${S} cx="60" cy="42" r="30"/>
    <circle ${S} stroke-width="2" opacity=".5" cx="60" cy="42" r="20"/>
    <path ${S} d="M60 12 V34 M60 50 V72 M30 42 H52 M68 42 H90"/>
    ${[-14, -8, 8, 14].map((d) => `<circle fill="currentColor" cx="${60 + d}" cy="42" r="1.6"/><circle fill="currentColor" cx="60" cy="${42 + d}" r="1.6"/>`).join('')}
    <circle fill="var(--accent-red)" cx="60" cy="42" r="2.8"/>`,
};

// מחלקת חי"ר: קסדה עם מספר המחלקה
const helmet = (n) => `
  <path ${T} ${S} d="M28 52 Q28 16 60 16 Q92 16 92 52 Z"/>
  <path ${S} stroke-width="2" opacity=".35" d="M36 30 Q60 22 84 30 M32 42 Q60 34 88 42"/>
  <path fill="currentColor" d="M20 52 H100 Q100 62 90 62 H30 Q20 62 20 52 Z"/>
  <circle fill="var(--bg-card)" stroke="currentColor" stroke-width="3" cx="60" cy="36" r="13"/>
  <text x="60" y="42" text-anchor="middle" font-size="17" font-weight="700" fill="currentColor" font-family="inherit">${n}</text>`;

// ברירת מחדל ליחידה חדשה: מגן
const shield = `<path ${T} ${S} d="M60 12 L88 22 V40 Q88 60 60 72 Q32 60 32 40 V22 Z"/>
  <path ${S} d="M48 42 L57 51 L73 33"/>`;

const escAttr = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** מחזיר SVG שמתאים לשם המחלקה / היחידה. */
export function platoonArt(name, className = 'unit-art') {
  const m = String(name).match(/^מחלקה\s*(\d+)$/);
  const body = m ? helmet(m[1]) : ART[String(name).trim()] ?? shield;
  return `<svg class="${className}" viewBox="0 0 120 80" role="img" aria-label="${escAttr(name)}">${body}</svg>`;
}
