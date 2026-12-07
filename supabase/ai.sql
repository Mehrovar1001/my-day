-- «Мой день» — таблицы для ИИ-помощника (Gemini). Запускать после schema.sql. Можно повторно.

-- Роли: владелец приложения без лимитов. Пользователи могут только ЧИТАТЬ свою роль, менять — нет.
create table if not exists public.app_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('owner'))
);
alter table public.app_roles enable row level security;
drop policy if exists "read own role" on public.app_roles;
create policy "read own role" on public.app_roles for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.app_roles from anon, authenticated;
grant select on public.app_roles to authenticated;
grant select, insert, update, delete on public.app_roles to service_role;

-- Счётчик запросов к ИИ по дням. Пишет только сервер (Edge Function), пользователь только читает.
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  count int not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;
drop policy if exists "read own usage" on public.ai_usage;
create policy "read own usage" on public.ai_usage for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.ai_usage from anon, authenticated;
grant select on public.ai_usage to authenticated;
grant select, insert, update, delete on public.ai_usage to service_role;

-- История переписки (короткая память)
create table if not exists public.ai_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  role text not null check (role in ('user','model')),
  content text not null,
  created_at timestamptz default now()
);
create index if not exists ai_messages_user_idx on public.ai_messages(user_id, created_at desc);

-- Долгая память: факты о пользователе, которые ИИ сам запоминает
create table if not exists public.ai_memory (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  fact text not null,
  created_at timestamptz default now()
);
create index if not exists ai_memory_user_idx on public.ai_memory(user_id);

-- Разовые изменения дня: «сегодня отдыхаю» или «только сегодня другое расписание»
create table if not exists public.day_overrides (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  mode text not null check (mode in ('off','custom')),
  note text,
  blocks jsonb default '[]'::jsonb,   -- [{start_time,end_time,title,area,steps_text}]
  updated_at timestamptz default now(),
  primary key (user_id, date)
);

do $$
declare t text;
begin
  foreach t in array array['ai_messages','ai_memory','day_overrides'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

-- Владелец (подставь свою почту при повторной установке):
-- insert into public.app_roles(user_id, role) select id, 'owner' from auth.users where email = 'твоя@почта' on conflict do nothing;

-- ===== Чаты (история разговоров, закрепление) =====
create table if not exists public.ai_chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null default 'Новый чат',
  pinned boolean not null default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create index if not exists ai_chats_user_idx on public.ai_chats(user_id, pinned desc, updated_at desc);
alter table public.ai_messages add column if not exists chat_id uuid references public.ai_chats(id) on delete cascade;
alter table public.ai_messages add column if not exists model text;
create index if not exists ai_messages_chat_idx on public.ai_messages(chat_id, created_at);

alter table public.ai_chats enable row level security;
drop policy if exists "own rows" on public.ai_chats;
create policy "own rows" on public.ai_chats for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.ai_chats from anon;
grant select, insert, update, delete on public.ai_chats to authenticated;

-- сообщение можно привязать только к СВОЕМУ чату
drop policy if exists "own rows" on public.ai_messages;
create policy "own rows" on public.ai_messages for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id and (chat_id is null or exists (select 1 from public.ai_chats c where c.id = chat_id and c.user_id = (select auth.uid()))));

alter table public.ai_chats add column if not exists teacher text not null default 'brain';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ai_chats_teacher_check' and conrelid = 'public.ai_chats'::regclass) then
    alter table public.ai_chats add constraint ai_chats_teacher_check check (teacher in ('brain','ielts','cs','psych','motivation','selfdev','comms'));
  end if;
end $$;
create index if not exists ai_chats_user_teacher_idx on public.ai_chats(user_id, teacher, pinned desc, updated_at desc);

alter table public.ai_messages add column if not exists teacher text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ai_messages_teacher_check' and conrelid = 'public.ai_messages'::regclass) then
    alter table public.ai_messages add constraint ai_messages_teacher_check check (teacher is null or teacher in ('brain','ielts','cs','psych','motivation','selfdev','comms'));
  end if;
end $$;

-- перенос старой переписки в чат «Первый чат»
insert into public.ai_chats (user_id, title, created_at, updated_at)
select m.user_id, 'Первый чат', min(m.created_at), max(m.created_at) from public.ai_messages m
where m.chat_id is null and not exists (select 1 from public.ai_chats c where c.user_id = m.user_id and c.title = 'Первый чат')
group by m.user_id;
update public.ai_messages m set chat_id = c.id from public.ai_chats c
where m.chat_id is null and c.user_id = m.user_id and c.title = 'Первый чат';
