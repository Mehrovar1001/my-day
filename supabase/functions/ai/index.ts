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
const FALLBACKS = (Deno.env.get('GEMINI_FALLBACKS') || 'gemini-3.8-flash,gemini-3.7-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash,gemini-3.6-flash').split(',').map(x => x.trim()).filter(Boolean);
const MODELS = [MODEL, ...FALLBACKS.filter(m => m !== MODEL)];
// модели, которые пользователь может выбрать сам (выбранная пробуется первой, затем цепочка выше)
const CHOOSABLE = ['gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-pro-preview'];

// Быстрые ответы: минимальное «обдумывание». Если модель не поддерживает параметр — пробуем мягче, потом без него.
const THINK_VARIANTS = (m: string) => m.startsWith('gemini-2.5')
  ? [{ thinkingBudget: 0 }, null]
  : [{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }, null];
const thinkOk: Record<string, number> = {}; // запоминаем рабочий вариант для модели (на время жизни функции)

const skipUntil: Record<string, number> = {}; // модели с исчерпанным лимитом/перегрузкой пропускаем на время

// deno-lint-ignore no-explicit-any
async function gemini(payload: any, log: string[] = [], first?: string): Promise<{ data: any; model: string }> {
  let lastErr = '';
  const order = first && CHOOSABLE.includes(first) ? [first, ...MODELS.filter(m => m !== first)] : [...MODELS];
  const chosen = order[0];
  for (const m of order) {
    if ((skipUntil[m] || 0) > Date.now() && m !== order[order.length - 1] && !(m === chosen && first)) { log.push(`${m}: skip`); continue; }
    const variants = THINK_VARIANTS(m);
    let v = thinkOk[m] ?? 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      const think = variants[v];
      const body = { ...payload, generationConfig: { ...payload.generationConfig, ...(think ? { thinkingConfig: think } : {}) } };
      const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 9000);
      const t0 = Date.now();
      let res: Response; let data: any = {};
      try {
        res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY! }, body: JSON.stringify(body), signal: ctrl.signal,
        });
        data = await res.json().catch(() => ({}));
      } catch (_e) {
        clearTimeout(timer); lastErr = 'timeout'; log.push(`${m}: timeout`); skipUntil[m] = Date.now() + 60000; break;
      }
      clearTimeout(timer);
      log.push(`${m}${think ? ' ' + JSON.stringify(think) : ''}: ${res.status} ${Date.now() - t0}ms`);
      if (res.ok) { thinkOk[m] = v; return { data, model: m }; }
      lastErr = data?.error?.message || `Gemini ${res.status}`;
      if (res.status === 400 && /think/i.test(lastErr) && v < variants.length - 1) { v++; thinkOk[m] = v; continue; }
      if (res.status === 404 || /not found|not supported for generateContent/i.test(lastErr)) { skipUntil[m] = Date.now() + 3600000; break; }
      if (res.status === 400 || res.status === 401 || res.status === 403) throw new Error(lastErr);
      if (res.status === 429) { // лимит: ждём до сброса (Google пишет «retry in …»), минимум минуту
        const h = /retry in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/.exec(lastErr);
        const ms = h ? ((+(h[1] || 0)) * 3600 + (+(h[2] || 0)) * 60 + (+(h[3] || 0))) * 1000 : 60000;
        skipUntil[m] = Date.now() + Math.max(60000, ms); break;
      }
      if (/high demand|overloaded/i.test(lastErr)) { skipUntil[m] = Date.now() + 45000; break; }
      if (res.status >= 500 && attempt === 0) { await new Promise(r => setTimeout(r, 400)); continue; }
      break;
    }
  }
  const err = new Error(lastErr) as Error & { log?: string[] }; err.log = log; throw err;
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
    { name: 'write_journal', description: 'Записать дневник за дату: что получилось, что нет, благодарности.', parameters: { type: 'OBJECT', properties: {
      date: S('YYYY-MM-DD'), went_well: S('Что получилось'), went_bad: S('Что не получилось'), gratitude: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['date'] } },
    { name: 'add_mock_test', description: 'Записать баллы пробного теста IELTS (0–9, шаг 0.5).', parameters: { type: 'OBJECT', properties: {
      date: S('YYYY-MM-DD'), listening: { type: 'NUMBER' }, reading: { type: 'NUMBER' }, writing: { type: 'NUMBER' }, speaking: { type: 'NUMBER' } }, required: ['date'] } },
    { name: 'add_university', description: 'Добавить вуз или стипендию в список.', parameters: { type: 'OBJECT', properties: {
      name: S('Название'), country: S('Страна'), scholarship: S('Стипендия'), deadline: S('YYYY-MM-DD'), category: S('Категория', { enum: ['dream', 'real', 'safe'] }), notes: S('Заметки') }, required: ['name'] } },
    { name: 'set_name', description: 'Изменить имя пользователя в профиле.', parameters: { type: 'OBJECT', properties: { name: S('Имя') }, required: ['name'] } },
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
    case 'write_journal': {
      if (!isDate(a.date)) return fail('неверная дата');
      const ex = await db.from('journal').select('*').eq('date', a.date).maybeSingle();
      const row = { ...(ex.data || {}), user_id: uid, date: a.date, updated_at: new Date().toISOString() } as Record<string, unknown>;
      if (a.went_well !== undefined) row.went_well = String(a.went_well).slice(0, 1000);
      if (a.went_bad !== undefined) row.went_bad = String(a.went_bad).slice(0, 1000);
      if (Array.isArray(a.gratitude)) { const g = a.gratitude.map(String).slice(0, 3); while (g.length < 3) g.push(''); row.gratitude = g; }
      return check(await db.from('journal').upsert(row), `дневник за ${a.date}`);
    }
    case 'add_mock_test': {
      if (!isDate(a.date)) return fail('неверная дата');
      const band = (x: unknown) => (x === undefined || x === null || isNaN(Number(x)) ? null : Math.max(0, Math.min(9, Math.round(Number(x) * 2) / 2)));
      return check(await db.from('mock_tests').insert({ user_id: uid, date: a.date, listening: band(a.listening), reading: band(a.reading), writing: band(a.writing), speaking: band(a.speaking) }), `пробник ${a.date}`);
    }
    case 'add_university':
      return check(await db.from('universities').insert({ user_id: uid, name: String(a.name).slice(0, 120), country: a.country || null, scholarship: a.scholarship || null,
        deadline: isDate(a.deadline) ? a.deadline : null, category: ['dream', 'real', 'safe'].includes(a.category) ? a.category : 'real', notes: a.notes || null, docs_status: 'not_started' }), `вуз «${a.name}»`);
    case 'set_name':
      return check(await db.from('profiles').update({ name: String(a.name).slice(0, 60), updated_at: new Date().toISOString() }).eq('id', uid), `имя: ${a.name}`);
  }
  return fail('неизвестная команда');
}

