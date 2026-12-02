-- «Мой день» — мотивационные письма ИИ на день (одна строка на пользователя и дату).
create table if not exists public.ai_letters (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  data jsonb not null default '{}'::jsonb,   -- { morning, blocks: { "<id>": "текст" }, cheers: [...], model }
  created_at timestamptz default now(),
  primary key (user_id, date)
);
alter table public.ai_letters enable row level security;
drop policy if exists "own rows" on public.ai_letters;
create policy "own rows" on public.ai_letters for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.ai_letters from anon;
grant select, insert, update, delete on public.ai_letters to authenticated;
grant select, insert, update, delete on public.ai_letters to service_role;
