-- «Мой день» — индивидуальные лимиты Gemini, звонки ИИ и серверные Web Push уведомления.
-- Запускать после schema.sql и ai.sql. Можно повторно.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- Внутренняя конфигурация (VAPID-ключи, секрет cron) — в приватной схеме, недоступна через Data API.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.app_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
revoke all on private.app_config from public, anon, authenticated;

create or replace function public.get_app_config(p_key text)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select value from private.app_config where key = p_key;
$$;
revoke all on function public.get_app_config(text) from public, anon, authenticated;
grant execute on function public.get_app_config(text) to service_role;

create or replace function public.set_app_config(p_key text, p_value jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.app_config (key, value, updated_at)
  values (p_key, p_value, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
$$;
revoke all on function public.set_app_config(text, jsonb) from public, anon, authenticated;
grant execute on function public.set_app_config(text, jsonb) to service_role;

-- Индивидуальные дневные лимиты Gemini (меняет только владелец через Edge Function).
create table if not exists public.ai_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  daily_limit int check (daily_limit is null or (daily_limit >= 0 and daily_limit <= 1000000)),
  unlimited boolean not null default false,
  note text,
  updated_at timestamptz not null default now()
);
alter table public.ai_limits enable row level security;
drop policy if exists "read own limit" on public.ai_limits;
create policy "read own limit" on public.ai_limits
  for select to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.ai_limits from anon, authenticated;
grant select on public.ai_limits to authenticated;
grant select, insert, update, delete on public.ai_limits to service_role;

-- Запланированные звонки и уведомления от ИИ-помощника.
create table if not exists public.ai_calls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null default 'call' check (kind in ('call', 'notify')),
  title text not null,
  message text not null,
  time text not null check (time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  date date,
  days int[] not null default '{}',
  active boolean not null default true,
  last_sent_date date,
  last_answered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_calls_user_idx on public.ai_calls(user_id);
create index if not exists ai_calls_due_idx on public.ai_calls(date, time) where active = true;

alter table public.ai_calls enable row level security;
drop policy if exists "own rows" on public.ai_calls;
create policy "own rows" on public.ai_calls
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
revoke all on public.ai_calls from anon;
grant select, insert, update, delete on public.ai_calls to authenticated;
grant select, insert, update, delete on public.ai_calls to service_role;

-- Подписки устройств пользователя на Web Push (приходят даже при закрытом приложении).
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  device text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, endpoint)
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions(user_id);

alter table public.push_subscriptions enable row level security;
drop policy if exists "own rows" on public.push_subscriptions;
create policy "own rows" on public.push_subscriptions
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
revoke all on public.push_subscriptions from anon;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant select, insert, update, delete on public.push_subscriptions to service_role;

-- Обычные напоминания тоже получают маркер серверной доставки push.
alter table public.reminders add column if not exists last_sent_date date;
create index if not exists reminders_due_idx on public.reminders(date, time) where active = true;

-- Минутный диспетчер: вызывает Edge Function «push» только когда реально подошло время звонка или напоминания.
create or replace function private.dispatch_due_pushes()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamp := now() at time zone 'Asia/Dushanbe';
  v_date date := v_now::date;
  v_dow int := extract(dow from v_now)::int;
  v_mins int := extract(hour from v_now)::int * 60 + extract(minute from v_now)::int;
  v_due boolean;
  v_url text;
  v_secret text;
begin
  select (
    exists (
      select 1 from public.ai_calls c
      join public.push_subscriptions ps on ps.user_id = c.user_id
      where c.active = true
        and (c.last_sent_date is null or c.last_sent_date <> v_date)
        and ((c.date is not null and c.date = v_date) or (c.date is null and v_dow = any(c.days)))
        and (split_part(c.time, ':', 1)::int * 60 + split_part(c.time, ':', 2)::int) between v_mins - 10 and v_mins
    )
    or exists (
      select 1 from public.reminders r
      join public.push_subscriptions ps on ps.user_id = r.user_id
      where r.active = true
        and r.time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        and (r.last_sent_date is null or r.last_sent_date <> v_date)
        and ((r.date is not null and r.date = v_date) or (r.date is null and v_dow = any(r.days)))
        and (split_part(r.time, ':', 1)::int * 60 + split_part(r.time, ':', 2)::int) between v_mins - 10 and v_mins
    )
  ) into v_due;

  if not v_due then
    return;
  end if;

  select value #>> '{}' into v_url from private.app_config where key = 'push_function_url';
  select value #>> '{}' into v_secret from private.app_config where key = 'cron_secret';
  if v_url is null or v_secret is null then
    return;
  end if;

  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', v_secret
    ),
    body := '{"action":"dispatch"}'::jsonb,
    timeout_milliseconds := 15000
  );
end;
$$;
revoke all on function private.dispatch_due_pushes() from public, anon, authenticated;