const DIAG_TOKEN = Deno.env.get('AI_DIAG_TOKEN'); // временная самопроверка (секрет задаёт разработчик; без него режим выключен)

// deno-lint-ignore no-explicit-any
function buildSystem(o: { name?: string; now: ReturnType<typeof nowTZ>; owner: boolean; memory: any[]; snapshot: unknown; context?: string; otherChats?: string }) {
  return `Ты — ИИ-помощник в приложении «Мой день». Пользователь: ${o.name || 'без имени'}.
Сейчас: ${o.now.date} (${o.now.weekday}), ${o.now.time}, часовой пояс ${TZ}.
Отвечай сразу, по-русски, дружелюбно, коротко (1–4 предложения) и по делу, без давления. Поддерживай, если день не получился.
Ты можешь МЕНЯТЬ данные пользователя только через функции. Правила:
- «Сегодня/в такой-то день не могу заниматься», «сегодня занят, освободи день» → set_day_off на эту дату (распорядок не удаляй).
- «Перенеси дела на завтра» → set_day_off на сегодня и set_tasks_for_day на завтра с главными делами сегодняшнего дня.
- Разовое изменение одного дня (появилась работа, перенести блок только сегодня) → set_day_plan с ПОЛНЫМ списком блоков на этот день: возьми обычный распорядок этого типа дня и измени нужное.
- Постоянные изменения → add_block / update_block / delete_block (day_type: weekday = пн–пт, saturday, sunday).
- Напоминания → add_reminder / update_reminder / delete_reminder (days: 0=вс … 6=сб).
- Важные долгие факты о человеке (работа, цели, расписание, привычки, предпочтения, имена близких) → remember. Память общая для ВСЕХ чатов, поэтому запоминай всё, что пригодится потом. Не дублируй уже записанное.
- Дневник → write_journal; баллы пробника → add_mock_test; новый вуз → add_university; имя → set_name.
- Если просьба неясная или опасная для данных (удалить всё) — сначала уточни.
- После изменений кратко перечисли, что сделал. Время в формате HH:MM. Не выдумывай id — бери их из данных.
${o.owner ? 'Это ВЛАДЕЛЕЦ приложения: у него план подготовки к IELTS 6.5 (блоки kind ielts1/ielts2/mock и т. п. наполняются заданиями автоматически). Помогай с IELTS, учёбой и поступлением.' : ''}
Долгая память о пользователе:
${(o.memory || []).map((m: { id: string; fact: string }) => `- [${m.id}] ${m.fact}`).join('\n') || '(пока пусто)'}
${o.otherChats ? `Недавние разговоры в других чатах (для связи между чатами):\n${o.otherChats}\n` : ''}Данные пользователя (JSON):
${JSON.stringify(o.snapshot).slice(0, 12000)}
${o.context ? `План на сегодня и завтра, как его видит пользователь в приложении:\n${String(o.context).slice(0, 5000)}` : ''}`;
}

