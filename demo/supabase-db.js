// מאגר נתונים משותף ב-Supabase (חינמי), באותו ממשק שבו משתמש shared.js:
// doc(path) → get / set / delete / acquire / onSnapshot
// הטבלה והפונקציה מוגדרות ב-supabase/setup.sql.
import { createClient } from '@supabase/supabase-js';

const TABLE = 'maflag_docs';

export function connectSupabase({ url, key }) {
  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  // שגיאות Supabase → הקודים ש-shared.js מכיר
  const fail = (error) => {
    const status = Number(error?.status ?? error?.code);
    const err = new Error(error?.message || 'שגיאת תקשורת');
    err.code = [401, 403, 42501].includes(status) || error?.code === '42501' ? 'invalid_argument'
      : status === 429 ? 'resource_exhausted' : 'unavailable';
    throw err;
  };
  const run = async (q) => {
    let res;
    try { res = await q; } catch (e) { fail(e); }
    if (res.error) fail({ ...res.error, status: res.status });
    return res.data;
  };

  // מאזין אחד לכל השינויים בטבלה, ומחלק אותם לפי path
  const listeners = new Map();
  let channel = null;
  const ensureChannel = () => {
    if (channel) return;
    channel = sb.channel('maflag-docs')
      .on('postgres_changes', { event: '*', schema: 'public', table: TABLE }, (payload) => {
        const path = payload.new?.path ?? payload.old?.path;
        for (const fn of listeners.get(path) ?? []) fn();
      })
      .subscribe();
  };

  const doc = (path) => {
    const get = async () => {
      const row = await run(sb.from(TABLE).select('data').eq('path', path).maybeSingle());
      return { exists: !!row, data: () => row?.data, metadata: { fromCache: false, hasPendingWrites: false } };
    };
    return {
      path,
      get,
      set: (data) => run(sb.from(TABLE).upsert({ path, data, updated_at: new Date().toISOString() })),
      delete: () => run(sb.from(TABLE).delete().eq('path', path)),
      acquire: async ({ holder, ttlMs = 30000 }) => ({
        acquired: !!(await run(sb.rpc('maflag_acquire', { p_path: path, p_holder: holder, p_ttl_ms: ttlMs }))),
      }),
      onSnapshot(next, error) {
        let stopped = false;
        let last;
        const refresh = async () => {
          if (stopped) return;
          try {
            const snap = await get();
            const json = JSON.stringify(snap.data() ?? null);
            if (json !== last) { last = json; next(snap); }
          } catch (e) { if (e.code === 'invalid_argument') { stopped = true; error?.(e); } }
        };
        if (!listeners.has(path)) listeners.set(path, new Set());
        listeners.get(path).add(refresh);
        ensureChannel();
        refresh();
        const timer = setInterval(refresh, 15000); // גיבוי, אם העדכונים בזמן אמת לא מגיעים
        return () => { stopped = true; clearInterval(timer); listeners.get(path)?.delete(refresh); };
      },
    };
  };
  return { doc };
}
