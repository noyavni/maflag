// נתונים משותפים לכל המשתמשים, דרך מאגר הנתונים של ה-artifact ב-claude.ai.
// מסד ה-SQLite כולו נשמר כ"תמונת מצב" דחוסה (gzip + base64) המחולקת למסמכים.
// כל פעולת כתיבה: נעילה קצרה ← טעינת הגרסה האחרונה אם השתנתה ← ביצוע ← שמירת גרסה חדשה.
// כך שני מנהלים שפועלים יחד לא דורסים זה את זה.

const META = 'maflag/meta';
const LOCK = 'maflag/lock';
const CHUNKS = 'snap';
const CHUNK_SIZE = 200_000; // תווים במסמך (מתחת למגבלה של 256KB)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, fallback) => Promise.race([p, sleep(ms).then(() => fallback)]);

/** מחבר למאגר המשותף, או null כשהדף לא רץ בתוך claude.ai (אז ההדגמה נשמרת מקומית). */
export async function connectSharedDb() {
  const framed = window.parent !== window;
  // סביבת ה-artifact מוסיפה את window.claude; מחוץ לה אין מאגר משותף
  for (let t = 0; !window.claude?.use && framed && t < 30; t++) await sleep(100);
  if (!window.claude?.use) return null;
  try {
    return await withTimeout(window.claude.use('db'), 12000, null);
  } catch {
    return null;
  }
}

