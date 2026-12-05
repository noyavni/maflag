export class ValidationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** בדיקת ספרת ביקורת של תעודת זהות ישראלית. */
export function isValidIsraeliId(id) {
  if (!/^\d{5,9}$/.test(id)) return false;
  const padded = id.padStart(9, '0');
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let n = Number(padded[i]) * ((i % 2) + 1);
    if (n > 9) n -= 9;
    sum += n;
  }
  return sum % 10 === 0;
}

/** מחשב ספרת ביקורת עבור 8 ספרות ראשונות. */
export function israeliIdCheckDigit(first8) {
  for (let d = 0; d <= 9; d++) {
    if (isValidIsraeliId(first8 + d)) return String(d);
  }
  throw new Error('unreachable');
}

/** מנרמל טלפון נייד ישראלי לפורמט 05XXXXXXXX. */
export function normalizePhone(raw) {
  let p = String(raw ?? '').replace(/[\s\-()]/g, '');
  if (p.startsWith('+972')) p = '0' + p.slice(4);
  else if (p.startsWith('972')) p = '0' + p.slice(3);
  return /^05\d{8}$/.test(p) ? p : null;
}

/** טלפון בפורמט בינלאומי (E.164) לשליחת SMS / וואטסאפ. */
export function toE164(phone) {
  return '+972' + phone.slice(1);
}

export function validateSoldier(input) {
  const first_name = String(input.first_name ?? '').trim();
  const last_name = String(input.last_name ?? '').trim();
  const personal_number = String(input.personal_number ?? '').trim() || null; // לא חובה
  // ת.ז. וטלפון אינם חובה; אם הוזנו – חייבים להיות תקינים
  const idRaw = String(input.id_number ?? '').trim();
  const id_number = idRaw ? idRaw.padStart(9, '0') : null;
  const phoneRaw = String(input.phone ?? '').trim();
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
  const role = String(input.role ?? '').trim().replace(/\s+/g, ' ');

  if (!first_name) throw new ValidationError('חסר שם פרטי');
  if (!last_name) throw new ValidationError('חסר שם משפחה');
  if (personal_number && !/^\d{7}$/.test(personal_number)) throw new ValidationError('מספר אישי חייב להכיל 7 ספרות');
  if (id_number && !isValidIsraeliId(id_number)) throw new ValidationError('תעודת זהות אינה תקינה');
  if (phoneRaw && !phone) throw new ValidationError('מספר טלפון נייד אינו תקין (05X-XXXXXXX)');
  if (role.length > 40) throw new ValidationError('תפקיד: עד 40 תווים');

  return { first_name, last_name, personal_number, id_number, phone, role };
}

export function positiveInt(value, field) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new ValidationError(`${field}: נדרש מספר שלם חיובי`);
  return n;
}
