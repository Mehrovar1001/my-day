// Edge Function «ai»: ИИ-помощник «Мой день» на Gemini.
// Ключ Gemini хранится ТОЛЬКО здесь, в секретах Supabase (GEMINI_API_KEY), и никогда не попадает в браузер.
// Все изменения данных идут от имени вошедшего пользователя через Row Level Security —
// ИИ физически не может прочитать или изменить чужие данные.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY');
const MODEL = Deno.env.get('GEMINI_MODEL') || 'gemini-4-hydrogen';
// Если основная модель перегружена или недоступна — пробуем запасные по очереди
const FALLBACKS = (Deno.env.get('GEMINI_FALLBACKS') || 'gemini-3.7-flash,gemini-3.5-flash,gemini-flash-latest').split(',').map(x => x.trim()).filter(Boolean);
const MODELS = [MODEL, ...FALLBACKS.filter(m => m !== MODEL)];

// deno-lint-ignore no-explicit-any
async function gemini(payload: unknown): Promise<{ data: any; model: string }> {
  let lastErr = '';
  for (const m of MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY! }, body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) return { data, model: m };
      lastErr = data?.error?.message || `Gemini ${res.status}`;
      const busy = [429, 500, 503, 504].includes(res.status) || /high demand|overloaded|unavailable/i.test(lastErr);
      const missing = res.status === 404 || /not found|not supported/i.test(lastErr);
      if (res.status === 400 && !missing) throw new Error(lastErr); // ошибка запроса/ключа — запасные не помогут
      if (missing) break;                                            // такой модели нет — следующая
      if (busy && attempt === 0) { await new Promise(r => setTimeout(r, 900)); continue; } // одна повторная попытка
      break;
    }
  }
  throw new Error(lastErr);
}
const DAILY_LIMIT = Number(Deno.env.get('AI_DAILY_LIMIT') || 10);
const TZ = 'Asia/Dushanbe';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function nowTZ() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'long' })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, weekday: p.weekday };
}