async function gzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function fromBase64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function createSync(db, { onStatus = () => {} } = {}) {
  const holder = `tab-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  let version = 0;      // הגרסה שטעונה כרגע בדף הזה
  let meta = null;      // המסמך האחרון שנקרא/נכתב
  let queue = Promise.resolve();

  const chunkPath = (v, i) => `${CHUNKS}/v${v}-${i}`;

  async function retry(fn, tries = 3) {
    for (let k = 0; ; k++) {
      try { return await fn(); } catch (err) {
        if (k >= tries - 1 || !['unavailable', 'resource_exhausted'].includes(err?.code)) throw err;
        await sleep(400 + Math.random() * 800);
      }
    }
  }

  async function readMeta() {
    const snap = await retry(() => db.doc(META).get());
    return snap.exists ? snap.data() : null;
  }

  /** קורא את תמונת המצב שה-meta מצביע עליה. */
  async function readSnapshot(m) {
    const parts = await Promise.all(Array.from({ length: m.chunks }, (_, i) => retry(() => db.doc(chunkPath(m.version, i)).get())));
    if (parts.some((p) => !p.exists)) return null; // גרסה שנמחקה בינתיים – יש לקרוא שוב
    return gunzip(fromBase64(parts.map((p) => p.data().d).join('')));
  }

  /** הגרסה העדכנית ביותר: { version, bytes } או null כשהמאגר ריק. */
  async function loadLatest() {
    for (let k = 0; k < 4; k++) {
      const m = await readMeta();
      if (!m) return null;
      const bytes = await readSnapshot(m);
      if (bytes) { meta = m; return { version: m.version, bytes }; }
      await sleep(300);
    }
    throw new Error('לא ניתן לטעון את הנתונים המשותפים');
  }

  /** הגנה נוספת: אם מישהו שמר מאז שטענו (למשל נעילה שפגה ברשת איטית) – לא דורסים. */
  async function assertNoNewerVersion() {
    const m = await readMeta();
    if (m && m.version > Math.max(version, meta?.version ?? 0)) {
      const err = new Error('מישהו אחר שמר בדיוק עכשיו – הנתונים רועננו, נסו שוב');
      err.code = 'conflict';
      throw err;
    }
  }

  async function writeSnapshot(bytes) {
    const data = toBase64(await gzip(bytes));
    await assertNoNewerVersion();
    const v = Math.max(version, meta?.version ?? 0) + 1;
    const n = Math.max(1, Math.ceil(data.length / CHUNK_SIZE));
    for (let i = 0; i < n; i++) {
      await retry(() => db.doc(chunkPath(v, i)).set({ d: data.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE) }));
    }
    const prev = meta ? { version: meta.version, chunks: meta.chunks } : null;
    const next = { version: v, chunks: n, size: data.length, updated_at: new Date().toISOString(), prev };
    await assertNoNewerVersion();
    await retry(() => db.doc(META).set(next));
    // מוחקים את הגרסה שלפני הקודמת (הקודמת נשארת למי שבאמצע קריאה)
    const old = meta?.prev;
    meta = next;
    version = v;
    if (old) for (let i = 0; i < old.chunks; i++) db.doc(chunkPath(old.version, i)).delete().catch(() => {});
  }

  async function lock() {
    for (let t = 0; t < 60; t++) {
      const r = await retry(() => db.doc(LOCK).acquire({ holder, ttlMs: 20000 }));
      if (r.acquired) return;
      await sleep(250 + Math.random() * 350);
    }
    throw new Error('המערכת עסוקה כרגע, נסו שוב בעוד רגע');
  }
  // אין פעולת שחרור: מקצרים את הנעילה לשנייה אחת
  const unlock = () => db.doc(LOCK).acquire({ holder, ttlMs: 1000 }).catch(() => {});

  /**
   * מריץ פעולת כתיבה בצורה בטוחה בין כמה מכשירים.
   * reload(bytes) – טוען גרסה חדשה מהמאגר לפני הפעולה; run() – מבצע ומחזיר { result, bytes|null }.
   */
  function mutate(reload, run) {
    const job = queue.then(async () => {
      onStatus('saving');
      await lock();
      try {
        const m = await readMeta();
        if (m && m.version !== version) {
          const latest = await loadLatest();
          if (latest) { reload(latest.bytes); version = latest.version; }
        }
        const { result, bytes } = await run();
        if (bytes) await writeSnapshot(bytes);
        onStatus('saved');
        return result;
      } catch (err) {
        onStatus('error');
        throw err;
      } finally {
        // מחכים לשחרור לפני הפעולה הבאה: אחרת בקשת השחרור עלולה להגיע אחרי הנעילה של הפעולה הבאה
        // מאותו מכשיר ולקצר אותה באמצע – ומכשיר אחר ייכנס וידרוס שמירה
        await unlock();
      }
    });
    queue = job.catch(() => {});
    return job;
  }

  /** יצירת המאגר בפעם הראשונה (אם עדיין ריק). מחזיר את הגרסה הקיימת אם מישהו הקדים. */
  async function initialize(createBytes) {
    await lock();
    try {
      const latest = await loadLatest();
      if (latest) { version = latest.version; return latest.bytes; }
      const bytes = createBytes();
      await writeSnapshot(bytes);
      return null;
    } finally {
      await unlock();
    }
  }

  /** מאזין לשינויים של משתמשים אחרים. */
  function watch(onChange) {
    let busy = false;
    let pending = false;
    const check = async () => {
      if (busy) { pending = true; return; }
      busy = true;
      try {
        do {
          pending = false;
          const m = await readMeta();
          if (m && m.version > version) {
            const latest = await loadLatest();
            if (latest && latest.version > version) {
              version = latest.version;
              await onChange(latest.bytes);
            }
          }
        } while (pending);
      } catch (err) {
        console.warn('סנכרון', err);
      } finally {
        busy = false;
      }
    };
    db.doc(META).onSnapshot((snap) => {
      const m = snap.exists ? snap.data() : null;
      if (m && m.version > version) queue = queue.then(check);
    }, (err) => console.warn('האזנה לשינויים הופסקה', err));
    // גיבוי: בדיקה תקופתית, למקרה שההאזנה מתעכבת, ומיד כשחוזרים לאפליקציה בטלפון
    setInterval(() => { queue = queue.then(check); }, 30000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') queue = queue.then(check);
    });
  }

  return {
    loadLatest: async () => { const l = await loadLatest(); if (l) version = l.version; return l; },
    initialize, mutate, watch,
    get version() { return version; },
  };
}
