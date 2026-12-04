// Buffer מינימלי לדפדפן – רק מה שקוד השרת משתמש בו.
export class Bytes extends Uint8Array {
  toString(enc) {
    if (enc === 'hex') return [...this].map((b) => b.toString(16).padStart(2, '0')).join('');
    const b64 = btoa(String.fromCharCode(...this));
    if (enc === 'base64url') return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (enc === 'base64') return b64;
    return new TextDecoder().decode(this);
  }
  static from(v, enc) {
    if (typeof v === 'string' && enc === 'hex') return new Bytes(v.match(/../g)?.map((h) => parseInt(h, 16)) ?? []);
    if (typeof v === 'string') return new Bytes(new TextEncoder().encode(v));
    return new Bytes(v);
  }
}
globalThis.Buffer = Bytes;
