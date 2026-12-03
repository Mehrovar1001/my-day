-- «Мой день» — журнал изменений: что поменял помощник (и почему) и что поменял сам пользователь.
create table if not exists public.change_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  source text not null check (source in ('ai','user')),
  action text not null,        -- например add_block, set_day_off, block_edit
  summary text not null,       -- что изменено
  reason text,                 -- почему (для ИИ — его объяснение)
  request text,                -- исходная просьба пользователя (для ИИ)
  chat_id uuid,
  for_date date,               -- к какому дню относится изменение (если есть)
  created_at timestamptz default now()
);
create index if not exists change_log_user_idx on public.change_log(user_id, created_at desc);
alter table public.change_log enable row level security;
drop policy if exists "own rows" on public.change_log;
create policy "own rows" on public.change_log for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.change_log from anon;
grant select, insert, update, delete on public.change_log to authenticated;

-- ИИ: что сделано / что не получилось в ответе (показывается и после перезагрузки чата)
alter table ai_messages add column if not exists actions jsonb, add column if not exists failed jsonb;
alter table ai_messages add column if not exists sources jsonb; -- источники из интернета

-- Вложения в чате ИИ (фото, PDF, аудио, текст): приватное хранилище, каждый видит только свою папку
insert into storage.buckets (id,name,public,file_size_limit) values ('ai-files','ai-files',false,20971520) on conflict (id) do nothing;
create policy "ai-files own read" on storage.objects for select to authenticated using (bucket_id='ai-files' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "ai-files own insert" on storage.objects for insert to authenticated with check (bucket_id='ai-files' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "ai-files own delete" on storage.objects for delete to authenticated using (bucket_id='ai-files' and (storage.foldername(name))[1] = auth.uid()::text);
alter table public.ai_messages add column if not exists files jsonb;
