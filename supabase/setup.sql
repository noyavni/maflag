-- הקמת מאגר הנתונים של ימ"ח מסייעת ב-Supabase.
-- מדביקים את כל הקובץ ב-SQL Editor של הפרויקט ולוחצים Run (פעם אחת).

-- טבלה אחת של "מסמכים": תמונת המצב של המערכת, מחולקת לחלקים, ונעילה קצרה לכתיבה
create table if not exists public.maflag_docs (
  path text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

-- גישה: כרגע כל מי שיש לו את כתובת האתר (ההרשאות מנוהלות בתוך המערכת עצמה).
-- להקשחה בהמשך: Supabase Auth והגבלת הכתיבה למשתמשים מזוהים.
alter table public.maflag_docs enable row level security;
drop policy if exists "maflag read" on public.maflag_docs;
drop policy if exists "maflag insert" on public.maflag_docs;
drop policy if exists "maflag update" on public.maflag_docs;
drop policy if exists "maflag delete" on public.maflag_docs;
create policy "maflag read" on public.maflag_docs for select to anon, authenticated using (true);
create policy "maflag insert" on public.maflag_docs for insert to anon, authenticated with check (true);
create policy "maflag update" on public.maflag_docs for update to anon, authenticated using (true) with check (true);
create policy "maflag delete" on public.maflag_docs for delete to anon, authenticated using (true);
grant select, insert, update, delete on public.maflag_docs to anon, authenticated;

-- נעילה קצרה (לפי שעון השרת): מתקבלת אם אין נעילה בתוקף או שהיא כבר של אותו מכשיר
create or replace function public.maflag_acquire(p_path text, p_holder text, p_ttl_ms integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  now_ms double precision := extract(epoch from clock_timestamp()) * 1000;
  ok boolean;
begin
  insert into maflag_docs as d (path, data, updated_at)
  values (p_path, jsonb_build_object('holder', p_holder, 'expires_at', now_ms + least(greatest(p_ttl_ms, 1000), 600000)), now())
  on conflict (path) do update set data = excluded.data, updated_at = now()
    where (d.data->>'expires_at')::double precision < now_ms or d.data->>'holder' = p_holder
  returning true into ok;
  return coalesce(ok, false);
end;
$$;
grant execute on function public.maflag_acquire(text, text, integer) to anon, authenticated;

-- עדכונים בזמן אמת בין הטלפונים
do $$
begin
  alter publication supabase_realtime add table public.maflag_docs;
exception when duplicate_object then null;
end $$;