// Диалог с Gemini: до 5 раундов вызова функций
// deno-lint-ignore no-explicit-any
async function converse(system: string, contents: any[], db: any, uid: string, first?: string) {
  const actions: string[] = []; const log: string[] = []; let reply = ''; let model = first || MODEL;
  for (let round = 0; round < 5; round++) {
    const r = await gemini({ systemInstruction: { parts: [{ text: system }] }, contents, tools: TOOLS, generationConfig: { temperature: 0.5, maxOutputTokens: 1200 } }, log, round === 0 ? first : model);
    model = r.model;
    const cand = r.data.candidates?.[0]; const content = cand?.content;
    if (!content?.parts?.length) { reply = cand?.finishReason === 'SAFETY' ? 'Не могу ответить на это. Давай о другом?' : ''; break; }
    contents.push(content); // целиком, вместе с подписями мыслей модели
    // deno-lint-ignore no-explicit-any
    const calls = content.parts.filter((p: any) => p.functionCall);
    // deno-lint-ignore no-explicit-any
    const text = content.parts.filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join('').trim();
    if (!calls.length) { reply = text; break; }
    // deno-lint-ignore no-explicit-any
    const responses: any[] = [];
    for (const c of calls) {
      const res = await runTool(db, uid, c.functionCall.name, c.functionCall.args || {});
      if (res.ok) actions.push(res.info);
      log.push(`tool ${c.functionCall.name}: ${res.ok ? 'ok' : 'fail'} ${res.info}`);
      responses.push({ functionResponse: { name: c.functionCall.name, response: res } });
    }
    contents.push({ role: 'user', parts: responses });
  }
  if (!reply) reply = actions.length ? 'Готово ✅' : 'Хм, не уверен, что понял. Можешь сказать иначе?';
  return { reply, actions, model, log };
}

// Поддельная база для самопроверки: принимает любые запросы и ничего не пишет
function fakeDb(log: string[]) {
  // deno-lint-ignore no-explicit-any
  const mk = (path: string): any => new Proxy(function () {}, {
    get(_t, k) {
      if (k === 'then') return (res: (v: unknown) => void) => res({ data: [{ id: 'fake' }], error: null });
      return (...a: unknown[]) => { if (['insert', 'upsert', 'update', 'delete'].includes(String(k))) log.push(`${path}.${String(k)} ${JSON.stringify(a[0] ?? '').slice(0, 220)}`); return mk(`${path}.${String(k)}`); };
    },
  });
  return { from: (t: string) => mk(t) };
}

