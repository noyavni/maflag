// השולח של הודעות לחיילים: השם הפרטי של המשתמש שמבצע את הפעולה.
// משותף לשרת ולדפדפן (כמו calendar.js).

// דרגות ותארים שמופיעים לפעמים לפני השם ("סרן נועה לוי" → "נועה")
const RANKS = new Set([
  'טוראי', 'טור\'', 'רב"ט', 'רבט', 'סמל', 'סמ"ר', 'סמר', 'רס"ל', 'רסל', 'רס"ר', 'רסר', 'רס"מ', 'רסם', 'רס"ב', 'רסב', 'רס"ם',
  'רנ"ג', 'רנג', 'רס"פ', 'רספ', 'רס"ן', 'רסן', 'סג"ם', 'סגם', 'סגן', 'סרן', 'סא"ל', 'סאל', 'אל"מ', 'אלמ', 'תא"ל', 'אלוף',
  'מ"מ', 'מ"פ', 'סמ"פ', 'מ"כ', 'קצין', 'מפקד', 'ד"ר',
]);
const clean = (w) => w.replace(/[׳']/g, '\'').replace(/[״"]/g, '"');

/** השם הפרטי מתוך השם המלא של המשתמש, בלי דרגה. */
export function senderFirstName(displayName) {
  const words = String(displayName ?? '').trim().split(/\s+/).filter(Boolean);
  const first = words.find((w) => !RANKS.has(clean(w)));
  return first || words[0] || 'צוות ימ"ח';
}

/** פתיחת הודעה אישית לחייל: "היי אלוף, זה מור 👋" */
export const senderGreeting = (displayName) => `היי אלוף, זה ${senderFirstName(displayName)} 👋`;

/** חתימה בסוף כל הודעה לחייל (אישית וכללית) */
export const senderSignature = (displayName) => `${senderFirstName(displayName)}\nימ"ח מסייעת`;
