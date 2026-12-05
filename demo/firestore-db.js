// מאגר נתונים משותף ב-Firebase Firestore (חינמי), באותו ממשק שבו משתמש shared.js:
// doc(path) → get / set / delete / acquire / onSnapshot
import { initializeApp } from 'firebase/app';
import {
  getFirestore, connectFirestoreEmulator, doc as fsDoc, getDoc, setDoc, deleteDoc, onSnapshot as fsOnSnapshot, runTransaction,
} from 'firebase/firestore';

export function connectFirestore(config) {
  const { emulator, ...appConfig } = config;
  const app = initializeApp(appConfig);
  const fs = getFirestore(app);
  if (emulator) connectFirestoreEmulator(fs, ...emulator); // לבדיקות מקומיות בלבד: ['127.0.0.1', 8085]
  const wrap = (snap) => ({ exists: snap.exists(), data: () => snap.data(), metadata: snap.metadata });
  // קודי שגיאה של Firestore → הקודים ש-shared.js מכיר
  const code = (err) => ({ 'permission-denied': 'invalid_argument', unavailable: 'unavailable',
    'resource-exhausted': 'resource_exhausted', 'deadline-exceeded': 'unavailable', aborted: 'unavailable' }[err?.code] ?? err?.code);
  const call = async (fn) => { try { return await fn(); } catch (err) { err.code = code(err); throw err; } };

  const doc = (path) => {
    const ref = fsDoc(fs, path);
    return {
      path,
      get: () => call(async () => wrap(await getDoc(ref))),
      set: (data) => call(() => setDoc(ref, data)),
      delete: () => call(() => deleteDoc(ref)),
      // נעילה קצרה: מתקבלת אם אין נעילה בתוקף או שהיא כבר שלנו
      acquire: ({ holder, ttlMs = 30000 }) => call(() => runTransaction(fs, async (t) => {
        const snap = await t.get(ref);
        const now = Date.now();
        const cur = snap.exists() ? snap.data() : null;
        if (cur && cur.holder !== holder && cur.expires_at > now) return { acquired: false };
        t.set(ref, { holder, expires_at: now + Math.min(Math.max(ttlMs, 1000), 600000) });
        return { acquired: true };
      })),
      onSnapshot: (next, error) => fsOnSnapshot(ref, (s) => next(wrap(s)), (e) => error?.({ code: code(e), message: e.message })),
    };
  };
  return { doc };
}
