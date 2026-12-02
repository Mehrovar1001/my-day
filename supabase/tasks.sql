-- «Мой день» — дополнительные дела на конкретный день (со ссылкой и пояснением).
create table if not exists public.day_tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  start_time text not null,          -- 'HH:MM'
  end_time text not null,            -- 'HH:MM'
  title text not null,
  note text,                         -- пояснение: что это и зачем
  url text,                          -- ссылка (видео, сайт программы)
  area text default 'other',
  updated_at timestamptz default now()
);
create index if not exists day_tasks_user_date_idx on public.day_tasks(user_id, date);
alter table public.day_tasks enable row level security;
drop policy if exists "own rows" on public.day_tasks;
create policy "own rows" on public.day_tasks for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.day_tasks from anon;
grant select, insert, update, delete on public.day_tasks to authenticated;
