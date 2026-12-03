-- «Мой день» — недельные отчёты ИИ (одна строка на пользователя и неделю).
create table if not exists public.ai_reports (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  week_start date not null,
  data jsonb not null default '{}'::jsonb,   -- { score, title, summary, wins[], struggles[], insights[], next[], focus, message, model }
  created_at timestamptz default now(),
  primary key (user_id, week_start)
);
alter table public.ai_reports enable row level security;
drop policy if exists "own rows" on public.ai_reports;
create policy "own rows" on public.ai_reports for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.ai_reports from anon;
grant select, insert, update, delete on public.ai_reports to authenticated;
grant select, insert, update, delete on public.ai_reports to service_role;