const AREAS = ['ielts', 'sport', 'books', 'code', 'mind', 'uni', 'rest', 'other'];
const S = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'STRING', description, ...extra });
const BLOCK_ITEM = {
  type: 'OBJECT', properties: {
    start_time: S('HH:MM'), end_time: S('HH:MM'), title: S('Название блока'),
    area: S('Направление', { enum: AREAS }), steps: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Шаги с галочками' },
  }, required: ['start_time', 'end_time', 'title'],
};
const TOOLS = [{
  functionDeclarations: [
    { name: 'add_block', description: 'Добавить блок в ПОСТОЯННЫЙ распорядок для выбранных типов дней.', parameters: { type: 'OBJECT', properties: {
      day_types: { type: 'ARRAY', items: { type: 'STRING', enum: ['weekday', 'saturday', 'sunday'] } }, ...BLOCK_ITEM.properties }, required: ['day_types', 'start_time', 'end_time', 'title'] } },
    { name: 'update_block', description: 'Изменить блок постоянного распорядка по id (время, название, направление, шаги).', parameters: { type: 'OBJECT', properties: {
      id: S('id блока'), start_time: S('HH:MM'), end_time: S('HH:MM'), title: S('Название'), area: S('Направление', { enum: AREAS }), steps: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['id'] } },
    { name: 'delete_block', description: 'Удалить блок постоянного распорядка по id.', parameters: { type: 'OBJECT', properties: { id: S('id блока') }, required: ['id'] } },
    { name: 'set_day_off', description: 'Сделать конкретную дату днём отдыха (обычный распорядок не удаляется, серия дней не рвётся).', parameters: { type: 'OBJECT', properties: { date: S('YYYY-MM-DD'), note: S('Причина/заметка') }, required: ['date'] } },
    { name: 'set_day_plan', description: 'Задать ОСОБОЕ расписание только на одну дату (например, появилась работа). Передай ПОЛНЫЙ список блоков на этот день.', parameters: { type: 'OBJECT', properties: {
      date: S('YYYY-MM-DD'), note: S('Заметка'), blocks: { type: 'ARRAY', items: BLOCK_ITEM } }, required: ['date', 'blocks'] } },
    { name: 'clear_day_override', description: 'Вернуть обычный распорядок на дату (убрать отдых/особое расписание).', parameters: { type: 'OBJECT', properties: { date: S('YYYY-MM-DD') }, required: ['date'] } },
    { name: 'add_reminder', description: 'Добавить напоминание. Либо days (дни недели 0=вс…6=сб), либо date для разового.', parameters: { type: 'OBJECT', properties: {
      title: S('Текст'), time: S('HH:MM'), days: { type: 'ARRAY', items: { type: 'INTEGER' } }, date: S('YYYY-MM-DD') }, required: ['title', 'time'] } },
    { name: 'update_reminder', description: 'Изменить напоминание по id.', parameters: { type: 'OBJECT', properties: {
      id: S('id'), title: S('Текст'), time: S('HH:MM'), days: { type: 'ARRAY', items: { type: 'INTEGER' } }, date: S('YYYY-MM-DD'), active: { type: 'BOOLEAN' } }, required: ['id'] } },
    { name: 'delete_reminder', description: 'Удалить напоминание по id.', parameters: { type: 'OBJECT', properties: { id: S('id') }, required: ['id'] } },
    { name: 'set_tasks_for_day', description: 'Записать до 3 главных задач на дату (показываются вверху дня).', parameters: { type: 'OBJECT', properties: {
      date: S('YYYY-MM-DD — день, НА который задачи'), tasks: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['date', 'tasks'] } },
    { name: 'remember', description: 'Запомнить важный факт о пользователе надолго (цели, работа, привычки, предпочтения).', parameters: { type: 'OBJECT', properties: { fact: S('Короткий факт') }, required: ['fact'] } },
    { name: 'forget', description: 'Забыть факт из долгой памяти по id.', parameters: { type: 'OBJECT', properties: { id: S('id факта') }, required: ['id'] } },
  ],
}];

const isTime = (t: unknown) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const isDate = (d: unknown) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const area = (a: unknown) => (AREAS.includes(String(a)) ? String(a) : 'other');
const steps = (s: unknown) => Array.isArray(s) ? s.map(String).filter(Boolean).slice(0, 15).join('\n') : null;

// deno-lint-ignore no-explicit-any
async function runTool(db: any, uid: string, name: string, a: any): Promise<{ ok: boolean; info: string }> {
  const fail = (info: string) => ({ ok: false, info });
  const check = (r: { error: unknown }, info: string) => (r.error ? fail(String((r.error as { message?: string }).message || r.error)) : { ok: true, info });
  switch (name) {
    case 'add_block': {
      if (!isTime(a.start_time) || !isTime(a.end_time) || a.end_time <= a.start_time) return fail('неверное время');
      const types = (a.day_types || []).filter((t: string) => ['weekday', 'saturday', 'sunday'].includes(t));
      if (!types.length) return fail('нет типов дней');
      const rows = types.map((t: string) => ({ user_id: uid, day_type: t, start_time: a.start_time, end_time: a.end_time, title: String(a.title).slice(0, 80), kind: 'custom', area: area(a.area), steps_text: steps(a.steps), deleted: false }));
      return check(await db.from('schedule_blocks').insert(rows), `добавлен блок «${a.title}» ${a.start_time}–${a.end_time}`);
    }
    case 'update_block': {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (a.start_time !== undefined) { if (!isTime(a.start_time)) return fail('неверное время'); patch.start_time = a.start_time; }
      if (a.end_time !== undefined) { if (!isTime(a.end_time)) return fail('неверное время'); patch.end_time = a.end_time; }
      if (a.title) patch.title = String(a.title).slice(0, 80);
      if (a.area) patch.area = area(a.area);
      if (a.steps) { patch.steps_text = steps(a.steps); }
      const r = await db.from('schedule_blocks').update(patch).eq('id', a.id).select('id');
      return r.data?.length ? { ok: true, info: 'блок изменён' } : fail(r.error?.message || 'блок не найден');
    }
    case 'delete_block': {
      const r = await db.from('schedule_blocks').delete().eq('id', a.id).select('id');
      return r.data?.length ? { ok: true, info: 'блок удалён' } : fail(r.error?.message || 'блок не найден');
    }
    case 'set_day_off':
      if (!isDate(a.date)) return fail('неверная дата');
      return check(await db.from('day_overrides').upsert({ user_id: uid, date: a.date, mode: 'off', note: a.note || null, blocks: [], updated_at: new Date().toISOString() }), `${a.date} — день отдыха`);
    case 'set_day_plan': {
      if (!isDate(a.date)) return fail('неверная дата');
      const blocks = (a.blocks || []).filter((b: { start_time: unknown; end_time: unknown }) => isTime(b.start_time) && isTime(b.end_time))
        .map((b: { start_time: string; end_time: string; title: string; area?: string; steps?: string[] }) => ({ start_time: b.start_time, end_time: b.end_time, title: String(b.title || 'Блок').slice(0, 80), area: area(b.area), steps_text: steps(b.steps) }));
      return check(await db.from('day_overrides').upsert({ user_id: uid, date: a.date, mode: 'custom', note: a.note || null, blocks, updated_at: new Date().toISOString() }), `${a.date} — особое расписание (${blocks.length} блоков)`);
    }
    case 'clear_day_override':
      return check(await db.from('day_overrides').delete().eq('date', a.date), `${a.date} — обычный распорядок`);
    case 'add_reminder': {
      if (!isTime(a.time)) return fail('неверное время');
      const row = { user_id: uid, title: String(a.title).slice(0, 120), time: a.time, days: isDate(a.date) ? [] : (a.days?.length ? a.days.filter((d: number) => d >= 0 && d <= 6) : [0, 1, 2, 3, 4, 5, 6]), date: isDate(a.date) ? a.date : null, active: true };
      return check(await db.from('reminders').insert(row), `напоминание «${a.title}» в ${a.time}`);
    }
    case 'update_reminder': {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (a.title) patch.title = String(a.title).slice(0, 120);
      if (a.time !== undefined) { if (!isTime(a.time)) return fail('неверное время'); patch.time = a.time; }
      if (Array.isArray(a.days)) { patch.days = a.days; patch.date = null; }
      if (isDate(a.date)) { patch.date = a.date; patch.days = []; }
      if (typeof a.active === 'boolean') patch.active = a.active;
      const r = await db.from('reminders').update(patch).eq('id', a.id).select('id');
      return r.data?.length ? { ok: true, info: 'напоминание изменено' } : fail(r.error?.message || 'не найдено');
    }
    case 'delete_reminder': {
      const r = await db.from('reminders').delete().eq('id', a.id).select('id');
      return r.data?.length ? { ok: true, info: 'напоминание удалено' } : fail(r.error?.message || 'не найдено');
    }
    case 'set_tasks_for_day': {
      if (!isDate(a.date)) return fail('неверная дата');
      const d = new Date(a.date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); const prev = d.toISOString().slice(0, 10);
      const tasks = (a.tasks || []).map(String).slice(0, 3); while (tasks.length < 3) tasks.push('');
      const ex = await db.from('journal').select('*').eq('date', prev).maybeSingle();
      return check(await db.from('journal').upsert({ ...(ex.data || {}), user_id: uid, date: prev, tomorrow: tasks, updated_at: new Date().toISOString() }), `задачи на ${a.date}`);
    }
    case 'remember':
      return check(await db.from('ai_memory').insert({ user_id: uid, fact: String(a.fact).slice(0, 300) }), 'запомнил');
    case 'forget':
      return check(await db.from('ai_memory').delete().eq('id', a.id), 'забыл');
  }
  return fail('неизвестная команда');
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const auth = req.headers.get('Authorization');
  if (!auth) return json({ error: 'auth' }, 401);

  const db = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const admin = createClient(SUPABASE_URL, SERVICE, { auth: { persistSession: false } });
  const { data: { user } } = await db.auth.getUser();
  if (!user) return json({ error: 'auth' }, 401);

  const body = await req.json().catch(() => ({}));
  const now = nowTZ();
  const role = await admin.from('app_roles').select('role').eq('user_id', user.id).maybeSingle();
  const owner = role.data?.role === 'owner';
  const usage = await admin.from('ai_usage').select('count').eq('user_id', user.id).eq('day', now.date).maybeSingle();
  const used = usage.data?.count || 0;
  const limit = owner ? null : DAILY_LIMIT;

  if (body.action === 'status') return json({ owner, used, limit, ready: !!GEMINI_KEY, email: user.email });
  if (!GEMINI_KEY) return json({ error: 'no_key', owner, used, limit }, 503);
  const message = String(body.message || '').trim().slice(0, 2000);
  if (!message) return json({ error: 'empty' }, 400);
  if (!owner && used >= DAILY_LIMIT) return json({ error: 'limit', owner, used, limit }, 429);
  await admin.from('ai_usage').upsert({ user_id: user.id, day: now.date, count: used + 1 });

  // ---- данные пользователя (через RLS) ----
  const in14 = (() => { const d = new Date(now.date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 14); return d.toISOString().slice(0, 10); })();
  const ago7 = (() => { const d = new Date(now.date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 7); return d.toISOString().slice(0, 10); })();
  const [prof, blocks, rems, ovs, skills, journal, mem, hist, checks, mocks, unis] = await Promise.all([
    db.from('profiles').select('name').maybeSingle(),
    db.from('schedule_blocks').select('id,day_type,start_time,end_time,title,kind,area,steps_text').eq('deleted', false).order('start_time'),
    db.from('reminders').select('id,title,time,days,date,active'),
    db.from('day_overrides').select('date,mode,note,blocks').gte('date', now.date).lte('date', in14),
    db.from('skills').select('name,months,daily_minutes,start_date').eq('active', true),
    db.from('journal').select('date,went_well,went_bad,tomorrow').gte('date', ago7).order('date', { ascending: false }).limit(7),
    db.from('ai_memory').select('id,fact').order('created_at'),
    db.from('ai_messages').select('role,content').order('created_at', { ascending: false }).limit(20),
    db.from('checks').select('date,done').gte('date', ago7).eq('done', true),
    owner ? db.from('mock_tests').select('date,listening,reading,writing,speaking').order('date') : Promise.resolve({ data: [] }),
    owner ? db.from('universities').select('name,country,deadline,docs_status,category') : Promise.resolve({ data: [] }),
  ]);
  const doneByDay: Record<string, number> = {}; (checks.data || []).forEach((c: { date: string }) => { doneByDay[c.date] = (doneByDay[c.date] || 0) + 1; });

  const snapshot = {
    profile: prof.data, schedule: blocks.data, reminders: rems.data, day_overrides_next_14_days: ovs.data, skills: skills.data,
    journal_last_7_days: journal.data, checked_steps_per_day_last_7: doneByDay,
    ...(owner ? { ielts_mock_tests: mocks.data, universities: unis.data } : {}),
  };

  const system = `Ты — ИИ-помощник в приложении «Мой день». Пользователь: ${prof.data?.name || 'без имени'}.
Сейчас: ${now.date} (${now.weekday}), ${now.time}, часовой пояс ${TZ}.
Говори по-русски, дружелюбно, коротко и по делу, без давления. Поддерживай, если день не получился.
Ты можешь МЕНЯТЬ данные пользователя только через функции. Правила:
- «Сегодня/в такой-то день не могу заниматься» → set_day_off на эту дату (распорядок не удаляй).
- Разовое изменение одного дня (появилась работа, перенести блок только сегодня) → set_day_plan с ПОЛНЫМ списком блоков на этот день: возьми обычный распорядок этого типа дня и измени нужное.
- Постоянные изменения → add_block / update_block / delete_block (day_type: weekday = пн–пт, saturday, sunday).
- Напоминания → add_reminder / update_reminder / delete_reminder (days: 0=вс … 6=сб).
- Важные долгие факты о человеке (работа, цели, привычки) → remember. Не запоминай мелочи.
- Если просьба неясная или опасная для данных (удалить всё) — сначала уточни.
- После изменений кратко перечисли, что сделал. Время в формате HH:MM.
${owner ? 'Это ВЛАДЕЛЕЦ приложения: у него план подготовки к IELTS 6.5 (блоки kind ielts1/ielts2/mock и т. п. наполняются заданиями автоматически). Помогай с IELTS, учёбой и поступлением.' : ''}
Долгая память о пользователе:
${(mem.data || []).map((m: { id: string; fact: string }) => `- [${m.id}] ${m.fact}`).join('\n') || '(пока пусто)'}
Данные пользователя (JSON):
${JSON.stringify(snapshot).slice(0, 24000)}
${body.context ? `План на сегодня и завтра, как его видит пользователь в приложении:\n${String(body.context).slice(0, 6000)}` : ''}`;

  // deno-lint-ignore no-explicit-any
  const contents: any[] = (hist.data || []).reverse().map((m: { role: string; content: string }) => ({ role: m.role, parts: [{ text: m.content }] }));
  contents.push({ role: 'user', parts: [{ text: message }] });

  const actions: string[] = []; let reply = ''; let usedModel = MODEL;
  try {
    for (let round = 0; round < 6; round++) {
      const { data, model } = await gemini({ systemInstruction: { parts: [{ text: system }] }, contents, tools: TOOLS, generationConfig: { temperature: 0.6, maxOutputTokens: 1500 } });
      usedModel = model;
      const content = data.candidates?.[0]?.content;
      if (!content?.parts) { reply = 'Не получилось ответить, попробуй переформулировать.'; break; }
      contents.push(content); // целиком, вместе с подписями мыслей модели
      // deno-lint-ignore no-explicit-any
      const calls = content.parts.filter((p: any) => p.functionCall);
      // deno-lint-ignore no-explicit-any
      const text = content.parts.filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join('').trim();
      if (!calls.length) { reply = text; break; }
      // deno-lint-ignore no-explicit-any
      const responses: any[] = [];
      for (const c of calls) {
        const r = await runTool(db, user.id, c.functionCall.name, c.functionCall.args || {});
        if (r.ok) actions.push(r.info);
        responses.push({ functionResponse: { name: c.functionCall.name, response: r } });
      }
      contents.push({ role: 'user', parts: responses });
    }
  } catch (e) {
    await admin.from('ai_usage').upsert({ user_id: user.id, day: now.date, count: used }); // не списываем неудачный запрос
    return json({ error: 'gemini', detail: String((e as Error).message || e), owner, used, limit }, 502);
  }
  if (!reply) reply = actions.length ? 'Готово ✅' : 'Хм, не уверен, что понял. Можешь сказать иначе?';

  await db.from('ai_messages').insert([{ user_id: user.id, role: 'user', content: message }, { user_id: user.id, role: 'model', content: reply }]);
  return json({ reply, actions, changed: actions.length > 0, owner, used: used + 1, limit, model: usedModel });
});