async function diag() {
  const now = nowTZ();
  const schedule = [
    ['b1', 'weekday', '07:00', '07:30', 'Утро без телефона', 'morning', 'mind'], ['b2', 'weekday', '08:00', '15:00', 'Школа', 'school', 'other'],
    ['b3', 'weekday', '16:00', '17:50', 'IELTS блок 1', 'ielts1', 'ielts'], ['b4', 'weekday', '17:50', '18:30', 'Спорт', 'sport', 'sport'],
    ['b5', 'weekday', '19:00', '20:40', 'IELTS блок 2', 'ielts2', 'ielts'], ['b6', 'weekday', '21:40', '22:10', 'Книга', 'book', 'books'],
  ].map(([id, day_type, start_time, end_time, title, kind, area]) => ({ id, day_type, start_time, end_time, title, kind, area }));
  const snapshot = { profile: { name: 'Тест' }, schedule, reminders: [], day_overrides_next_14_days: [] };
  const system = buildSystem({ name: 'Тест', now, owner: true, memory: [], snapshot });
  const prompts = ['Привет', 'Сегодня я занят. Переведи мои дела на завтра, чтоб сегодня был свободный день'];
  const out = [];
  for (const q of prompts) {
    const writes: string[] = []; const t0 = Date.now();
    try {
      const r = await converse(system, [{ role: 'user', parts: [{ text: q }] }], fakeDb(writes), '00000000-0000-0000-0000-000000000000');
      out.push({ q, ms: Date.now() - t0, model: r.model, reply: r.reply, actions: r.actions, writes, log: r.log });
    } catch (e) { out.push({ q, ms: Date.now() - t0, error: String((e as Error).message || e).slice(0, 300), log: (e as { log?: string[] }).log }); }
  }
  // список доступных моделей (только названия)
  const lm = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': GEMINI_KEY! } }).then(r => r.json()).catch(() => ({}));
  // deno-lint-ignore no-explicit-any
  const models = (lm.models || []).map((m: any) => m.name.replace('models/', '')).filter((n: string) => /flash|hydrogen|pro|carbon|argon/.test(n));
  return { now, models_chain: MODELS, available: models, results: out };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const body = await req.json().catch(() => ({}));
  if (body.action === 'diag') {
    if (!DIAG_TOKEN || body.token !== DIAG_TOKEN || !GEMINI_KEY) return json({ error: 'forbidden' }, 403);
    return json(await diag());
  }
  const auth = req.headers.get('Authorization');
  if (!auth) return json({ error: 'auth' }, 401);

  const db = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const admin = createClient(SUPABASE_URL, SERVICE, { auth: { persistSession: false } });
  const { data: { user } } = await db.auth.getUser();
  if (!user) return json({ error: 'auth' }, 401);

  const now = nowTZ();
  const [role, usage] = await Promise.all([
    admin.from('app_roles').select('role').eq('user_id', user.id).maybeSingle(),
    admin.from('ai_usage').select('count').eq('user_id', user.id).eq('day', now.date).maybeSingle(),
  ]);
  if (role.error || usage.error) console.error('roles/usage', role.error?.message, usage.error?.message);
  const owner = role.data?.role === 'owner';
  const used = usage.data?.count || 0;
  const limit = owner ? null : DAILY_LIMIT;

  if (body.action === 'status') return json({ owner, used, limit, ready: !!GEMINI_KEY, email: user.email, models: CHOOSABLE, default: MODEL });
  if (!GEMINI_KEY) return json({ error: 'no_key', owner, used, limit }, 503);
  if (!owner && used >= DAILY_LIMIT) return json({ error: 'limit', owner, used, limit }, 429);

  // ---- «Собрать память из чатов»: ИИ перечитывает переписку и записывает важные факты ----
  if (body.action === 'distill') {
    const [msgs, mem0, prof0] = await Promise.all([
      db.from('ai_messages').select('role,content,created_at').order('created_at', { ascending: false }).limit(120),
      db.from('ai_memory').select('id,fact').order('created_at'),
      db.from('profiles').select('name').maybeSingle(),
    ]);
    const talk = (msgs.data || []).reverse().map((m: { role: string; content: string }) => `${m.role === 'user' ? 'Пользователь' : 'Помощник'}: ${m.content.slice(0, 400)}`).join('\n');
    if (!talk.trim()) return json({ reply: 'Пока нечего запоминать — поговори со мной в чате, и я всё учту.', actions: [], changed: false, owner, used, limit });
    const sys = `Ты — память помощника «Мой день». Пользователь: ${prof0.data?.name || 'без имени'}. Сегодня ${now.date}.
Прочитай переписку и вызови remember для КАЖДОГО устойчивого и полезного на будущее факта о пользователе: цели, учёба, работа, расписание, привычки, предпочтения, трудности, важные люди и даты.
Не запоминай разовые просьбы, приветствия и сами вопросы. Не повторяй уже записанное. Максимум 10 фактов, каждый — одно короткое предложение в третьем лице.
Уже записано:
${(mem0.data || []).map((m: { fact: string }) => '- ' + m.fact).join('\n') || '(пусто)'}
После записи ответь одним предложением, сколько фактов добавил.`;
    try {
      const rr = await converse(sys, [{ role: 'user', parts: [{ text: `Переписка:\n${talk.slice(-14000)}` }] }], db, user.id);
      if (!owner) await admin.from('ai_usage').upsert({ user_id: user.id, day: now.date, count: used + 1 });
      return json({ reply: rr.reply, actions: rr.actions, changed: false, owner, used: owner ? used : used + 1, limit, model: rr.model });
    } catch (e) {
      const msg = String((e as Error).message || e);
      return json({ error: /high demand|overloaded|timeout|unavailable|429|quota/i.test(msg) ? 'busy' : 'gemini', detail: msg, owner, used, limit }, 502);
    }
  }

  const message = String(body.message || '').trim().slice(0, 2000);
  if (!message) return json({ error: 'empty' }, 400);

  // ---- чат ----
  let chatId: string | null = typeof body.chat_id === 'string' ? body.chat_id : null;
  let chatTitle = '';
  if (chatId) {
    const c = await db.from('ai_chats').select('id,title').eq('id', chatId).maybeSingle();
    if (!c.data) chatId = null; else chatTitle = c.data.title;
  }
  const first = typeof body.model === 'string' && CHOOSABLE.includes(body.model) ? body.model : undefined;

  // ---- данные пользователя (через RLS) ----
  const shift = (n: number) => { const d = new Date(now.date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const [prof, blocks, rems, ovs, skills, journal, mem, hist, checks, mocks, unis] = await Promise.all([
    db.from('profiles').select('name').maybeSingle(),
    db.from('schedule_blocks').select('id,day_type,start_time,end_time,title,kind,area,steps_text').eq('deleted', false).order('start_time'),
    db.from('reminders').select('id,title,time,days,date,active'),
    db.from('day_overrides').select('date,mode,note,blocks').gte('date', now.date).lte('date', shift(14)),
    db.from('skills').select('name,months,daily_minutes,start_date').eq('active', true),
    db.from('journal').select('date,went_well,went_bad,tomorrow').gte('date', shift(-7)).order('date', { ascending: false }).limit(7),
    db.from('ai_memory').select('id,fact').order('created_at'),
    chatId ? db.from('ai_messages').select('role,content,created_at').eq('chat_id', chatId).order('created_at', { ascending: false }).limit(14) : Promise.resolve({ data: [] }),
    db.from('checks').select('date,done').gte('date', shift(-7)).eq('done', true),
    owner ? db.from('mock_tests').select('date,listening,reading,writing,speaking').order('date') : Promise.resolve({ data: [] }),
    owner ? db.from('universities').select('name,country,deadline,docs_status,category') : Promise.resolve({ data: [] }),
  ]);
  const doneByDay: Record<string, number> = {}; (checks.data || []).forEach((c: { date: string }) => { doneByDay[c.date] = (doneByDay[c.date] || 0) + 1; });
  const snapshot = {
    profile: prof.data, schedule: blocks.data, reminders: rems.data, day_overrides_next_14_days: ovs.data, skills: skills.data,
    journal_last_7_days: journal.data, checked_steps_per_day_last_7: doneByDay,
    ...(owner ? { ielts_mock_tests: mocks.data, universities: unis.data } : {}),
  };
  const others = await db.from('ai_chats').select('id,title,updated_at').order('updated_at', { ascending: false }).limit(8);
  const otherChats = (others.data || []).filter((c: { id: string }) => c.id !== chatId).slice(0, 6)
    .map((c: { title: string; updated_at: string }) => `- «${c.title}» (${String(c.updated_at).slice(0, 10)})`).join('\n');
  const system = buildSystem({ name: prof.data?.name, now, owner, memory: mem.data || [], snapshot, context: body.context, otherChats });

  // история: старые → новые; первая реплика должна быть от пользователя
  // deno-lint-ignore no-explicit-any
  let contents: any[] = (hist.data || []).reverse().map((m: { role: string; content: string }) => ({ role: m.role, parts: [{ text: m.content }] }));
  while (contents.length && contents[0].role !== 'user') contents.shift();
  contents.push({ role: 'user', parts: [{ text: message }] });

  let r;
  try { r = await converse(system, contents, db, user.id, first); }
  catch (e) {
    const msg = String((e as Error).message || e);
    console.error('gemini', msg);
    return json({ error: /high demand|overloaded|timeout|unavailable|429|quota/i.test(msg) ? 'busy' : 'gemini', detail: msg, owner, used, limit }, 502);
  }

  // считаем только успешные запросы
  if (!owner) await admin.from('ai_usage').upsert({ user_id: user.id, day: now.date, count: used + 1 });
  const t = Date.now();
  if (!chatId) {
    chatTitle = message.replace(/\s+/g, ' ').slice(0, 48) + (message.length > 48 ? '…' : '');
    const c = await db.from('ai_chats').insert({ user_id: user.id, title: chatTitle }).select('id').single();
    chatId = c.data?.id || null;
  } else await db.from('ai_chats').update({ updated_at: new Date(t).toISOString() }).eq('id', chatId);
  await db.from('ai_messages').insert([
    { user_id: user.id, chat_id: chatId, role: 'user', content: message, created_at: new Date(t).toISOString() },
    { user_id: user.id, chat_id: chatId, role: 'model', content: r.reply, model: r.model, created_at: new Date(t + 1).toISOString() },
  ]);
  return json({ reply: r.reply, actions: r.actions, changed: r.actions.length > 0, owner, used: owner ? used : used + 1, limit, model: r.model, chat_id: chatId, title: chatTitle });
});
