-- «Мой день» — схема базы данных Supabase.
-- Запускать в Supabase → SQL Editor. Скрипт можно запускать повторно.
-- На всех таблицах включён Row Level Security: каждый видит только свои строки.

-- Профиль пользователя
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text,
  theme text default 'system',
  settings jsonb default '{}'::jsonb,
  updated_at timestamptz default now()
);

-- Распорядок дня (редактируемый)
create table if not exists public.schedule_blocks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  day_type text not null check (day_type in ('weekday','saturday','sunday')),
  start_time text not null,          -- 'HH:MM'
  end_time text not null,            -- 'HH:MM'
  title text not null,
  kind text not null default 'custom',
  area text default 'other',         -- ielts | sport | books | code | mind | uni | rest | other
  steps_text text,                   -- свои шаги (по одному на строку)
  sort int default 0,
  deleted boolean not null default false,
  updated_at timestamptz default now()
);

-- Галочки за шаги
create table if not exists public.checks (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  step_key text not null,
  done boolean not null default true,
  area text,
  minutes int default 0,
  mandala text,                      -- клетка мандалы, например 'W5'
  updated_at timestamptz default now(),
  primary key (user_id, date, step_key)
);

-- Дневник и 3 задачи на завтра
create table if not exists public.journal (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  went_well text,
  went_bad text,
  gratitude jsonb default '[]'::jsonb,
  tomorrow jsonb default '[]'::jsonb,
  updated_at timestamptz default now(),
  primary key (user_id, date)
);

-- Пробные тесты IELTS
create table if not exists public.mock_tests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  listening numeric(2,1),
  reading numeric(2,1),
  writing numeric(2,1),
  speaking numeric(2,1),
  note text,
  updated_at timestamptz default now()
);

-- Завершённые помидорки
create table if not exists public.pomodoros (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  area text,
  minutes int not null default 25,
  created_at timestamptz default now()
);

-- Воскресный обзор недели
create table if not exists public.weekly_reviews (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  week_start date not null,
  days_done int,
  mock_score numeric(2,1),
  obstacles text,
  changes text,
  updated_at timestamptz default now(),
  primary key (user_id, week_start)
);

-- Университеты и стипендии
create table if not exists public.universities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  country text,
  scholarship text,
  category text default 'real',      -- dream | real | safe
  req_language text,
  req_grades text,
  req_money text,
  req_docs text,
  deadline date,
  my_cs text,
  my_money text,
  my_life text,
  my_future text,
  docs_status text default 'not_started', -- not_started | collecting | submitted | answer
  notes text,
  updated_at timestamptz default now()
);

-- Новые навыки
create table if not exists public.skills (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  months int not null default 1,
  start_date date not null,
  daily_minutes int not null default 30,
  plan jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  updated_at timestamptz default now()
);

-- Напоминания
create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  time text not null,                -- 'HH:MM'
  days int[] default '{}',           -- дни недели: 0 = вс … 6 = сб
  date date,                         -- для разового напоминания
  active boolean not null default true,
  updated_at timestamptz default now()
);

-- Индексы
create index if not exists schedule_blocks_user_idx on public.schedule_blocks(user_id);
create index if not exists mock_tests_user_idx on public.mock_tests(user_id);
create index if not exists pomodoros_user_date_idx on public.pomodoros(user_id, date);
create index if not exists universities_user_idx on public.universities(user_id);
create index if not exists skills_user_idx on public.skills(user_id);
create index if not exists reminders_user_idx on public.reminders(user_id);

-- Row Level Security
alter table public.profiles        enable row level security;
alter table public.schedule_blocks enable row level security;
alter table public.checks          enable row level security;
alter table public.journal         enable row level security;
alter table public.mock_tests      enable row level security;
alter table public.pomodoros       enable row level security;
alter table public.weekly_reviews  enable row level security;
alter table public.universities    enable row level security;
alter table public.skills          enable row level security;
alter table public.reminders       enable row level security;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for all to authenticated
  using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

do $$
declare t text;
begin
  foreach t in array array['schedule_blocks','checks','journal','mock_tests','pomodoros','weekly_reviews','universities','skills','reminders'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t);
  end loop;
end $$;

-- Доступ: анонимным ничего, вошедшим — только через политики выше
revoke all on public.profiles, public.schedule_blocks, public.checks, public.journal, public.mock_tests,
  public.pomodoros, public.weekly_reviews, public.universities, public.skills, public.reminders from anon;
grant select, insert, update, delete on public.profiles, public.schedule_blocks, public.checks, public.journal,
  public.mock_tests, public.pomodoros, public.weekly_reviews, public.universities, public.skills, public.reminders to authenticated;

-- IELTS-план видит только владелец: у его профиля settings.plan = 'ielts'.
-- Пример (подставь свою почту):
-- update public.profiles set settings = coalesce(settings,'{}'::jsonb) || '{"plan":"ielts"}'
--   where id = (select id from auth.users where email = 'твоя@почта');
