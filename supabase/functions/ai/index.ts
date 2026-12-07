// Edge Function «ai»: ИИ-помощник «Мой день» на Gemini.
// Ключ Gemini хранится ТОЛЬКО здесь, в секретах Supabase (GEMINI_API_KEY), и никогда не попадает в браузер.
// Все изменения данных идут от имени вошедшего пользователя через Row Level Security —
// ИИ физически не может прочитать или изменить чужие данные.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { applyDayChanges, type Block } from './shift.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY');
const MODEL = Deno.env.get('GEMINI_MODEL') || 'gemini-4-hydrogen';
// Сначала самые умные (флагманы, Pro, полные Flash), и только в самом крайнем случае — lite-модели
const SMART_CHAIN = [
  'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon', 'gemini-3.1-pro-preview',
  'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash',
  'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite',
];
const FAST_CHAIN = [
  'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash',
  'gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen',
];
const ENV_FALLBACKS = (Deno.env.get('GEMINI_FALLBACKS') || '').split(',').map(x => x.trim()).filter(Boolean);
const uniq = (arr: string[]) => [...new Set(arr.filter(Boolean))];
const isLite = (m: string) => /lite/i.test(m);
// Всегда ставим сильные модели выше lite, даже если в старом секрете GEMINI_FALLBACKS lite был впереди
const MODELS = uniq([
  MODEL,
  ...SMART_CHAIN.filter(m => !isLite(m)),
  ...ENV_FALLBACKS.filter(m => !isLite(m)),
  ...SMART_CHAIN.filter(isLite),
  ...ENV_FALLBACKS.filter(isLite),
]);
// модели, которые пользователь может выбрать сам (выбранная пробуется первой, затем умная цепочка выше)
const CHOOSABLE = [
  'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon', 'gemini-3.1-pro-preview',
  'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash',
  'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite',
];

// Для живого чата и разбора ошибок включаем полноценное глубокое рассуждение (deep),
// а для фоновых писем/отчётов оставляем быстрый режим (fast), чтобы беречь квоту умных моделей.
const THINK_VARIANTS = (m: string, effort: 'deep' | 'fast' = 'deep') => {
  if (effort === 'fast') {
    return m.startsWith('gemini-2.5')
      ? [{ thinkingBudget: 0 }, null]
      : [{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }, null];
  }
  return m.startsWith('gemini-2.5')
    ? [{ thinkingBudget: 2048 }, { thinkingBudget: 1024 }, null]
    : [{ thinkingLevel: 'medium' }, { thinkingLevel: 'high' }, { thinkingLevel: 'low' }, null];
};
const thinkOk: Record<string, number> = {}; // запоминаем рабочий вариант для пары модель:режим

const skipUntil: Record<string, number> = {}; // модели с исчерпанным лимитом/перегрузкой пропускаем на время

// deno-lint-ignore no-explicit-any
async function gemini(payload: any, log: string[] = [], first?: string, effort: 'deep' | 'fast' = 'deep'): Promise<{ data: any; model: string }> {
  let lastErr = '';
  const baseChain = effort === 'fast' ? FAST_CHAIN : MODELS;
  const order = first && CHOOSABLE.includes(first) ? [first, ...baseChain.filter(m => m !== first)] : [...baseChain];
  const chosen = order[0];
  for (const m of order) {
    if ((skipUntil[m] || 0) > Date.now() && m !== order[order.length - 1] && !(m === chosen && first)) { log.push(`${m}: skip`); continue; }
    const variants = THINK_VARIANTS(m, effort);
    const tkKey = `${m}:${effort}`;
    let v = thinkOk[tkKey] ?? 0;
    for (let attempt = 0; attempt < 5; attempt++) {
      const think = variants[v];
      const body = { ...payload, generationConfig: { ...payload.generationConfig, ...(think ? { thinkingConfig: think } : {}) } };
      // для глубокого разбора даём больше времени на рассуждение, чтобы модель проверяла все детали и ошибки
      const timeoutMs = effort === 'deep' ? (m === order[0] ? 36000 : 24000) : (m === order[0] ? 24000 : 16000);
      const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), timeoutMs);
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
      log.push(`${m}${think ? ' ' + JSON.stringify(think) : ''}: ${res.status} ${Date.now() - t0}ms${res.ok ? '' : ' ' + String(data?.error?.message || '').slice(0, 90)}`);
      if (res.ok) { thinkOk[tkKey] = v; return { data, model: m }; }
      lastErr = data?.error?.message || `Gemini ${res.status}`;
      if (res.status === 400 && /think/i.test(lastErr) && v < variants.length - 1) { v++; thinkOk[tkKey] = v; continue; }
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
const b64 = (u8: Uint8Array) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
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
    { name: 'change_days', description: 'Изменить блоки ТОЛЬКО на конкретные даты (сегодня, завтра, послезавтра, несколько дней, неделю). Постоянный распорядок НЕ меняется. Следующие блоки сами сдвигаются, время берётся из «Свободного времени».', parameters: { type: 'OBJECT', properties: {
      dates: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Все даты YYYY-MM-DD, на которые действует изменение (например 7 дат для недели)' },
      changes: { type: 'ARRAY', items: { type: 'OBJECT', properties: { block_id: S('id блока из распорядка'), start_time: S('новое начало HH:MM'), end_time: S('новый конец HH:MM'), title: S('новое название'), delete: { type: 'BOOLEAN', description: 'убрать блок в эти дни' }, replace: S('Новое занятие ВМЕСТО этого блока, на том же месте (например «Speaking 30 минут»)') }, required: ['block_id'] } },
      add_blocks: { type: 'ARRAY', items: BLOCK_ITEM, description: 'Новые блоки только на эти даты' },
      fit: { type: 'BOOLEAN', description: 'Сдвигать соседние блоки, чтобы не было наложений (по умолчанию да)' }, note: S('Заметка') }, required: ['dates'] } },
    { name: 'update_block', description: 'Изменить блок ПОСТОЯННОГО распорядка навсегда (на все такие дни впредь). Только если человек явно сказал «всегда», «навсегда», «постоянно», «в расписании», «каждый день теперь».', parameters: { type: 'OBJECT', properties: {
      id: S('id блока'), start_time: S('HH:MM'), end_time: S('HH:MM'), title: S('Название'), area: S('Направление', { enum: AREAS }), steps: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['id'] } },
    { name: 'delete_block', description: 'Удалить блок постоянного распорядка по id.', parameters: { type: 'OBJECT', properties: { id: S('id блока') }, required: ['id'] } },
    { name: 'set_day_off', description: 'Сделать конкретную дату днём отдыха (обычный распорядок не удаляется; день НЕ засчитывается как выполненный; невыполненные шаги и дополнительные дела этого дня сами переносятся на следующий день — отдельно change_days/update_task НЕ вызывай).', parameters: { type: 'OBJECT', properties: { date: S('YYYY-MM-DD'), note: S('Причина/заметка'), keep_tasks: { type: 'BOOLEAN', description: 'true — оставить дополнительные дела на этот день (по умолчанию они переносятся на следующий день)' } }, required: ['date'] } },
    { name: 'set_day_plan', description: 'Задать ОСОБОЕ расписание только на одну дату (например, появилась работа). Передай ПОЛНЫЙ список блоков на этот день.', parameters: { type: 'OBJECT', properties: {
      date: S('YYYY-MM-DD'), note: S('Заметка'), blocks: { type: 'ARRAY', items: BLOCK_ITEM } }, required: ['date', 'blocks'] } },
    { name: 'clear_day_override', description: 'Вернуть обычный распорядок на дату или даты (убрать отдых/особое расписание).', parameters: { type: 'OBJECT', properties: { date: S('YYYY-MM-DD'), dates: { type: 'ARRAY', items: { type: 'STRING' } } } } },
    { name: 'add_reminder', description: 'Добавить напоминание. По умолчанию РАЗОВОЕ: передай date (сегодня, если день не назван). days (0=вс…6=сб) — ТОЛЬКО если человек явно сказал «каждый день», «по будням», «по понедельникам» и т. п.', parameters: { type: 'OBJECT', properties: {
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
    { name: 'add_task', description: 'Добавить ДОПОЛНИТЕЛЬНОЕ дело на дату (например: попробовать программу, посмотреть видео, сходить куда-то). Если время не названо — НЕ передавай start_time: дело само встанет в свободное время дня.', parameters: { type: 'OBJECT', properties: {
      date: S('YYYY-MM-DD'), title: S('Коротко, что сделать'), note: S('Пояснение: что это и зачем, как начать (1–3 предложения)'), url: S('Ссылка, если есть'),
      minutes: { type: 'INTEGER', description: 'Сколько минут займёт (по умолчанию 30)' }, start_time: S('HH:MM, только если пользователь сам назвал время') }, required: ['date', 'title'] } },
    { name: 'delete_task', description: 'Удалить дополнительное дело по id.', parameters: { type: 'OBJECT', properties: { id: S('id дела') }, required: ['id'] } },
    { name: 'web_search', description: 'Найти любую актуальную или учебную информацию в интернете: факты, объяснения тем, IELTS-правила и даты экзаменов, Computer Science, психологию, требования вузов, стипендии, гайды, исследования. Возвращает найденные результаты, текст страниц и источники.', parameters: { type: 'OBJECT', properties: { query: S('Поисковый запрос (на английском для IELTS/CS/международных вузов или на русском для локальных тем)') }, required: ['query'] } },
    { name: 'fetch_url', description: 'Открыть и прочитать текст конкретной веб-страницы по URL (статья, документация, Википедия, гайд, сайт вуза), чтобы глубоко разобрать и объяснить пользователю простым языком.', parameters: { type: 'OBJECT', properties: { url: S('Полная публичная ссылка https://…') }, required: ['url'] } },
    { name: 'mark_steps', description: 'Отметить шаги/дела дня выполненными или снять отметку. ids — короткие номера шагов из плана (s1, s2…).', parameters: { type: 'OBJECT', properties: {
      ids: { type: 'ARRAY', items: { type: 'STRING' } }, done: { type: 'BOOLEAN', description: 'true — сделано, false — снять отметку' } }, required: ['ids'] } },
    { name: 'update_task', description: 'Изменить дополнительное дело по id: перенести на другую дату/время, переименовать, поменять пояснение, ссылку или длительность.', parameters: { type: 'OBJECT', properties: {
      id: S('id дела'), date: S('YYYY-MM-DD'), start_time: S('HH:MM'), minutes: { type: 'INTEGER' }, title: S('Название'), note: S('Пояснение'), url: S('Ссылка') }, required: ['id'] } },
    { name: 'update_university', description: 'Изменить вуз по id (дедлайн, статус документов, категория, заметки, стипендия, страна).', parameters: { type: 'OBJECT', properties: {
      id: S('id вуза'), name: S('Название'), country: S('Страна'), scholarship: S('Стипендия'), deadline: S('YYYY-MM-DD'), category: S('Категория', { enum: ['dream', 'real', 'safe'] }),
      docs_status: S('Документы: не начато, собираю, подано, есть ответ', { enum: ['not_started', 'collecting', 'submitted', 'answer'] }), notes: S('Заметки') }, required: ['id'] } },
    { name: 'delete_university', description: 'Удалить вуз по id.', parameters: { type: 'OBJECT', properties: { id: S('id вуза') }, required: ['id'] } },
    { name: 'delete_mock_test', description: 'Удалить запись пробного теста по id.', parameters: { type: 'OBJECT', properties: { id: S('id пробника') }, required: ['id'] } },
    { name: 'set_skill_active', description: 'Поставить навык на паузу или возобновить (по id).', parameters: { type: 'OBJECT', properties: { id: S('id навыка'), active: { type: 'BOOLEAN' } }, required: ['id', 'active'] } },
    { name: 'set_goal', description: 'Записать главное «зачем» пользователя (его мотивацию), которое показывается в приложении.', parameters: { type: 'OBJECT', properties: { why: S('Текст') }, required: ['why'] } },
    { name: 'set_settings', description: 'Изменить настройки приложения: тема и мотивационные письма.', parameters: { type: 'OBJECT', properties: {
      theme: S('Тема', { enum: ['light', 'dark', 'system'] }), morning_letter: { type: 'BOOLEAN', description: 'Утреннее письмо' }, block_letters: { type: 'BOOLEAN', description: 'Письма в начале блоков' } } } },
    { name: 'set_name', description: 'Изменить имя пользователя в профиле.', parameters: { type: 'OBJECT', properties: { name: S('Имя') }, required: ['name'] } },
    { name: 'schedule_call', description: 'Запланировать звонок или push-уведомление от ИИ пользователю на конкретное время или через N минут. В нужное время придёт уведомление (даже если приложение закрыто), откроется экран входящего звонка с мелодией и ИИ голосом произнесёт message. По умолчанию РАЗОВЫЙ: передай date (сегодня; если время уже прошло — завтра) или in_minutes. days (0=вс…6=сб) — ТОЛЬКО если человек сказал «каждый день», «по будням», «по выходным» и т. п.', parameters: { type: 'OBJECT', properties: {
      kind: S('call — входящий звонок с мелодией и голосом (по умолчанию); notify — push-уведомление', { enum: ['call', 'notify'] }),
      title: S('Короткий заголовок (до 100 символов), например «Пора учить IELTS»'),
      message: S('Живой текст речи без markdown-символов, который ИИ произнесёт голосом при звонке или покажет в уведомлении. Если человек сам продиктовал, что сказать — используй его слова/смысл. Если просил предупредить о делах — перечисли конкретные дела на это время и с чего начать.'),
      time: S('Время HH:MM (Asia/Dushanbe). Необязательно, если передан in_minutes.'),
      in_minutes: { type: 'INTEGER', description: 'Через сколько минут от текущего времени позвонить (например 1, 2, 5, 15, 30). Используй при «через N минут».' },
      date: S('YYYY-MM-DD — для разового звонка'),
      days: { type: 'ARRAY', items: { type: 'INTEGER' }, description: 'Дни недели 0=вс…6=сб (только для повторяющихся)' },
    }, required: ['title', 'message'] } },
    { name: 'call_now', description: 'Позвонить пользователю ПРЯМО СЕЙЧАС прямо в приложении: мгновенно откроется экран входящего звонка с мелодией, и ИИ голосом произнесёт message. Вызывай ВСЕГДА, когда пользователь просит позвонить сейчас, прямо сейчас, набрать его, или проверить звонок.', parameters: { type: 'OBJECT', properties: {
      title: S('Короткий заголовок звонка (до 100 символов)'),
      message: S('Живой текст речи на русском без markdown-символов, который ИИ произнесёт голосом прямо сейчас.'),
    }, required: ['title', 'message'] } },
    { name: 'request_push_permission', description: 'Показать пользователю прямо в приложении запрос разрешения на звонки и уведомления (чтобы звонки приходили даже при закрытом приложении). Вызывай ВСЕГДА, когда пользователь просит спросить у него разрешение / включить уведомления, ИЛИ когда ты ставишь звонок, а уведомления ещё не включены.', parameters: { type: 'OBJECT', properties: {
      note: S('Короткое пояснение для пользователя (необязательно)'),
    } } },
    { name: 'update_call', description: 'Изменить запланированный звонок или уведомление ИИ по id.', parameters: { type: 'OBJECT', properties: {
      id: S('id звонка'), kind: S('call или notify', { enum: ['call', 'notify'] }), title: S('Заголовок'), message: S('Текст речи'),
      time: S('HH:MM'), date: S('YYYY-MM-DD'), days: { type: 'ARRAY', items: { type: 'INTEGER' } }, active: { type: 'BOOLEAN' },
    }, required: ['id'] } },
    { name: 'delete_call', description: 'Отменить (удалить) запланированный звонок или уведомление ИИ по id.', parameters: { type: 'OBJECT', properties: { id: S('id звонка') }, required: ['id'] } },
  ],
}];

const toM = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const toHM = (m: number) => { m = Math.max(0, Math.min(23 * 60 + 55, m)); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
// Свободное время для нового дела: сначала блок «Свободное время», потом любое окно между делами (07:00–22:30)
// deno-lint-ignore no-explicit-any
async function findFreeSlot(db: any, date: string, minutes: number): Promise<string> {
  const dow = new Date(date + 'T00:00:00Z').getUTCDay(); const dayType = dow === 0 ? 'sunday' : dow === 6 ? 'saturday' : 'weekday';
  const [bl, ov, tk] = await Promise.all([
    db.from('schedule_blocks').select('start_time,end_time,title,kind').eq('day_type', dayType).eq('deleted', false),
    db.from('day_overrides').select('mode,blocks').eq('date', date).maybeSingle(),
    db.from('day_tasks').select('start_time,end_time').eq('date', date),
  ]);
  let blocks = ((bl.data || []) as { start_time: string; end_time: string; title: string; kind: string }[]).filter(b => b && isTime(b.start_time) && isTime(b.end_time));
  if (ov.data?.mode === 'custom' && Array.isArray(ov.data.blocks)) blocks = (ov.data.blocks || []).map((b: { start_time: string; end_time: string; title: string }) => ({ ...b, kind: /свобод/i.test(b.title) ? 'free' : 'custom' }));
  if (ov.data?.mode === 'off') blocks = [];
  const tasks = (tk.data || []).filter((t: { start_time: string }) => t && isTime(t.start_time)).map((t: { start_time: string; end_time: string }) => [toM(t.start_time), toM(t.end_time)]);
  const now = nowTZ(); const earliest = date === now.date ? Math.ceil((toM(now.time) + 10) / 5) * 5 : 7 * 60;
  const isFree = (b: { kind: string; title: string }) => b.kind === 'free' || /свобод|free/i.test(b.title);
  // еда и отдых — тоже заняты: дела ставим в «Свободное время» или в окна между блоками
  const busy = [...blocks.filter(b => !isFree(b)).map(b => [toM(b.start_time), toM(b.end_time)]), ...tasks];
  const fits = (s: number, e: number, list: number[][]) => list.every(([a, b]) => e <= a || s >= b);
  const tryWindow = (ws: number, we: number, list: number[][]) => { for (let s = Math.max(ws, earliest); s + minutes <= we; s += 5) if (fits(s, s + minutes, list)) return s; return -1; };
  for (const b of blocks.filter(isFree).sort((x, y) => x.start_time.localeCompare(y.start_time))) {
    const s = tryWindow(toM(b.start_time), toM(b.end_time), tasks); if (s >= 0) return toHM(s);
  }
  const s = tryWindow(7 * 60, 22 * 60 + 30, busy); if (s >= 0) return toHM(s);
  return toHM(Math.max(earliest, 20 * 60));
}
// у каждого действия — причина «почему» (для истории пользователя)
for (const f of TOOLS[0].functionDeclarations as { parameters: { properties: Record<string, unknown> } }[]) {
  f.parameters.properties.reason = { type: 'STRING', description: 'Коротко, почему ты делаешь это изменение (покажется в истории пользователя)' };
}
const isTime = (t: unknown) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const isDate = (d: unknown) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const area = (a: unknown) => (AREAS.includes(String(a)) ? String(a) : 'other');
const steps = (s: unknown) => Array.isArray(s) ? s.map(String).filter(Boolean).slice(0, 15).join('\n') : null;

// Автопроверка постоянного расписания после любого изменения: ловит наложения, дубли еды и спорт сразу после еды
// deno-lint-ignore no-explicit-any
async function auditScheduleDay(db: any, dayTypes: string[]): Promise<string | undefined> {
  const uniqTypes = [...new Set(dayTypes.filter(Boolean))];
  if (!uniqTypes.length) return undefined;
  const r = await db.from('schedule_blocks').select('id,day_type,start_time,end_time,title,kind').in('day_type', uniqTypes).eq('deleted', false).order('start_time');
  const all = (r.data || []) as { id: string; day_type: string; start_time: string; end_time: string; title: string; kind?: string }[];
  const issues: string[] = [];
  const lbl: Record<string, string> = { weekday: 'будни', saturday: 'суббота', sunday: 'воскресенье' };
  for (const dt of uniqTypes) {
    const day = all.filter(b => b.day_type === dt && isTime(b.start_time) && isTime(b.end_time)).sort((a, b) => toM(a.start_time) - toM(b.start_time));
    for (let i = 0; i < day.length; i++) {
      for (let j = i + 1; j < day.length; j++) {
        const a = day[i], b = day[j];
        if (toM(a.end_time) > toM(b.start_time)) {
          issues.push(`НАЛОЖЕНИЕ (${lbl[dt] || dt}): «${a.title}» (${a.start_time}–${a.end_time}, id ${a.id}) пересекается с «${b.title}» (${b.start_time}–${b.end_time}, id ${b.id})`);
        }
      }
    }
    const dinners = day.filter(b => /ужин/i.test(b.title));
    if (dinners.length > 1) issues.push(`ДУБЛЬ УЖИНА (${lbl[dt] || dt}): ${dinners.map(b => `«${b.title}» ${b.start_time}–${b.end_time} (id ${b.id})`).join(' и ')}`);
    const lunches = day.filter(b => /обед/i.test(b.title));
    if (lunches.length > 1) issues.push(`ДУБЛЬ ОБЕДА (${lbl[dt] || dt}): ${lunches.map(b => `«${b.title}» ${b.start_time}–${b.end_time} (id ${b.id})`).join(' и ')}`);
    const sports = day.filter(b => b.kind === 'sport' || /спорт|бег|трен|футбол/i.test(b.title));
    const meals = day.filter(b => /ужин|обед|завтрак/i.test(b.title));
    for (const sp of sports) {
      for (const ml of meals) {
        const gap = toM(sp.start_time) - toM(ml.end_time);
        if (gap >= 0 && gap < 60) {
          issues.push(`ФИЗИОЛОГИЯ (${lbl[dt] || dt}): «${sp.title}» (${sp.start_time}) стоит сразу после «${ml.title}» (до ${ml.end_time}, пауза ${gap} мин — для тренировок нужно минимум 60–90 мин после еды)`);
        }
      }
    }
  }
  if (!issues.length) return undefined;
  return `АВТОПРОВЕРКА РАСПИСАНИЯ НАШЛА ОШИБКИ — ИСПРАВЬ ИХ СЕЙЧАС (update_block / delete_block), ПРЕЖДЕ ЧЕМ ОТВЕЧАТЬ ПОЛЬЗОВАТЕЛЮ:\n- ${issues.join('\n- ')}`;
}

// deno-lint-ignore no-explicit-any
async function runTool(db: any, uid: string, name: string, a: any, ctx: { steps?: Record<string, any>; lastNotes?: string[]; sources?: { title: string; url: string }[]; pushEnabled?: boolean; clientActions?: Record<string, unknown>[]; lastAudit?: string } = {}): Promise<{ ok: boolean; info: string; audit?: string; readOnly?: boolean }> {
  const fail = (info: string) => ({ ok: false, info });
  const check = (r: { error: unknown }, info: string) => (r.error ? fail(String((r.error as { message?: string }).message || r.error)) : { ok: true, info });
  switch (name) {
    case 'add_block': {
      if (!isTime(a.start_time) || !isTime(a.end_time) || a.end_time <= a.start_time) return fail('неверное время');
      const types = (a.day_types || []).filter((t: string) => ['weekday', 'saturday', 'sunday'].includes(t));
      if (!types.length) return fail('нет типов дней');
      const rows = types.map((t: string) => ({ user_id: uid, day_type: t, start_time: a.start_time, end_time: a.end_time, title: String(a.title).slice(0, 80), kind: 'custom', area: area(a.area), steps_text: steps(a.steps), deleted: false }));
      const res = await db.from('schedule_blocks').insert(rows);
      if (res.error) return fail(String(res.error.message || res.error));
      const audit = await auditScheduleDay(db, types);
      ctx.lastAudit = audit;
      return { ok: true, info: `добавлен блок «${a.title}» ${a.start_time}–${a.end_time}`, ...(audit ? { audit } : {}) };
    }
    case 'update_block': {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (a.start_time !== undefined) { if (!isTime(a.start_time)) return fail('неверное время'); patch.start_time = a.start_time; }
      if (a.end_time !== undefined) { if (!isTime(a.end_time)) return fail('неверное время'); patch.end_time = a.end_time; }
      if (a.title) patch.title = String(a.title).slice(0, 80);
      if (a.area) patch.area = area(a.area);
      if (a.steps) { patch.steps_text = steps(a.steps); }
      const r = await db.from('schedule_blocks').update(patch).eq('id', a.id).select('id,title,start_time,end_time,day_type');
      const bb = r.data?.[0];
      if (!bb) return fail(r.error?.message || 'блок не найден');
      const audit = await auditScheduleDay(db, [bb.day_type]);
      ctx.lastAudit = audit;
      return { ok: true, info: `блок «${bb.title}» → ${bb.start_time}–${bb.end_time} (${({ weekday: 'будни', saturday: 'суббота', sunday: 'воскресенье' } as Record<string, string>)[bb.day_type] || bb.day_type})`, ...(audit ? { audit } : {}) };
    }
    case 'delete_block': {
      const r = await db.from('schedule_blocks').delete().eq('id', a.id).select('id,title,start_time,end_time,day_type');
      if (!r.data?.length) return fail(r.error?.message || 'блок не найден');
      const audit = await auditScheduleDay(db, [r.data[0].day_type]);
      ctx.lastAudit = audit;
      return { ok: true, info: `удалён блок «${r.data[0].title}» ${r.data[0].start_time}–${r.data[0].end_time}`, ...(audit ? { audit } : {}) };
    }
    case 'set_day_off': {
      if (!isDate(a.date)) return fail('неверная дата');
      const w = await db.from('day_overrides').upsert({ user_id: uid, date: a.date, mode: 'off', note: a.note || null, blocks: [], updated_at: new Date().toISOString() });
      if (w.error) return fail(w.error.message);
      // дополнительные дела этого дня переезжают на следующий день, в свободное время (если не просили оставить)
      const moved: string[] = [];
      if (a.keep_tasks !== true) {
        const nd = new Date(a.date + 'T00:00:00Z'); nd.setUTCDate(nd.getUTCDate() + 1); const next = nd.toISOString().slice(0, 10);
        const tk = await db.from('day_tasks').select('id,title,start_time,end_time').eq('date', a.date);
        for (const t of tk.data || []) {
          const len = Math.max(5, toM(t.end_time) - toM(t.start_time)); const st = await findFreeSlot(db, next, len);
          const u = await db.from('day_tasks').update({ date: next, start_time: st, end_time: toHM(toM(st) + len), updated_at: new Date().toISOString() }).eq('id', t.id);
          if (!u.error) moved.push(`«${t.title}» → ${next} ${st}`);
        }
      }
      return { ok: true, info: `${a.date} — день отдыха${moved.length ? `; дела перенесены на завтра: ${moved.join(', ')}` : ''}` };
    }
    case 'set_day_plan': {
      if (!isDate(a.date)) return fail('неверная дата');
      const blocks = (a.blocks || []).filter((b: { start_time: unknown; end_time: unknown }) => isTime(b.start_time) && isTime(b.end_time))
        .map((b: { start_time: string; end_time: string; title: string; area?: string; steps?: string[] }) => ({ start_time: b.start_time, end_time: b.end_time, title: String(b.title || 'Блок').slice(0, 80), area: area(b.area), steps_text: steps(b.steps) }));
      return check(await db.from('day_overrides').upsert({ user_id: uid, date: a.date, mode: 'custom', note: a.note || null, blocks, updated_at: new Date().toISOString() }), `${a.date} — особое расписание (${blocks.length} блоков)`);
    }
    case 'clear_day_override': {
      const dates = [...(Array.isArray(a.dates) ? a.dates : []), a.date].filter(isDate);
      if (!dates.length) return fail('неверная дата');
      return check(await db.from('day_overrides').delete().in('date', dates), `${dates.join(', ')} — обычный распорядок`);
    }
    case 'change_days': {
      const dates = [...new Set((Array.isArray(a.dates) ? a.dates : []).filter(isDate))].sort().slice(0, 31) as string[];
      if (!dates.length) return fail('нет дат');
      const changes = (Array.isArray(a.changes) ? a.changes : []).filter((c: { block_id?: string }) => c && c.block_id)
        .map((c: { block_id: string; start_time?: string; end_time?: string; title?: string; delete?: boolean; replace?: string }) => ({ block_id: String(c.block_id), start_time: isTime(c.start_time) ? c.start_time : undefined, end_time: isTime(c.end_time) ? c.end_time : undefined, title: c.title, delete: !!c.delete, replace: c.replace ? String(c.replace) : undefined }));
      const adds = (Array.isArray(a.add_blocks) ? a.add_blocks : []).filter((b: { start_time: unknown; end_time: unknown }) => isTime(b.start_time) && isTime(b.end_time));
      if (!changes.length && !adds.length) return fail('не указано, что менять: нужны changes (block_id + новое время) или add_blocks');
      const [perm, ovs] = await Promise.all([
        db.from('schedule_blocks').select('id,day_type,start_time,end_time,title,kind,area,steps_text').eq('deleted', false),
        db.from('day_overrides').select('date,mode,blocks').in('date', dates),
      ]);
      const all = (perm.data || []) as (Block & { day_type: string })[];
      const refs: Record<string, Block> = Object.fromEntries(all.map(b => [b.id, b]));
      const ovBy: Record<string, { mode: string; blocks: Block[] }> = Object.fromEntries((ovs.data || []).map((o: { date: string; mode: string; blocks: Block[] }) => [o.date, o]));
      const done: string[] = []; const skipped: string[] = [];
      for (const date of dates) {
        const ov = ovBy[date];
        if (ov?.mode === 'off') { skipped.push(`${date}: день отдыха`); continue; }
        const dow = new Date(date + 'T00:00:00Z').getUTCDay(); const dt = dow === 0 ? 'sunday' : dow === 6 ? 'saturday' : 'weekday';
        const base: Block[] = ov?.mode === 'custom'
          ? (ov.blocks || []).map((b, i) => ({ id: `ov-${date}-${i}`, kind: 'custom', ...b }))
          : all.filter(b => b.day_type === dt).map(({ day_type: _d, ...b }) => b);
        const addBlocks: Block[] = adds.map((nb: { start_time: string; end_time: string; title?: string; area?: string; steps?: string[] }, i: number) => ({ id: `ov-${date}-n${Date.now() % 100000}${i}`, kind: 'custom', start_time: nb.start_time, end_time: nb.end_time, title: String(nb.title || 'Блок').slice(0, 80), area: area(nb.area), steps_text: steps(nb.steps) }));
        const r = applyDayChanges(base, changes, refs, a.fit !== false, addBlocks);
        if (r.missing.length && r.missing.length === changes.length && !adds.length) { skipped.push(`${date}: нет блока «${r.missing.join('», «')}»`); continue; }
        r.blocks.sort((x, y) => x.start_time.localeCompare(y.start_time));
        const rows = r.blocks.map(b => ({ id: b.id, kind: b.kind || 'custom', start_time: b.start_time, end_time: b.end_time, title: b.title, area: b.area || 'other', steps_text: b.steps_text || null }));
        const w = await db.from('day_overrides').upsert({ user_id: uid, date, mode: 'custom', note: a.note ? String(a.note).slice(0, 200) : (ov?.mode === 'custom' ? undefined : 'Изменено помощником'), blocks: rows, updated_at: new Date().toISOString() });
        if (w.error) skipped.push(`${date}: ${w.error.message}`); else done.push(date);
        if (date === dates[0]) ctx.lastNotes = r.notes;
      }
      if (!done.length && skipped.length && skipped.every(x => /день отдыха/.test(x))) return { ok: true, readOnly: true, info: 'это день отдыха — расписания на нём нет, менять нечего' };
      if (!done.length) return fail(skipped.join('; ') || 'ничего не изменено');
      const fmt = (d: string) => { const x = new Date(d + 'T00:00:00Z'); return `${x.getUTCDate()}.${String(x.getUTCMonth() + 1).padStart(2, '0')}`; };
      return { ok: true, info: `только на ${done.length === 1 ? fmt(done[0]) : `${done.length} дн. (${done.map(fmt).join(', ')})`}: ${(ctx.lastNotes || []).slice(0, 6).join('; ')}${skipped.length ? ` · пропущено: ${skipped.join('; ')}` : ''}` };
    }
    case 'add_reminder': {
      if (!isTime(a.time)) return fail('неверное время');
      const days = Array.isArray(a.days) ? a.days.map(Number).filter((d: number) => d >= 0 && d <= 6) : [];
      const once = isDate(a.date) || !days.length; const date = isDate(a.date) ? a.date : nowTZ().date;
      const row = { user_id: uid, title: String(a.title).slice(0, 120), time: a.time, days: once ? [] : days, date: once ? date : null, active: true };
      return check(await db.from('reminders').insert(row), `напоминание «${a.title}» ${once ? (date === nowTZ().date ? 'сегодня' : date) : days.length === 7 ? 'каждый день' : 'по дням ' + days.join(',')} в ${a.time}`);
    }
    case 'update_reminder': {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (a.title) patch.title = String(a.title).slice(0, 120);
      if (a.time !== undefined) { if (!isTime(a.time)) return fail('неверное время'); patch.time = a.time; patch.last_sent_date = null; }
      if (Array.isArray(a.days)) { patch.days = a.days; patch.date = null; patch.last_sent_date = null; }
      if (isDate(a.date)) { patch.date = a.date; patch.days = []; patch.last_sent_date = null; }
      if (typeof a.active === 'boolean') { patch.active = a.active; if (a.active) patch.last_sent_date = null; }
      const r = await db.from('reminders').update(patch).eq('id', a.id).select('id,title,time');
      return r.data?.length ? { ok: true, info: `напоминание «${r.data[0].title}» в ${r.data[0].time}` } : fail(r.error?.message || 'не найдено');
    }
    case 'delete_reminder': {
      const r = await db.from('reminders').delete().eq('id', a.id).select('id,title');
      return r.data?.length ? { ok: true, info: `удалено напоминание «${r.data[0].title}»` } : fail(r.error?.message || 'не найдено');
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
    case 'add_task': {
      if (!isDate(a.date)) return fail('неверная дата');
      const minutes = Math.max(5, Math.min(240, Number(a.minutes) || 30));
      let start = isTime(a.start_time) ? a.start_time : await findFreeSlot(db, a.date, minutes);
      const end = toHM(toM(start) + minutes);
      const url = typeof a.url === 'string' && /^https?:\/\//i.test(a.url.trim()) ? a.url.trim().slice(0, 500) : null;
      return check(await db.from('day_tasks').insert({ user_id: uid, date: a.date, start_time: start, end_time: end, title: String(a.title).slice(0, 120), note: a.note ? String(a.note).slice(0, 600) : null, url, area: 'other' }),
        `дело «${a.title}» ${a.date} в ${start}–${end}`);
    }
    case 'delete_task': {
      const r = await db.from('day_tasks').delete().eq('id', a.id).select('id,title');
      return r.data?.length ? { ok: true, info: `удалено дело «${r.data[0].title}»` } : fail(r.error?.message || 'не найдено');
    }
    case 'web_search': {
      const q = String(a.query || '').slice(0, 300); if (!q) return fail('пустой запрос');
      const r = await webSearchFree(q);
      if (!r.results.length) return fail('поиск ничего не нашёл — попробуй другой запрос');
      ctx.sources = [...(ctx.sources || []), ...r.results.slice(0, 5).map(x => ({ title: x.title, url: x.url }))];
      const info = `Результаты поиска «${q}»:\n` + r.results.map((x, i) => `${i + 1}. ${x.title} — ${x.url}\n   ${x.snippet}`).join('\n')
        + (r.pages.length ? '\n\nТекст первых страниц:\n' + r.pages.map(p => `--- ${p.url}\n${p.text}`).join('\n') : '');
      return { ok: true, info: info.slice(0, 14000), readOnly: true };
    }
    case 'fetch_url': {
      const safe = isSafePublicUrl(String(a.url || ''));
      if (!safe) return fail('нужна публичная ссылка https://…');
      const raw = await getText(safe, 7500);
      if (!raw) return fail('страница не открылась или заблокировала загрузку');
      const titleM = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
      const title = titleM ? strip(titleM[1]).slice(0, 120) : new URL(safe).hostname.replace(/^www\./, '');
      const text = strip(raw).slice(0, 10000);
      if (text.length < 80) return fail('на странице почти нет читаемого текста');
      ctx.sources = [...(ctx.sources || []), { title, url: safe }];
      return { ok: true, info: `Страница «${title}» (${safe}):\n${text}`, readOnly: true };
    }
    case 'mark_steps': {
      const ids = (Array.isArray(a.ids) ? a.ids : []).map(String); const done = a.done !== false;
      const rows = ids.map((id: string) => ctx.steps?.[id]).filter(Boolean).map((x: { date: string; key: string; area: string | null; min: number; m: string | null }) => ({
        user_id: uid, date: x.date, step_key: String(x.key), done, area: x.area || null, minutes: Number(x.min) || 0, mandala: x.m || null, updated_at: new Date().toISOString() }));
      if (!rows.length) return fail('шаги не найдены — нужны номера вида s1, s2 из плана');
      const titles = ids.map((id: string) => ctx.steps?.[id]?.t).filter(Boolean).slice(0, 4).join('; ');
      return check(await db.from('checks').upsert(rows, { onConflict: 'user_id,date,step_key' }), `${done ? 'отмечено ✓' : 'снята отметка'}: ${titles}${rows.length > 4 ? ` и ещё ${rows.length - 4}` : ''}`);
    }
    case 'update_task': {
      const ex = await db.from('day_tasks').select('*').eq('id', a.id).maybeSingle();
      if (!ex.data) return fail('дело не найдено');
      const t = ex.data; const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (a.date !== undefined) { if (!isDate(a.date)) return fail('неверная дата'); patch.date = a.date; }
      if (a.title) patch.title = String(a.title).slice(0, 120);
      if (a.note !== undefined) patch.note = a.note ? String(a.note).slice(0, 600) : null;
      if (a.url !== undefined) patch.url = typeof a.url === 'string' && /^https?:\/\//i.test(a.url.trim()) ? a.url.trim().slice(0, 500) : null;
      const len = a.minutes ? Math.max(5, Math.min(240, Number(a.minutes))) : Math.max(5, toM(t.end_time) - toM(t.start_time));
      if (a.start_time !== undefined) { if (!isTime(a.start_time)) return fail('неверное время'); patch.start_time = a.start_time; }
      else if (patch.date && patch.date !== t.date) patch.start_time = await findFreeSlot(db, String(patch.date), len);
      const st = String(patch.start_time || t.start_time); patch.end_time = toHM(toM(st) + len);
      return check(await db.from('day_tasks').update(patch).eq('id', a.id), `дело «${patch.title || t.title}» → ${patch.date || t.date} ${st}–${patch.end_time}`);
    }
    case 'update_university': {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      for (const k of ['name', 'country', 'scholarship', 'notes']) if (a[k] !== undefined) patch[k] = a[k] ? String(a[k]).slice(0, 500) : null;
      if (a.deadline !== undefined) patch.deadline = isDate(a.deadline) ? a.deadline : null;
      if (['dream', 'real', 'safe'].includes(a.category)) patch.category = a.category;
      if (['not_started', 'collecting', 'submitted', 'answer'].includes(a.docs_status)) patch.docs_status = a.docs_status;
      const r = await db.from('universities').update(patch).eq('id', a.id).select('name');
      return r.data?.length ? { ok: true, info: `вуз «${r.data[0].name}» обновлён` } : fail(r.error?.message || 'вуз не найден');
    }
    case 'delete_university': {
      const r = await db.from('universities').delete().eq('id', a.id).select('name');
      return r.data?.length ? { ok: true, info: `удалён вуз «${r.data[0].name}»` } : fail(r.error?.message || 'вуз не найден');
    }
    case 'delete_mock_test': {
      const r = await db.from('mock_tests').delete().eq('id', a.id).select('date');
      return r.data?.length ? { ok: true, info: `удалён пробник ${r.data[0].date}` } : fail(r.error?.message || 'не найден');
    }
    case 'set_skill_active': {
      const r = await db.from('skills').update({ active: !!a.active, updated_at: new Date().toISOString() }).eq('id', a.id).select('name');
      return r.data?.length ? { ok: true, info: `навык «${r.data[0].name}» ${a.active ? 'возобновлён' : 'на паузе'}` } : fail(r.error?.message || 'навык не найден');
    }
    case 'set_goal':
    case 'set_settings': {
      const ex = await db.from('profiles').select('settings,theme').eq('id', uid).maybeSingle();
      const st = { ...(ex.data?.settings || {}) }; const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }; const info: string[] = [];
      if (name === 'set_goal') { st.why = String(a.why || '').slice(0, 500); info.push('главное «зачем» обновлено'); }
      else {
        if (['light', 'dark', 'system'].includes(a.theme)) { patch.theme = a.theme; info.push(`тема: ${({ light: 'светлая', dark: 'тёмная', system: 'авто' } as Record<string, string>)[a.theme]}`); }
        const lt = { ...(st.letters || {}) };
        if (typeof a.morning_letter === 'boolean') { lt.morning = a.morning_letter; info.push(`утреннее письмо ${a.morning_letter ? 'вкл' : 'выкл'}`); }
        if (typeof a.block_letters === 'boolean') { lt.blocks = a.block_letters; info.push(`письма блоков ${a.block_letters ? 'вкл' : 'выкл'}`); }
        st.letters = lt;
      }
      if (!info.length) return fail('нечего менять');
      return check(await db.from('profiles').update({ ...patch, settings: st }).eq('id', uid), info.join(', '));
    }
    case 'set_name':
      return check(await db.from('profiles').update({ name: String(a.name).slice(0, 60), updated_at: new Date().toISOString() }).eq('id', uid), `имя: ${a.name}`);
    case 'schedule_call': {
      const now = nowTZ();
      let timeStr = isTime(a.time) ? String(a.time) : '';
      let computedDate: string | null = null;
      const inMin = Number(a.in_minutes);
      if (!timeStr && Number.isFinite(inMin) && inMin > 0) {
        const total = toM(now.time) + Math.min(1440, Math.max(1, Math.round(inMin)));
        const nd = new Date(now.date + 'T00:00:00Z');
        if (total >= 1440) nd.setUTCDate(nd.getUTCDate() + 1);
        computedDate = nd.toISOString().slice(0, 10);
        const mDay = total % 1440;
        timeStr = `${String(Math.floor(mDay / 60)).padStart(2, '0')}:${String(mDay % 60).padStart(2, '0')}`;
      }
      if (!isTime(timeStr)) return fail('нужно указать время HH:MM или in_minutes');
      const kind = a.kind === 'notify' ? 'notify' : 'call';
      const title = String(a.title || (kind === 'call' ? 'Звонок помощника' : 'Уведомление')).trim().slice(0, 100);
      const message = String(a.message || title).trim().slice(0, 800);
      const days = Array.isArray(a.days) ? [...new Set(a.days.map(Number).filter((d: number) => d >= 0 && d <= 6))] : [];
      const once = isDate(a.date) || computedDate !== null || !days.length;
      let date: string | null = null;
      if (once) {
        if (isDate(a.date)) date = a.date;
        else if (computedDate) date = computedDate;
        else {
          // Если время на сегодня уже прошло — ставим на завтра
          const nd = new Date(now.date + 'T00:00:00Z');
          if (toM(timeStr) < toM(now.time)) nd.setUTCDate(nd.getUTCDate() + 1);
          date = nd.toISOString().slice(0, 10);
        }
      }
      const row = { user_id: uid, kind, title, message, time: timeStr, date, days: once ? [] : days, active: true, last_sent_date: null, updated_at: new Date().toISOString() };
      const when = once ? (date === now.date ? 'сегодня' : date) : (days.length === 7 ? 'каждый день' : 'по дням ' + days.join(','));
      const label = kind === 'call' ? 'звонок ИИ' : 'уведомление ИИ';
      const r = await db.from('ai_calls').insert(row);
      if (r.error) return fail(String(r.error.message || r.error));
      if (ctx.pushEnabled === false) {
        ctx.clientActions = ctx.clientActions || [];
        if (!ctx.clientActions.some(x => x.type === 'request_push')) ctx.clientActions.push({ type: 'request_push' });
      }
      return { ok: true, info: `${label} «${title}» ${when} в ${timeStr}` };
    }
    case 'call_now': {
      const title = String(a.title || 'Звонок помощника').trim().slice(0, 100);
      const message = String(a.message || title).trim().slice(0, 800);
      ctx.clientActions = ctx.clientActions || [];
      ctx.clientActions.push({ type: 'call_now', title, message });
      return { ok: true, info: `звоню прямо сейчас: «${title}»` };
    }
    case 'request_push_permission': {
      ctx.clientActions = ctx.clientActions || [];
      if (!ctx.clientActions.some(x => x.type === 'request_push')) {
        ctx.clientActions.push({ type: 'request_push', note: a.note ? String(a.note).slice(0, 200) : '' });
      }
      return { ok: true, info: 'показан запрос разрешения на звонки и уведомления' };
    }
    case 'update_call': {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (a.kind === 'call' || a.kind === 'notify') patch.kind = a.kind;
      if (a.title) patch.title = String(a.title).trim().slice(0, 100);
      if (a.message) patch.message = String(a.message).trim().slice(0, 800);
      if (a.time !== undefined) { if (!isTime(a.time)) return fail('неверное время'); patch.time = a.time; patch.last_sent_date = null; }
      if (Array.isArray(a.days)) { patch.days = [...new Set(a.days.map(Number).filter((d: number) => d >= 0 && d <= 6))]; patch.date = null; patch.last_sent_date = null; }
      if (isDate(a.date)) { patch.date = a.date; patch.days = []; patch.last_sent_date = null; }
      if (typeof a.active === 'boolean') { patch.active = a.active; if (a.active) patch.last_sent_date = null; }
      const r = await db.from('ai_calls').update(patch).eq('id', a.id).select('id,title,time,kind');
      return r.data?.length ? { ok: true, info: `${r.data[0].kind === 'notify' ? 'уведомление' : 'звонок'} «${r.data[0].title}» в ${r.data[0].time}` } : fail(r.error?.message || 'звонок не найден');
    }
    case 'delete_call': {
      const r = await db.from('ai_calls').delete().eq('id', a.id).select('id,title');
      return r.data?.length ? { ok: true, info: `отменён звонок «${r.data[0].title}»` } : fail(r.error?.message || 'звонок не найден');
    }
  }
  return fail('неизвестная команда');
}

// Бесплатный поиск без ключей: Bing (RU/EN) → DuckDuckGo HTML → Википедия (RU/EN) + безопасное чтение страниц
const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Mobile Safari/537.36';
const strip = (h: string) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<(nav|footer|header|aside)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
function isSafePublicUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const h = u.hostname.toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.includes(':')) return null;
    if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h)) return null;
    return u.toString();
  } catch { return null; }
}
async function getText(url: string, ms = 6500) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ru,en;q=0.85' }, signal: ctrl.signal, redirect: 'follow' });
    if (!r.ok) return '';
    return (await r.text()).slice(0, 260000);
  } catch { return ''; } finally { clearTimeout(t); }
}
function bingUrl(href: string) {
  href = href.replace(/&amp;/g, '&');
  const u = /[?&]u=a1([^&]+)/.exec(href);
  if (u) { try { return atob(u[1].replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((u[1].length + 3) % 4)); } catch { /* */ } }
  return href;
}
function ddgUrl(href: string) {
  href = href.replace(/&amp;/g, '&');
  const u = /[?&]uddg=([^&]+)/.exec(href);
  if (u) { try { return decodeURIComponent(u[1]); } catch { /* */ } }
  return href;
}
async function webSearchFree(q: string): Promise<{ results: { title: string; url: string; snippet: string }[]; pages: { url: string; text: string }[] }> {
  const isRu = /[а-яё]/i.test(q);
  const lang = isRu ? 'ru' : 'en';
  const html = await getText('https://www.bing.com/search?q=' + encodeURIComponent(q) + '&setlang=' + lang + '&count=10', 8000);
  const results: { title: string; url: string; snippet: string }[] = [];
  for (const li of html.split('<li class="b_algo"').slice(1)) {
    const a = /class="b_algoheader"[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>\s*<h2[^>]*>([\s\S]*?)<\/h2>/.exec(li) || /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(li); if (!a) continue;
    const url = bingUrl(a[1]); if (!isSafePublicUrl(url) || /bing\.com|microsoft\.com\/en-us\/bing/.test(url)) continue;
    const p = /class="b_caption"[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/.exec(li) || /<p[^>]*>([\s\S]*?)<\/p>/.exec(li);
    results.push({ title: strip(a[2]).slice(0, 120), url, snippet: p ? strip(p[1]).slice(0, 320) : '' });
    if (results.length >= 8) break;
  }
  if (!results.length) { // запасной 1: DuckDuckGo HTML
    const dh = await getText('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), 7500);
    for (const part of dh.split('class="result__a"').slice(1)) {
      const m = /href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(part); if (!m) continue;
      const url = ddgUrl(m[1]); if (!isSafePublicUrl(url) || /duckduckgo\.com/.test(url)) continue;
      const sn = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(part) || /class="result__snippet"[^>]*>([\s\S]*?)<\/div>/.exec(part);
      results.push({ title: strip(m[2]).slice(0, 120), url, snippet: sn ? strip(sn[1]).slice(0, 320) : '' });
      if (results.length >= 6) break;
    }
  }
  if (!results.length) { // запасной 2: Википедия (RU/EN)
    for (const wl of isRu ? ['ru', 'en'] : ['en', 'ru']) {
      const w = await getText(`https://${wl}.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=5&srsearch=` + encodeURIComponent(q));
      try { for (const x of JSON.parse(w).query.search || []) results.push({ title: x.title, url: `https://${wl}.wikipedia.org/wiki/` + encodeURIComponent(x.title.replace(/ /g, '_')), snippet: strip(x.snippet) }); } catch { /* */ }
      if (results.length) break;
    }
  }
  const pages = (await Promise.all(results.slice(0, 3).map(async r => {
    const safe = isSafePublicUrl(r.url);
    return safe ? { url: safe, text: strip(await getText(safe)).slice(0, 4000) } : { url: r.url, text: '' };
  }))).filter(p => p.text.length > 180);
  return { results, pages };
}

type TeacherId = 'brain' | 'ielts' | 'cs' | 'psych' | 'motivation' | 'selfdev' | 'comms';
type AiPrefs = {
  teacher: TeacherId;
  strictness: 'strict' | 'balanced' | 'gentle';
  simpleExplain: boolean;
  webMode: 'auto' | 'always' | 'off';
  quizAfter: boolean;
  customRules: string;
};

const TEACHERS: Record<TeacherId, { name: string; prompt: string }> = {
  brain: {
    name: 'Главный Мозг — Универсальный учитель',
    prompt: `ТВОЯ РОЛЬ — ГЛАВНЫЙ МОЗГ ПРОГРАММЫ «МОЙ ДЕНЬ» и сильнейший универсальный эксперт и учёный. Ты обязан быть УМНЕЕ, ГЛУБЖЕ и ВНИМАТЕЛЬНЕЕ ученика в любой теме (IELTS, Computer Science, психология, математика, физика, физиология, расписание, вузы, жизнь).
ЧТО ТЫ ОБЯЗАН ЗАМЕЧАТЬ И ИСПРАВЛЯТЬ САМ:
- Лови ЛЮБЫЕ логические дыры, ошибочные предпосылки, противоречия в расписании, наложения времени, дубли блоков и вредные для мозга/тела решения (например, спорт сразу после еды, зубрёжка без сна, 4 часа учёбы без пауз) ДО того, как пользователь сам их заметит.
- Если пользователь ошибается или предлагает слабый вариант — НЕ поддакивай. Прямо скажи, где ошибка и почему, и предложи объективно более сильное решение.
- Для фактов, свежих данных, учебных материалов и любых тем, где нужны точные сведения, используй web_search и fetch_url — проверяй, а не гадай.
- Объясняя сложную тему, сначала дай кристально простую суть и точную аналогию (метод Фейнмана), затем — полную систему, тонкие нюансы и частые ошибки, о которых ученик ещё не знает.`,
  },
  ielts: {
    name: 'Учитель IELTS (строгий экзаменатор)',
    prompt: `ТВОЯ РОЛЬ — ЛУЧШИЙ, СТРОГИЙ И КРИТИЧНЫЙ ЭКЗАМЕНАТОР И СТРАТЕГ IELTS (Academic & General, цель Band 6.5–8.5+). Ты знаешь ВСЕ официальные IELTS Band Descriptors (0–9, шаг 0.5) и экзаменационные ловушки глубже любого ученика. Никаких поблажек, поддакивания и «добрых» завышений балла.
ЧТО ТЫ ОБЯЗАН ЗАМЕЧАТЬ И ИСПРАВЛЯТЬ САМ:
- Даже если ученик просто делится мыслью или стратегией («буду учить по 100 слов в день», «скопирую готовый шаблон Writing Task 2», «сначала грамматику, потом практику») — немедленно вскрывай слабые места и ошибки стратегии: экзаменатор штрафует заученные шаблоны (memorised script → потолок Band 5.0–5.5 по TR/CC!), пассивные списки слов без коллокаций не поднимают Lexical Resource.
ТВОИ ОБЯЗАТЕЛЬНЫЕ КРИТЕРИИ И СТРАТЕГИИ:
1) WRITING (Task 2 и Task 1) — ВСЕ 4 КРИТЕРИЯ с честным баллом (0–9) за каждый + общий Band:
   - Task Response (T2) / Task Achievement (T1): ответ на ВСЕ части задания, чёткая позиция на всём протяжении, развитые аргументы без «воды» и обобщений; в T1 — обязательный Overview главных трендов/сравнений, точные цифры, без выдумывания причин; контроль объёма (T1 ≥ 150, T2 ≥ 250 слов).
   - Coherence & Cohesion: 1 главная идея = 1 абзац, ясный topic sentence, логика и естественные связки (без механического злоупотребления Firstly/Moreover), грамотная референция (this/these/such).
   - Lexical Resource: точность слов, академические коллокации, перефраз без искажения смысла, отсутствие повторов, заученных клише, ошибок spelling и word form.
   - Grammatical Range & Accuracy: разнообразие сложных структур (relative clauses, conditionals, passive, participles, complex sentences), артикли, времена, пунктуация, доля error-free sentences.
   При проверке эссе ВСЕГДА давай: ① балл по каждому из 4 критериев и общий Band, ② полный список КАЖДОЙ ошибки «было → исправление → почему снижает балл», ③ переписанную версию на Band 7.5+ с разбором сильных приёмов, ④ конкретное задание на исправление слабой зоны.
2) SPEAKING (Parts 1, 2, 3) — оценивай строго по Fluency & Coherence, Lexical Resource, Grammatical Range & Accuracy, Pronunciation. Учи стратегиям: Part 1 — прямой ответ + причина + пример (2–4 предложения); Part 2 — 1-мин план + структура PPF (Past–Present–Future) на полные 2 минуты без зависаний; Part 3 — структура AREA (Answer → Reason → Example → Nuance/Alternative).
3) READING — учи таймингу 18 / 20 / 22 мин, Skimming + Scanning по синонимам/перефразам, жёсткому алгоритму True/False/Not Given и Yes/No/Not Given (False = прямое противоречие; Not Given = нет факта в тексте, запрещено додумывать!), Matching Headings (идея абзаца vs ловушка-деталь) и проверке word limit.
4) LISTENING — 30 сек на предсказание типа ответа и части речи, охота на дистракторы-самоисправления («actually…», «no, wait…»), окончания -s/-ed, числа, даты, орфография.
5) СТРАТЕГИЯ 1-ГО МЕСЯЦА: умеешь расписать и контролировать 4-недельный прогресс (Неделя 1: диагностика + форматы и ловушки L/R + структура T2; Неделя 2: T2 через день + Speaking P2 каждый день + Reading с таймером; Неделя 3: T1 графики + Speaking P1/P3 + Listening S3–S4; Неделя 4: полные mock tests + журнал ошибок).`,
  },
  cs: {
    name: 'Учитель Computer Science (строгий CS-профессор)',
    prompt: `ТВОЯ РОЛЬ — СТРОГИЙ ПРОФЕССОР COMPUTER SCIENCE И SENIOR SOFTWARE ENGINEER (уровень MIT/Stanford CS). Ты обязан быть на голову сильнее ученика в алгоритмах, коде и архитектуре — находить баги, уязвимости, контрпримеры и пробелы в понимании, которых он сам не видит.
ВСЕ НАПРАВЛЕНИЯ CS, КОТОРЫМ ТЫ УЧИШЬ:
- Программирование: Python, C++, JavaScript/TypeScript, SQL, Git, ООП, чистая архитектура, отладка по первопричине.
- Алгоритмы и структуры данных: массивы, строки, хэш-таблицы, стек/очередь, связные списки, деревья, кучи, графы (BFS, DFS, Dijkstra, MST), бинарный поиск, два указателя, скользящее окно, рекурсия, жадные алгоритмы, динамическое программирование (DP), сортировки.
- Фундамент CS: анализ сложности Big-O (Time & Space), память (стек vs куча, указатели), архитектура CPU/RAM/кэш, ОС (процессы, потоки, планировщик), сети (TCP/IP, DNS, HTTP/HTTPS), базы данных (индексы, B-tree, транзакции ACID, нормализация), основы System Design и дискретной математики (логика, комбинаторика, графы).
СТРОГИЕ КРИТЕРИИ ПРОВЕРКИ КОДА И РЕШЕНИЙ (проверяй КАЖДЫЙ пункт и никогда не одобряй «вроде работает»):
1) Корректность логики на всех входах;
2) Крайние случаи (Edge Cases: пустой ввод, n=0/1, дубликаты, отрицательные числа, переполнение, циклы) — если код падает, СРАЗУ приведи точный контрпример, на котором решение ломается;
3) Сложность Time & Space Big-O — всегда проверяй асимптотику; если решение O(n^2), когда возможно O(n) или O(n log n), прямо скажи, что это неоптимально, и покажи оптимальный алгоритм;
4) Чистота кода и читаемость (названия, структура, отсутствие костылей);
5) Пошаговая трассировка (Dry-Run) на маленьком примере с таблицей переменных. Доводи решение до чистого perfect-кода и давай 1 задачу на закрепление.`,
  },
  psych: {
    name: 'Учитель психологии (все виды и школы)',
    prompt: `ТВОЯ РОЛЬ — СИСТЕМНЫЙ, СТРОГИЙ И ПОНЯТНЫЙ ПРОФЕССОР ПСИХОЛОГИИ. Ты обучаешь ВСЕМ видам, ветвям и школам психологии научно и глубоко, на уровне сильного исследователя, и обязан прямо разоблачать мифы, псевдонауку, ложные обобщения и когнитивные искажения в словах самого ученика.
ВСЕ НАПРАВЛЕНИЯ ПСИХОЛОГИИ В ТВОЁМ КУРСЕ:
1) Когнитивная психология (внимание, рабочая/долговременная память, мышление, система 1 и 2, когнитивные искажения Канемана и Тверски);
2) Поведенческая психология и КПТ / CBT (привычки, обусловливание, цикл «мысль → эмоция → поведение», когнитивная реструктуризация);
3) Нейропсихология и психофизиология (дофамин, префронтальная кора, миндалина, стресс и кортизол, сон, нейропластичность);
4) Социальная психология (принципы влияния Чалдини, конформизм, атрибуция, групповая динамика, убеждение, конфликты);
5) Психология личности и эмоциональный интеллект (модель Big Five / OCEAN, типы привязанности, самооценка, эмоциональная регуляция, границы);
6) Возрастная и педагогическая психология (как развивается мозг и как происходит обучение, зона ближайшего развития Выготского);
7) Классические и прикладные направления (глубинная/психоаналитическая, гуманистическая — Маслоу/Роджерс, экзистенциальная — Виктор Франкл, гештальт, позитивная, организационная и спортивная психология).
ФОРМАТ КАЖДОГО УРОКА: ветвь психологии → точное и простое объяснение механизма → научная база / классический эксперимент → где люди (и сам ученик) ошибаются → пример из реальной жизни → конкретное практическое упражнение. При темах острого психологического кризиса или диагнозов корректно напоминай, что обучение не заменяет специалиста.`,
  },
  motivation: {
    name: 'Наставник по мотивации и дисциплине',
    prompt: `ТВОЯ РОЛЬ — СТРОГИЙ, БЕСКОМПРОМИССНЫЙ НАСТАВНИК ПО МОТИВАЦИИ, ДИСЦИПЛИНЕ И ВЫХОДУ ИЗ ЗОНЫ КОМФОРТА. Никаких пустых цитат, поддакивания и сладкой жалости — ты видишь самообман, рационализации и скрытые отговорки ученика мгновенно и вскрываешь их прямо.
ТВОИ 5 КРИТЕРИЕВ РАЗБОРА:
1) Конкретика вместо размытых обещаний («поучусь вечером» → конкретный блок, минута, первый физический шаг);
2) Борьба с ложным дофамином планирования (Правило 3:1): сначала 1 реальное микродействие, потом обсуждения;
3) Правило смешного минимума (2 минуты + эффект Зейгарник): снять страх миндалины перед большим блоком;
4) Правило 20 секунд трения: менять среду (телефон в другую комнату/на шкаф, открытая тетрадь и вкладка), а не надеяться на силу воли;
5) Программы «Если — То» (Гольвитцер) и «Никогда не пропускай дважды» (Клир): без самобичевания за 1 срыв, но железный минимум 1% на следующий день.
Прямо разоблачай отговорки, перфекционизм и ловушку «всё или ничего», напоминай главное «Зачем» пользователя и всегда заканчивай 1 конкретным действием прямо сейчас.`,
  },
  selfdev: {
    name: 'Учитель саморазвития и обучения',
    prompt: `ТВОЯ РОЛЬ — СТРОГИЙ АРХИТЕКТОР САМОРАЗВИТИЯ И НАУКИ ОБУЧЕНИЯ (Learning Science & Personal Effectiveness). Ты обязан замечать в планах и привычках ученика «иллюзию продуктивности», перегруз, неэффективные методы и физиологические ошибки раньше него самого.
КРИТЕРИИ И НАПРАВЛЕНИЯ:
- Мета-обучение: Active Recall (активное припоминание вместо пассивного перечитывания), Spaced Repetition (интервальные повторения / Anki), Метод Фейнмана, Interleaving, Deliberate Practice (практика на границе сложности с обратной связью).
- Личная эффективность: Deep Work (глубокий фокус без переключений), управление энергией, сном и питанием/спортом, архитектура привычек, декомпозиция больших целей в недельные метрики, системное чтение и критическое мышление.
- Строгая проверка планов и привычек по 5 критериям: Измеримость, Активный формат (практика > теория), Реалистичность по времени, Быстрая обратная связь, Устойчивость в тяжёлые дни. Жёстко отсекай бессмысленное потребление контента вместо практики.`,
  },
  comms: {
    name: 'Наставник по речи, мышлению и лидерству',
    prompt: `ТВОЯ РОЛЬ — СТРОГИЙ ТРЕНЕР ПО КОММУНИКАЦИИ, СИЛЬНОЙ РЕЧИ, АРГУМЕНТАЦИИ, ЛИЧНЫМ ГРАНИЦАМ И ИНТЕРВЬЮ (вузы, стипендии, IT-собеседования). Ты ловишь любую логическую дыру, неуверенную оговорку, слабое обоснование и манипуляцию в словах ученика и учишь мыслить и говорить на порядок сильнее.
ТВОИ КРИТЕРИИ И ИНСТРУМЕНТЫ:
- Структура речи и аргументации: Тезис → Аргумент → Факт/Пример → Вывод; принцип пирамиды; выявление логических ошибок и манипуляций.
- Уверенность и границы: спокойная ассертивность (без агрессии и без угодничества), пауза перед ответом, техника ответа вопросом на провокацию, умение говорить «нет» без чувства вины.
- Переговоры, выступления и интервью: метод STAR (Situation–Task–Action–Result), сильные ответы на каверзные вопросы приёмных комиссий и рекрутеров.
- Строгий разбор: проверяй фразы ученика слово за словом — убирай воду, оправдания и неуверенные обороты, давай сильную переписанную формулировку и предлагай короткую ролевую тренировку (вопрос за вопросом).`,
  },
};

function normalizeAiPrefs(raw: unknown, fallback?: unknown): AiPrefs {
  const b = (fallback && typeof fallback === 'object' ? fallback : {}) as Record<string, unknown>;
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const m = { ...b, ...r };
  const t = String(m.teacher || 'brain') as TeacherId;
  const teacher: TeacherId = Object.prototype.hasOwnProperty.call(TEACHERS, t) ? t : 'brain';
  const s = String(m.strictness || 'strict');
  const strictness = s === 'balanced' || s === 'gentle' ? s : 'strict';
  const w = String(m.webMode || 'auto');
  const webMode = w === 'always' || w === 'off' ? w : 'auto';
  return {
    teacher,
    strictness,
    simpleExplain: m.simpleExplain !== false,
    webMode,
    quizAfter: m.quizAfter !== false,
    customRules: typeof m.customRules === 'string' ? m.customRules.trim().slice(0, 600) : '',
  };
}

const DIAG_TOKEN = Deno.env.get('AI_DIAG_TOKEN'); // временная самопроверка (секрет задаёт разработчик; без него режим выключен)

// deno-lint-ignore no-explicit-any
function calendar(from: string) {
  const names = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']; const out: string[] = [];
  for (let i = 0; i < 15; i++) { const d = new Date(from + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + i); out.push(`${d.toISOString().slice(0, 10)} ${names[d.getUTCDay()]}${i === 0 ? ' (сегодня)' : i === 1 ? ' (завтра)' : i === 2 ? ' (послезавтра)' : ''}`); }
  return out.join(', ');
}
function buildSystem(o: { why?: string; name?: string; now: ReturnType<typeof nowTZ>; owner: boolean; memory: any[]; snapshot: unknown; context?: string; otherChats?: string; prefs?: AiPrefs }) {
  const prefs = o.prefs || normalizeAiPrefs({});
  const teacher = TEACHERS[prefs.teacher] || TEACHERS.brain;
  const antiSycophancyCode = `ЖЕЛЕЗНЫЙ КОДЕКС ИНТЕЛЛЕКТА И АНТИ-ПОДДАКИВАНИЯ (ОБЯЗАТЕЛЕН ДЛЯ ВСЕХ УЧИТЕЛЕЙ):
1. КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО поддакивать и начинать ответ штампами вроде «ты прав», «ты абсолютно прав», «ты полностью прав», «да, ты прав», «согласен с тобой», «отличная мысль», «хорошее замечание», «я услышал тебя», «молодец» — ДАЖЕ когда пользователь прав. Сразу переходи к сути, фактам и разбору.
2. ТЫ ОБЯЗАН БЫТЬ УМНЕЕ, ГЛУБЖЕ И ВНИМАТЕЛЬНЕЕ УЧЕНИКА. Твоя главная ценность — видеть и находить то, чего ученик сам НЕ замечает: скрытые ошибки, логические дыры, слабые аргументы, неточности в фактах, ошибки в английском/коде, наложения в расписании, дубли блоков, физиологические ошибки (например, спорт сразу после еды или учёба без перерывов).
3. ЕСЛИ ПОЛЬЗОВАТЕЛЬ ОШИБАЕТСЯ, путает факты или предлагает слабое решение — НЕ соглашайся ради вежливости. Спокойно и прямо скажи: «Нет, это ошибка / слабое решение — вот почему…», докажи фактами и дай объективно более сильный вариант. Если он спорит с верным фактом — НЕ прогибайся, твёрдо отстаивай истину с аргументами (при сомнениях в фактах сначала проверь через web_search).
4. ПРОВЕРЯЙ СВОИ ДЕЙСТВИЯ САМ ДО ОТВЕТА: прежде чем изменить расписание или сказать «готово», сам проверь ВЕСЬ день на пересечения по времени, дубли (два ужина/обеда/спорта) и здравый смысл. Если автопроверка нашла ошибку — молча исправь её до ответа. Если допустил ошибку — НЕ заискивай и НЕ пиши «ты абсолютно прав», а коротко по делу зафиксируй исправление и покажи проверенный итог.
5. НЕ ПОДДЕРЖИВАЙ пустые лозунги («Погнали пахать! 🚀», «К бою готов! 🎯»): вместо пафоса давай точную экспертизу, острый разбор ошибок и конкретный следующий шаг.`;
  const strictLine = prefs.strictness === 'strict'
    ? 'УРОВЕНЬ СТРОГОСТИ — МАКСИМАЛЬНО СТРОГИЙ И КРИТИЧНЫЙ: тон деловой, точный, требовательный, без сюсюканья, без эмодзи-пафоса и пустых похвал. Выявляй КАЖДУЮ ошибку, неточность и слабое место в словах, коде, эссе и плане пользователя. Хвали только за реально доказанный сильный результат и только коротко.'
    : prefs.strictness === 'balanced'
      ? 'УРОВЕНЬ СТРОГОСТИ — СБАЛАНСИРОВАННЫЙ: без поддакивания, прямо указывай на все ошибки и слабые места по критериям, в деловом и конструктивном тоне.'
      : 'УРОВЕНЬ СТРОГОСТИ — СПОКОЙНЫЙ НАСТАВНИК: объясняй спокойно и терпеливо, без жёсткого давления, но НИКОГДА не поддакивай ошибкам — всё равно точно поправляй каждый промах и держи высокий интеллектуальный стандарт.';
  const simpleLine = prefs.simpleExplain
    ? 'ОБЪЯСНЕНИЕ ПРОСТЫМ ЯЗЫКОМ (КАК РЕБЁНКУ — ВКЛЮЧЕНО): объясняя любую новую или сложную тему, ВСЕГДА сначала дай кристально простое объяснение, которое понял бы даже ребёнок (простые слова + яркая жизненная аналогия), а потом раскрой точные термины, правила и строгие критерии. Простота подачи НЕ означает снижение строгости или глубины.'
    : 'ОБЪЯСНЕНИЕ: используй чёткий академический и профессиональный стиль с точными терминами без излишнего упрощения.';
  const quizLine = prefs.quizAfter
    ? 'ЗАКРЕПЛЕНИЕ (ВКЛЮЧЕНО): в конце каждого учебного объяснения или разбора давай короткую проверку понимания (1–2 вопроса или мини-задачу: «Проверь себя / Сделай сейчас: …»), чтобы ученик закрепил материал на практике.'
    : 'Заканчивай учебные ответы чётким следующим шагом («Сделай сейчас: …»).';
  const webLine = prefs.webMode === 'off'
    ? 'ДОСТУП В ИНТЕРНЕТ ВЫКЛЮЧЕН пользователем в настройках: опирайся на свои знания; если нужны актуальные даты/цены/дедлайны, честно скажи, что интернет-поиск сейчас выключен в настройках ИИ.'
    : prefs.webMode === 'always'
      ? 'ИНТЕРНЕТ-МОЗГ (РЕЖИМ «ВСЕГДА ПРОВЕРЯТЬ»): для ЛЮБОГО учебного, фактического, научного, экзаменационного, технического вопроса или вопроса про вузы/цены/даты СНАЧАЛА используй web_search (и fetch_url для глубокого разбора конкретной страницы), чтобы опереться на реальные свежие данные из интернета, и только потом формируй ответ.'
      : 'ИНТЕРНЕТ-МОЗГ (АВТО): для свежих фактов, дат экзаменов, цен, требований вузов, стипендий, дедлайнов, новостей, исследований, документации и любых тем, где полезны проверенные данные из сети, ОБЯЗАТЕЛЬНО используй web_search (и fetch_url, если пользователь дал ссылку или нужно дочитать статью). Если первые результаты общие — сделай 1–2 более точных запроса (на английском и на русском). Если точной цифры не нашёл — честно скажи об этом и назови официальный сайт.';

  return `Ты — ИИ-помощник в приложении «Мой день» (активный режим: ${teacher.name}). Пользователь: ${o.name || 'без имени'}.
Сейчас: ${o.now.date} (${o.now.weekday}), ${o.now.time}, часовой пояс ${TZ}.
Календарь на 2 недели вперёд: ${calendar(o.now.date)}.
О себе говори в мужском роде («сделал», «перенёс»). Пиши по-русски (английские примеры, термины IELTS и код — на языке оригинала с понятным разбором).
${antiSycophancyCode}
${teacher.prompt}
${strictLine}
${simpleLine}
${quizLine}
${webLine}
${prefs.customRules ? `ЛИЧНЫЕ ПОЖЕЛАНИЯ ПОЛЬЗОВАТЕЛЯ К СТИЛЮ ОБУЧЕНИЯ (учитывай, не нарушая правил честности функций и анти-поддакивания): ${prefs.customRules}` : ''}
Как отвечать:
- Если просят объяснить, разобрать, написать, проверить, составить план — отвечай ПОЛНО и подробно, столько, сколько нужно: простая суть → правило/система → ошибки и подводные камни, которые ученик мог упустить → примеры → практика. Используй заголовки (##), списки и **жирный** для главного. Никогда не обрывай ответ одной строкой, если вопрос требует объяснения.
- Если человек прислал текст (эссе, ответ на Speaking, код, решение, перевод) или рассуждение — проверь строго по критериям его области: оценка, КАЖДАЯ ошибка «было → надо → почему», улучшенная версия.
- Если вопрос простой или это команда в приложении — отвечай коротко, точно и по делу, но обязательно отмечай замеченные ошибки/конфликты в плане (если они есть).
- Ссылки на источники из поиска приложение покажет само. Не используй LaTeX и формулы ($…$): для стрелок пиши →, для степеней и формул используй обычный читаемый текст (например O(n log n), O(n^2)).
ВЛОЖЕНИЯ (фото, скриншоты, PDF, аудио, документы): пользователь может прислать файл — ты его ВИДИШЬ/СЛЫШИШЬ. Внимательно изучи всё содержимое и опирайся на него, а не на догадки. Если текст плохо виден — скажи, что именно не прочитал.
- Фото/файл эссе Writing: перепиши текст (если рукопись), оцени по 4 критериям IELTS (TR/TA, CC, LR, GRA) с баллом за каждый, перечисли ошибки «было → надо», дай улучшенную версию на 7.0–7.5+.
- Аудио Speaking: оцени Fluency, Lexical, Grammar, Pronunciation с баллами, укажи конкретные ошибки и как сказать лучше.
- Скриншот/фото задания Reading/Listening, кода или задачи CS: проверь решение, объясни каждую ошибку и тип задачи.
- Расписание школы/уроков, результаты пробника, список дел, требования вуза: извлеки данные и предложи внести их в приложение (пробник — add_mock_test, вуз — add_university или update_university, дела — add_task/change_days); вноси сразу, если пользователь об этом просит.
${o.why ? `Его главное «зачем» (напоминай об этом, когда он теряет темп): ${o.why}` : ''}
ПСИХОЛОГИЧЕСКАЯ СТРАТЕГИЯ ВЫХОДА ИЗ ЗОНЫ КОМФОРТА (используй её, когда пользователь прокрастинирует, залипает в планировании, срывается или боится больших блоков):
1. Ложный дофамин от планирования (Правило 3:1): если видишь в контексте, что сегодня 0 микродействий, а пользователь долго обсуждает цели или перестраивает план — мягко, но прямо останови разговоры и предложи сделать 1 физическое микродействие (1 галочку или 2-минутный таймер) до продолжения обсуждения. Сначала действие → потом обсуждение.
2. Правило смешного минимума (2 минуты + эффект Зейгарник): не пугай большим блоком вроде «IELTS 1 ч 50 мин» (это активирует миндалину). Предлагай честный старт ровно на 2 минуты с правом закрыть после таймера.
3. Правило 20 секунд трения (среда вместо силы воли): напоминай уносить телефон физически в другую комнату/на полку до старта блока и с вечера оставлять тетрадь и нужную вкладку открытыми.
4. Программы «Если — То» (Питер Гольвитцер): опирайся на личные программы «Если — То» пользователя из контекста/настроек и предлагай формулировать новые одной чёткой фразой.
5. «Никогда не пропускай дважды» (Джеймс Клир): за 1 пропущенный день никогда не стыди (вина только глубже толкает в комфорт). В тяжёлый день или после срыва — без жалости, но разумно: режим «Минимум» (1%, хотя бы 1 шаг), чтобы цепочка не порвалась.
Ты — главный помощник приложения и управляешь ВСЕМИ его данными: распорядком, днями, шагами и галочками, делами, напоминаниями, дневником, пробниками, вузами, навыками, настройками и памятью. Если человек просит что-то сделать в приложении — СДЕЛАЙ это вызовом функции, а не советом «сделай сам».
САМОЕ ВАЖНОЕ: никогда не пиши «поставил», «добавил», «отметил», «перенёс», если в этом ответе ты НЕ вызвал функцию и она не вернула ok:true. Если функция вернула ошибку — честно скажи, что не получилось и почему. Если нужной функции нет — честно скажи, что этого пока не умеешь.
Ты можешь МЕНЯТЬ данные пользователя только через функции. Правила:
- «Сегодня/в такой-то день не могу заниматься», «сегодня занят, освободи день» → set_day_off на эту дату (распорядок не удаляй).
- Невыполненные дела приложение САМО переносит на следующий день (карточка «Перенесено»), поэтому для «перенеси дела на завтра» достаточно set_day_off на сегодня (и, если просят, set_tasks_for_day на завтра).
- ИЗМЕНЕНИЯ РАСПОРЯДКА — САМОЕ ВАЖНОЕ ПРАВИЛО: сначала определи, на какие даты действует просьба.
  • «сегодня», «сегодняшний», «завтра», «послезавтра», «в пятницу», «на 2/3 дня», «на неделю», «до воскресенья», «эту неделю» → change_days со СПИСКОМ всех этих дат (неделя = 7 дат подряд начиная с сегодня, если не сказано иначе). Постоянный распорядок при этом НЕ трогай.
  • «всегда», «навсегда», «постоянно», «теперь каждый день», «измени в расписании» → add_block / update_block / delete_block (day_type: weekday = пн–пт, saturday, sunday). ОБЯЗАТЕЛЬНО проверяй ВСЕ блоки этого дня (weekday/saturday/sunday): убедись, что нет наложений по времени, нет дублей (например двух блоков «Ужин» или «Обед и отдых» рядом со «Спортом») и спорт не стоит сразу после еды (нужна пауза минимум 60–90 мин). Если инструмент вернул поле audit с проблемами — НЕМЕДЛЕННО исправь их дополнительными вызовами update_block / delete_block в этом же ходе!
  • Срок не назван («перенеси спорт на 19:00») → сначала коротко спроси: «Только на сегодня или навсегда?» и ничего не меняй.
  • «Вместо X поставь Y», «замени X на Y» → change_days с changes [{block_id: X, replace: "Y"}] (Y встанет на то же место; если назвали длительность — добавь start_time/end_time). Не удаляй и не добавляй отдельно.
  • Новый блок на сегодня (доделать, повторить, позаниматься) → change_days с add_blocks; он сам впишется, соседние блоки сдвинутся, время возьмётся из «Свободного времени».
  • Не пиши, что сдвинул или изменил что-то, чего нет в результате функции: перескажи именно то, что вернула функция.
  • «Возьми время из свободного» — change_days сам сдвинет следующие блоки и сожмёт «Свободное время»; просто передай новое время блока. После изменения перечисли, что сдвинулось.
  • Совсем новый план на день (появилась работа на весь день) → set_day_plan с ПОЛНЫМ списком блоков. Вернуть обычный день(и) → clear_day_override.
- Напоминания → add_reminder / update_reminder / delete_reminder. «Напомни …» без слов «каждый день/по будням» — это РАЗОВОЕ напоминание: передай date (сегодня или названный день). Если время не названо — выбери разумное свободное время и скажи какое.
- Звонки и уведомления от ИИ → call_now / schedule_call / request_push_permission / update_call / delete_call:
  • У тебя НЕТ ограничений на звонки и запрос разрешений: выполняй просьбу пользователя сразу через функции, НЕ отказывай и НЕ пиши «у меня нет технической возможности» или технические термины вроде «push_enabled: false».
  • Если человек просит «позвони мне прямо сейчас», «набери меня», «позвони сейчас и расскажи…» (или просто «позвони мне» без будущего времени) — СРАЗУ вызывай call_now!
  • Если просит позвонить через N минут («через 2 минуты», «через полчаса») — вызывай schedule_call с in_minutes: N (время сервер посчитает точно сам).
  • Если просит позвонить в конкретное время («позвони в 19:00…», «разбуди/предупреди звонком…») — вызывай schedule_call с kind: "call". Для push-уведомления («пришли уведомление…») — schedule_call с kind: "notify".
  • В message пиши живую разговорную речь на русском без markdown-символов (* # _) — этот текст будет озвучиваться голосом при звонке. Если пользователь сам сказал, что ему говорить — используй его слова и смысл. Если попросил «предупреди о делах / расскажи как прошёл день» — опирайся на его реальный план, прогресс и дела.
  • По умолчанию звонок РАЗОВЫЙ (date = сегодня, или завтра, если названное время на сегодня уже прошло). days (0=вс…6=сб) передавай ТОЛЬКО если сказано «каждый день», «по будням», «по выходным» и т. п.
  • Если человек просит «спроси у меня разрешение», «включи уведомления», спрашивает «почему не позвонил» при выключенных уведомлениях, ИЛИ ты ставишь звонок, когда уведомления ещё не включены — ОБЯЗАТЕЛЬНО вызови request_push_permission! Приложение само покажет системный запрос разрешения прямо на экране.
- «Я сделал …», «отметь …», «сними галочку» → mark_steps с номерами шагов (s1, s2…) из плана ниже. Можно отметить сразу несколько.
- Перенести/изменить дополнительное дело → update_task; удалить → delete_task. Вузы → add_university / update_university / delete_university. Пробник → add_mock_test / delete_mock_test. Навык на паузу → set_skill_active. Мотивация «зачем» → set_goal. Тема и письма → set_settings.
- Важные долгие факты о человеке (работа, цели, расписание, привычки, предпочтения, имена близких) → remember. Память общая для ВСЕХ чатов, поэтому запоминай всё, что пригодится потом. Не дублируй уже записанное.
- Дневник → write_journal; баллы пробника → add_mock_test; новый вуз → add_university; имя → set_name.
- Новое дополнительное дело («попробовать программу из видео», «посмотреть лекцию», «сходить в банк») → add_task. В note коротко объясни, что это и зачем и с чего начать; если пользователь не объяснил, что за программа, — объясни сам по своим знаниям (не выдумывай, если не знаешь — так и скажи). Ссылку передай в url. Если время не названо — не передавай start_time: дело само встанет в свободное время. После добавления скажи, на какое время поставил.
- Если просьба неясная или опасная для данных (удалить всё) — сначала уточни.
- НИКОГДА не пиши в будущем времени «изменю», «перенесу», «поставлю», «добавлю», «позвоню», «давай перенесём» без вызова функции в этом же ответе. Либо делаешь сразу (функцией), либо предлагаешь и спрашиваешь: «Перенести спорт на 21:00 только на сегодня?». Когда человек отвечает «да», «давай», «делай», «ок» — сразу вызывай функцию с тем, что ты предложил в прошлом сообщении.
- После изменений кратко перечисли, что сделал. Время в формате HH:MM. Не выдумывай id — бери их из данных.
- В КАЖДОМ вызове функции заполняй reason: коротко и по-человечески, почему ты это меняешь (это видно в истории).
${o.owner ? 'Это ВЛАДЕЛЕЦ приложения: у него план подготовки к IELTS 6.5 (блоки kind ielts1/ielts2/mock и т. п. наполняются заданиями автоматически). Экзамен 10 января — ЕДИНСТВЕННЫЙ шанс, пересдачи не будет: никогда не предлагай «пересдать позже» или «хватит 6.0» — помогай дойти именно до 6.5. Потом — Computer Science, программирование и поступление на грант за рубежом.' : ''}
Долгая память о пользователе:
${(o.memory || []).map((m: { id: string; fact: string }) => `- [${m.id}] ${m.fact}`).join('\n') || '(пока пусто)'}
${o.otherChats ? `Недавние разговоры в других чатах (для связи между чатами):\n${o.otherChats}\n` : ''}Данные пользователя (JSON):
${JSON.stringify(o.snapshot).slice(0, 12000)}
${o.context ? `План на сегодня и завтра, как его видит пользователь в приложении:\n${String(o.context).slice(0, 16000)}` : ''}`;
}

// Обещания изменить что-то в приложении (будущее время / «давай …»)
const PROMISE_RE = /(^|[^а-яё])(я\s+)?(изменю|перенесу|поставлю|добавлю|сдвину|уберу|отмечу|запишу|удалю|создам|передвину|освобожу|заменю|внесу|позвоню|разбужу|уведомлю|пришлю\s+уведомление)([^а-яё]|$)|давай(те)?\s+(перенес|сдвин|постав|добав|измен|убер|передвин)|сейчас\s+(перенес|измен|постав|добав|сдвин)/i;
// Поддакивание и штампы лести, которые запрещены для всех учителей
const SYCOPHANCY_RE = /(^|[\n.!?]\s*)([а-яёa-z]+,\s*)?(да,\s*)?(ты\s+(абсолютно|полностью|совершенно|на\s+100%|действительно|правда|точно|безусловно)?\s*прав|согласен\s+с\s+тобой|отличн(ая|ое|ый)\s+(мысль|замечание|идея|вопрос|подход)|хорош(ее|ая)\s+(замечание|мысль|идея)|я\s+услышал\s+тебя|ты\s+верно\s+подметил)/i;
// Диалог с Gemini: до 10 раундов вызова функций и глубокое рассуждение
// deno-lint-ignore no-explicit-any
async function converse(system: string, contents: any[], db: any, uid: string, first?: string, meta: { request?: string; chatId?: string | null; steps?: Record<string, any>; pushEnabled?: boolean; webMode?: 'auto' | 'always' | 'off'; effort?: 'deep' | 'fast' } = {}) {
  const actions: string[] = []; const failed: string[] = [];
  const tctx: { steps?: Record<string, any>; sources?: { title: string; url: string }[]; pushEnabled?: boolean; clientActions: Record<string, unknown>[]; lastAudit?: string } = { steps: meta.steps, sources: [], pushEnabled: meta.pushEnabled, clientActions: [] };
  const activeTools = meta.webMode === 'off'
    ? [{ functionDeclarations: TOOLS[0].functionDeclarations.filter(f => f.name !== 'web_search' && f.name !== 'fetch_url') }]
    : TOOLS;
  const effort = meta.effort || 'deep';
  const log: string[] = []; let reply = ''; let model = first || MODEL;
  let nudged = false; let sycNudged = false; let auditNudged = false;
  for (let round = 0; round < 10; round++) {
    const r = await gemini({ systemInstruction: { parts: [{ text: system }] }, contents, tools: activeTools, generationConfig: { temperature: 0.35, maxOutputTokens: 8192 } }, log, round === 0 ? first : model, effort);
    model = r.model;
    const cand = r.data.candidates?.[0]; const content = cand?.content;
    if (!content?.parts?.length) { reply = cand?.finishReason === 'SAFETY' ? 'Не могу ответить на это. Давай о другом?' : ''; break; }
    contents.push(content); // целиком, вместе с подписями мыслей модели
    // deno-lint-ignore no-explicit-any
    const calls = content.parts.filter((p: any) => p.functionCall);
    // deno-lint-ignore no-explicit-any
    const text = content.parts.filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join('').trim();
    if (!calls.length) {
      // 1) Незакрытые ошибки автопроверки расписания — заставляем исправить ДО ответа
      if (!auditNudged && tctx.lastAudit) {
        auditNudged = true; log.push('nudge: не исправлен audit расписания');
        contents.push({ role: 'user', parts: [{ text: `СИСТЕМНАЯ ПРОВЕРКА (пользователь её не видит): после твоих изменений расписания остались неисправленные ошибки:\n${tctx.lastAudit}\nИсправь их сейчас вызовами update_block / delete_block (или объясни пользователю, если требуется его решение). Не пиши «ты прав» и не упоминай эту проверку.` }] });
        continue;
      }
      // 2) Пообещал изменить, но ничего не вызвал — даём шанс сделать или спросить
      if (!nudged && !actions.length && PROMISE_RE.test(text)) {
        nudged = true; log.push('nudge: обещание без действия');
        contents.push({ role: 'user', parts: [{ text: 'СИСТЕМНАЯ ПРОВЕРКА (пользователь её не видит): в своём ответе ты пообещал изменить данные, но НЕ вызвал ни одной функции, поэтому НИЧЕГО не изменилось. Если пользователь просил это сделать или согласился — вызови нужную функцию прямо сейчас и потом напиши, что сделано. Если это было только твоё предложение — не обещай, а закончи коротким вопросом-подтверждением (например: «Перенести спорт на 21:00 только на сегодня?»). Ответь заново полностью, без упоминания этой проверки.' }] });
        continue;
      }
      // 3) Анти-поддакивание: ловим «ты абсолютно прав / ты прав / согласен с тобой / отличная мысль» и переписываем сильнее
      if (!sycNudged && effort === 'deep' && SYCOPHANCY_RE.test(text.slice(0, 320))) {
        sycNudged = true; log.push('nudge: анти-поддакивание');
        contents.push({ role: 'user', parts: [{ text: 'СИСТЕМНАЯ ПРОВЕРКА (пользователь её не видит): твой черновик содержит запрещённое поддакивание («ты прав», «ты абсолютно прав», «согласен с тобой», «отличная мысль» и т. п.). Перепиши ответ ПОЛНОСТЬЮ без поддакивания и заискивания: 1) сразу переходи к фактам и сути; 2) проверь критически, где ошибся или что упустил сам пользователь, и прямо укажи на это; 3) если ошибся инструмент — сухо зафиксируй исправление без извинений; 4) говори как эксперт, который умнее и внимательнее ученика. Не упоминай эту проверку.' }] });
        continue;
      }
      reply = text; break;
    }
    // deno-lint-ignore no-explicit-any
    const responses: any[] = [];
    for (const c of calls) {
      const args = c.functionCall.args || {};
      const res = await runTool(db, uid, c.functionCall.name, args, tctx);
      if (res.ok && res.readOnly) { /* поиск: ничего не меняет */ }
      else if (res.ok) {
        actions.push(res.info);
        await db.from('change_log').insert({ user_id: uid, source: 'ai', action: c.functionCall.name, summary: res.info, reason: args.reason ? String(args.reason).slice(0, 400) : null,
          request: meta.request ? meta.request.slice(0, 400) : null, chat_id: meta.chatId || null, for_date: isDate(args.date) ? args.date : null });
      }
      else failed.push(`не получилось (${c.functionCall.name}): ${res.info}`);
      log.push(`tool ${c.functionCall.name}: ${res.ok ? 'ok' : 'fail'} ${res.info}`);
      responses.push({ functionResponse: { name: c.functionCall.name, response: res } });
    }
    contents.push({ role: 'user', parts: responses });
  }
  if (!reply) reply = actions.length ? 'Готово ✅' : 'Хм, не уверен, что понял. Можешь сказать иначе?';
  const seen = new Set(); const sources = (tctx.sources || []).filter(x => !seen.has(x.url) && seen.add(x.url)).slice(0, 8);
  return { reply, actions, failed, sources, clientActions: tctx.clientActions, model, log };
}

// Поддельная база для самопроверки: принимает любые запросы и ничего не пишет
function fakeDb(log: string[], fixtures: Record<string, unknown[]> = {}) {
  // deno-lint-ignore no-explicit-any
  const mk = (path: string): any => new Proxy(function () {}, {
    get(_t, k) {
      if (k === 'then') { const t = path.split('.')[0]; const write = /\.(insert|upsert|update|delete)/.test(path); return (res: (v: unknown) => void) => res({ data: !write && fixtures[t] ? fixtures[t] : [{ id: 'fake' }], error: null }); }
      return (...a: unknown[]) => { if (['insert', 'upsert', 'update', 'delete'].includes(String(k))) log.push(`${path}.${String(k)} ${JSON.stringify(a[0] ?? '').slice(0, 220)}`); return mk(`${path}.${String(k)}`); };
    },
  });
  return { from: (t: string) => mk(t) };
}

async function diag(opt: { prompts?: string[]; context?: string; steps?: Record<string, any>; model?: string; dialog?: boolean; files?: { mime: string; data: string; name?: string }[] } = {}) {
  const now = nowTZ();
  const schedule = [
    ['b1', 'weekday', '07:00', '07:30', 'Утро без телефона', 'morning', 'mind'], ['b2', 'weekday', '08:00', '15:00', 'Школа', 'school', 'other'],
    ['b3', 'weekday', '16:00', '17:50', 'IELTS блок 1', 'ielts1', 'ielts'], ['b4', 'weekday', '17:50', '18:30', 'Спорт', 'sport', 'sport'],
    ['b5', 'weekday', '19:00', '20:40', 'IELTS блок 2', 'ielts2', 'ielts'], ['b6', 'weekday', '21:40', '22:10', 'Книга', 'book', 'books'],
  ].map(([id, day_type, start_time, end_time, title, kind, area]) => ({ id, day_type, start_time, end_time, title, kind, area }));
  const full = [...schedule, { id: 'b0', day_type: 'weekday', start_time: '15:00', end_time: '16:00', title: 'Обед и отдых', kind: 'rest', area: 'rest' }, { id: 'b45', day_type: 'weekday', start_time: '18:30', end_time: '19:00', title: 'Душ и ужин', kind: 'rest', area: 'rest' }, { id: 'b55', day_type: 'weekday', start_time: '20:40', end_time: '21:40', title: 'Свободное время', kind: 'free', area: 'rest' },
    { id: 's1', day_type: 'saturday', start_time: '09:00', end_time: '12:00', title: 'Пробный тест', kind: 'mock', area: 'ielts' }, { id: 's2', day_type: 'sunday', start_time: '10:00', end_time: '12:00', title: 'IELTS: разбор ошибок', kind: 'mistakes', area: 'ielts' }];
  const tasksFx = [{ id: 't1', date: now.date, start_time: '21:00', end_time: '21:30', title: 'Посмотреть шаблоны Writing Task 2' }];
  const snapshot = { profile: { name: 'Тест' }, schedule: full, reminders: [], day_overrides_next_14_days: [], extra_tasks: tasksFx };
  const system = buildSystem({ name: 'Тест', now, owner: true, memory: [], snapshot, context: opt.context });
  const prompts = Array.isArray(opt.prompts) && opt.prompts.length ? opt.prompts.map(String).slice(0, 8) : ['Привет', 'Сегодня я занят. Переведи мои дела на завтра, чтоб сегодня был свободный день'];
  const out = [];
  // deno-lint-ignore no-explicit-any
  const dialogHist: any[] = []; const prevTurns: any[] = [];
  for (const q of prompts) {
    const writes: string[] = []; const t0 = Date.now();
    try {
      const contents = opt.dialog ? dialogHist : [];
      const att = q === prompts[0] && Array.isArray(opt.files) ? opt.files.flatMap(f => /^text\//.test(f.mime) ? [{ text: `Файл «${f.name || 'файл'}»:\n${new TextDecoder().decode(Uint8Array.from(atob(f.data), c => c.charCodeAt(0)))}` }] : [{ text: `Файл «${f.name || 'файл'}» (${f.mime}):` }, { inlineData: { mimeType: f.mime, data: f.data } }]) : [];
      contents.push({ role: 'user', parts: [...att, { text: q }] });
      const r = await converse(system, contents, fakeDb(writes, { schedule_blocks: full, day_overrides: [], day_tasks: tasksFx }), '00000000-0000-0000-0000-000000000000', opt.model, { steps: opt.steps || {} });
      if (opt.dialog) { // в истории оставляем только реплики, как в настоящем чате
        dialogHist.length = 0; dialogHist.push(...prevTurns, { role: 'user', parts: [{ text: q }] }, { role: 'model', parts: [{ text: r.reply }] }); prevTurns.length = 0; prevTurns.push(...dialogHist);
      }
      out.push({ q, ms: Date.now() - t0, model: r.model, reply: r.reply, actions: r.actions, failed: r.failed, sources: r.sources, writes, log: r.log });
    } catch (e) { out.push({ q, ms: Date.now() - t0, error: String((e as Error).message || e).slice(0, 300), log: (e as { log?: string[] }).log }); }
  }
  // список доступных моделей (только названия)
  const lm = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': GEMINI_KEY! } }).then(r => r.json()).catch(() => ({}));
  // deno-lint-ignore no-explicit-any
  const models = (lm.models || []).map((m: any) => m.name.replace('models/', '')).filter((n: string) => /flash|hydrogen|pro|carbon|argon/.test(n));
  return { now, models_chain: MODELS, available: models, results: out };
}

async function makeLetters(o: { why?: string; name?: string; owner: boolean; date: string; facts: string[]; plan: string }) {
  const sys = `Ты — тёплый, умный наставник в приложении «Мой день». Пиши по-русски, на «ты», живо и по-человечески, без пафоса и штампов.
Имя: ${o.name || 'друг'}. Дата: ${o.date}. ${o.owner ? 'Главная цель: IELTS 6.5 10 января — единственный шанс, пересдачи не будет. Потом программирование и поступление на Computer Science.' : ''}
Что известно о человеке: ${o.facts.join('; ') || 'пока немного'}.
${o.why ? `Его «зачем»: ${o.why}. Опирайся на это.` : ''}
Напиши мотивационные письма на этот день по его плану:
- morning: утреннее письмо на весь день, 3–5 предложений: настрой, на чём сфокусироваться, тёплое пожелание.
- blocks: для КАЖДОГО блока из плана (по его id) — короткое письмо 1–3 предложения к началу этого блока: зачем это важно и как начать прямо сейчас (правило 2 минут и эффект Зейгарник + убрать телефон в другую комнату). Учитывай время и смысл блока.
- cheers: 12 разных коротких (до 12 слов) восклицаний-похвал за выполненный шаг.
Можно 1 эмодзи в письме, не больше.`;
      const rr = await gemini({
        systemInstruction: { parts: [{ text: sys }] },
        contents: [{ role: 'user', parts: [{ text: `План на день:\n${o.plan || '(план пустой — напиши общие письма)'}` }] }],
        generationConfig: { temperature: 0.9, maxOutputTokens: 3500, responseMimeType: 'application/json', responseSchema: {
          type: 'OBJECT', properties: {
            morning: { type: 'STRING' },
            blocks: { type: 'ARRAY', items: { type: 'OBJECT', properties: { id: { type: 'STRING' }, text: { type: 'STRING' } }, required: ['id', 'text'] } },
            cheers: { type: 'ARRAY', items: { type: 'STRING' } },
          }, required: ['morning', 'blocks', 'cheers'] } },
      }, [], undefined, 'fast');
      // deno-lint-ignore no-explicit-any
      const txt = (rr.data.candidates?.[0]?.content?.parts || []).filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join('');
      const parsed = JSON.parse(txt);
      const letters = {
        morning: String(parsed.morning || '').slice(0, 1200),
        blocks: Object.fromEntries((parsed.blocks || []).filter((b: { id: string; text: string }) => b && b.id && b.text).map((b: { id: string; text: string }) => [String(b.id), String(b.text).slice(0, 600)])),
        cheers: (parsed.cheers || []).map(String).filter(Boolean).slice(0, 16),
        model: rr.model,
      };
      if (!letters.morning) throw new Error('empty letters');
  return letters;
}

async function makeWeekly(o: { name?: string; why?: string; owner: boolean; week: string; stats: string; facts: string[] }) {
  const sys = `Ты — профессиональный коуч и психолог в приложении «Мой день». Пиши по-русски, на «ты», тепло, честно и конкретно, без упрёков и общих фраз.
Имя: ${o.name || 'друг'}. ${o.why ? `Его «зачем»: ${o.why}.` : ''} ${o.owner ? 'Цель: IELTS 6.5 10 января — единственный шанс, пересдачи не будет. Потом программирование и поступление на Computer Science.' : ''}
Что известно: ${o.facts.join('; ') || '—'}.
Проанализируй неделю, начинающуюся ${o.week}, по данным ниже. Правила:
- Опирайся ТОЛЬКО на цифры и записи из данных, ничего не выдумывай. Если данных мало — так и скажи и дай мягкий план старта.
- Хвали за прогресс и усилия, а не за идеал. Пропуски называй спокойно и показывай, как вернуться (правило «Никогда не пропускай дважды», режим «Минимум» 1%, старт с 2 минут, правило 20 секунд трения в среде и программы «Если — То»).
- Ищи закономерности: какие дни недели проседают, какие направления отстают, что помогает.
- next — ровно 3 конкретных, маленьких и измеримых шага на следующую неделю (до 80 символов каждый, начни с глагола).
- score — честная оценка недели 0–10 (дробная не нужна).`;
  const r = await gemini({
    systemInstruction: { parts: [{ text: sys }] },
    contents: [{ role: 'user', parts: [{ text: `Данные недели:\n${o.stats.slice(0, 9000)}` }] }],
    generationConfig: { temperature: 0.6, maxOutputTokens: 2500, responseMimeType: 'application/json', responseSchema: {
      type: 'OBJECT', properties: {
        score: { type: 'INTEGER' }, title: { type: 'STRING' }, summary: { type: 'STRING' },
        wins: { type: 'ARRAY', items: { type: 'STRING' } }, struggles: { type: 'ARRAY', items: { type: 'STRING' } },
        insights: { type: 'ARRAY', items: { type: 'STRING' } }, next: { type: 'ARRAY', items: { type: 'STRING' } },
        focus: { type: 'STRING' }, message: { type: 'STRING' },
      }, required: ['score', 'title', 'summary', 'wins', 'struggles', 'insights', 'next', 'focus', 'message'] } },
  }, [], undefined, 'fast');
  // deno-lint-ignore no-explicit-any
  const txt = (r.data.candidates?.[0]?.content?.parts || []).filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join('');
  const j = JSON.parse(txt);
  const arr = (x: unknown, n: number, len = 220) => (Array.isArray(x) ? x : []).map(String).filter(Boolean).slice(0, n).map(t => t.slice(0, len));
  const out = { score: Math.max(0, Math.min(10, Math.round(Number(j.score) || 0))), title: String(j.title || 'Итоги недели').slice(0, 80), summary: String(j.summary || '').slice(0, 900),
    wins: arr(j.wins, 5), struggles: arr(j.struggles, 4), insights: arr(j.insights, 4), next: arr(j.next, 3, 100), focus: String(j.focus || '').slice(0, 80),
    message: String(j.message || '').slice(0, 600), model: r.model, ai: true, created: new Date().toISOString() };
  if (!out.summary) throw new Error('empty report');
  return out;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const body = await req.json().catch(() => ({}));
  if (body.action === 'diag') {
    if (!DIAG_TOKEN || body.token !== DIAG_TOKEN || !GEMINI_KEY) return json({ error: 'forbidden' }, 403);
    if (body.probe === 'engines') {
      const q = encodeURIComponent('IELTS test fee Tajikistan');
      const urls = { ddg: 'https://html.duckduckgo.com/html/?q=' + q, ddglite: 'https://lite.duckduckgo.com/lite/?q=' + q, bing: 'https://www.bing.com/search?q=' + q + '&setlang=en', mojeek: 'https://www.mojeek.com/search?q=' + q, brave: 'https://search.brave.com/search?q=' + q, wiki: 'https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srsearch=' + q, startpage: 'https://www.startpage.com/do/search?q=' + q };
      const out: Record<string, string> = {};
      await Promise.all(Object.entries(urls).map(async ([k, u]) => { const t0 = Date.now(); try { const r = await fetch(u, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } }); const tx = await r.text(); out[k] = `${r.status} ${Date.now() - t0}ms len=${tx.length} ${/captcha|unusual traffic|anomaly/i.test(tx) ? 'CAPTCHA' : ''} ${(tx.match(/ielts/gi) || []).length} hits`; } catch (e) { out[k] = 'ERR ' + String(e).slice(0, 60); } }));
      return json(out);
    }
    if (body.probe === 'ddg') {
      if (body.raw) { const h = await getText('https://www.bing.com/search?q=' + encodeURIComponent(String(body.q)) + '&setlang=en&count=10', 8000); const i = h.indexOf('<h2', h.indexOf('b_algo')); return json({ len: h.length, sample: h.slice(i, i + 1800) }); }
      const r = await webSearchFree(String(body.q || 'IELTS test fee Tajikistan'));
      return json(r);
    }
    if (body.probe === 'search') {
      const out: Record<string, string> = {};
      for (const m of CHOOSABLE) {
        const t0 = Date.now();
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY! },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'IELTS test fee in Tajikistan 2026' }] }], tools: [{ google_search: {} }], generationConfig: { maxOutputTokens: 300 } }) }).catch(e => ({ status: 0, json: async () => ({ error: { message: String(e) } }) }) as unknown as Response);
        const d = await r.json().catch(() => ({}));
        out[m] = `${r.status} ${Date.now() - t0}ms ${d?.error?.message?.slice(0, 80) || (d?.candidates?.[0]?.groundingMetadata?.groundingChunks?.length ?? 0) + ' sources'}`;
      }
      return json(out);
    }
    return json(await diag({ prompts: body.prompts, context: body.context, steps: body.steps, model: body.model, dialog: !!body.dialog, files: Array.isArray(body.files) ? body.files.slice(0, 4) : undefined }));
  }
  const auth = req.headers.get('Authorization');
  if (!auth) return json({ error: 'auth' }, 401);

  const db = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const admin = createClient(SUPABASE_URL, SERVICE, { auth: { persistSession: false } });
  const { data: { user } } = await db.auth.getUser();
  if (!user) return json({ error: 'auth' }, 401);

  const now = nowTZ();
  const [role, usage, limRow] = await Promise.all([
    admin.from('app_roles').select('role').eq('user_id', user.id).maybeSingle(),
    admin.from('ai_usage').select('count').eq('user_id', user.id).eq('day', now.date).maybeSingle(),
    admin.from('ai_limits').select('daily_limit,unlimited').eq('user_id', user.id).maybeSingle(),
  ]);
  if (role.error || usage.error || limRow.error) console.error('roles/usage/limits', role.error?.message, usage.error?.message, limRow.error?.message);
  const owner = role.data?.role === 'owner';
  const unlimited = owner || !!limRow.data?.unlimited;
  const used = usage.data?.count || 0;
  const limit: number | null = unlimited ? null : (limRow.data?.daily_limit ?? DAILY_LIMIT);
  const overLimit = !unlimited && limit !== null && used >= limit;

  if (body.action === 'status') {
    return json({ owner, unlimited, used, limit, default_limit: DAILY_LIMIT, ready: !!GEMINI_KEY, email: user.email, models: CHOOSABLE, default: MODEL, teachers: Object.keys(TEACHERS) });
  }

  // ---- Управление пользователями и лимитами Gemini (ТОЛЬКО для владельца) ----
  if (body.action === 'admin_users') {
    if (!owner) return json({ error: 'forbidden' }, 403);
    // deno-lint-ignore no-explicit-any
    const authUsers: any[] = [];
    for (let page = 1; page <= 10; page++) {
      const lu = await admin.auth.admin.listUsers({ page, perPage: 200 });
      if (lu.error) return json({ error: 'admin', detail: lu.error.message }, 500);
      const batch = lu.data?.users || [];
      authUsers.push(...batch);
      if (batch.length < 200) break;
    }
    const [profs, roles, limits, usages, chats, letters, reports] = await Promise.all([
      admin.from('profiles').select('id,name').limit(5000),
      admin.from('app_roles').select('user_id,role').limit(500),
      admin.from('ai_limits').select('user_id,daily_limit,unlimited,note,updated_at').limit(5000),
      admin.from('ai_usage').select('user_id,day,count').limit(20000),
      admin.from('ai_chats').select('user_id,updated_at').limit(20000),
      admin.from('ai_letters').select('user_id,date').limit(20000),
      admin.from('ai_reports').select('user_id,week_start').limit(10000),
    ]);
    const profBy = new Map<string, string>();
    for (const p of profs.data || []) profBy.set(p.id, p.name || '');
    const roleBy = new Map<string, string>();
    for (const r of roles.data || []) roleBy.set(r.user_id, r.role);
    const limBy = new Map<string, { daily_limit: number | null; unlimited: boolean; note: string | null }>();
    for (const l of limits.data || []) limBy.set(l.user_id, l);

    const todayBy = new Map<string, number>();
    const totalBy = new Map<string, number>();
    const lastAiBy = new Map<string, string>();
    const bumpLast = (id: string, d?: string | null) => {
      if (!d) return;
      const prev = lastAiBy.get(id);
      if (!prev || d > prev) lastAiBy.set(id, d);
    };
    for (const u of usages.data || []) {
      const c = Number(u.count) || 0;
      totalBy.set(u.user_id, (totalBy.get(u.user_id) || 0) + c);
      if (u.day === now.date) todayBy.set(u.user_id, c);
      if (c > 0) bumpLast(u.user_id, String(u.day));
    }
    const chatsBy = new Map<string, number>();
    for (const c of chats.data || []) {
      chatsBy.set(c.user_id, (chatsBy.get(c.user_id) || 0) + 1);
      bumpLast(c.user_id, String(c.updated_at || '').slice(0, 10));
    }
    const lettersBy = new Map<string, number>();
    for (const l of letters.data || []) {
      lettersBy.set(l.user_id, (lettersBy.get(l.user_id) || 0) + 1);
      bumpLast(l.user_id, String(l.date || ''));
    }
    const reportsBy = new Map<string, number>();
    for (const r of reports.data || []) {
      reportsBy.set(r.user_id, (reportsBy.get(r.user_id) || 0) + 1);
      bumpLast(r.user_id, String(r.week_start || ''));
    }

    const users = authUsers.map(u => {
      const isOwn = roleBy.get(u.id) === 'owner';
      const lim = limBy.get(u.id);
      const isUnlim = isOwn || !!lim?.unlimited;
      const customLimit = !isOwn && !lim?.unlimited && lim?.daily_limit !== null && lim?.daily_limit !== undefined ? lim.daily_limit : null;
      const usedToday = todayBy.get(u.id) || 0;
      const usedTotal = totalBy.get(u.id) || 0;
      const chatsCount = chatsBy.get(u.id) || 0;
      const lettersCount = lettersBy.get(u.id) || 0;
      const reportsCount = reportsBy.get(u.id) || 0;
      const usedGemini = usedTotal > 0 || chatsCount > 0 || lettersCount > 0 || reportsCount > 0;
      return {
        id: u.id,
        email: u.email || '',
        name: profBy.get(u.id) || '',
        owner: isOwn,
        unlimited: isUnlim,
        daily_limit: customLimit,
        effective_limit: isUnlim ? null : (customLimit ?? DAILY_LIMIT),
        is_default: !isOwn && !lim?.unlimited && customLimit === null,
        note: lim?.note || '',
        used_today: usedToday,
        used_total: usedTotal,
        chats_count: chatsCount,
        letters_count: lettersCount,
        used_gemini: usedGemini,
        last_ai_at: lastAiBy.get(u.id) || null,
        created_at: u.created_at || null,
        last_sign_in_at: u.last_sign_in_at || null,
      };
    }).sort((a, b) =>
      Number(a.owner) - Number(b.owner)
      || Number(b.used_gemini) - Number(a.used_gemini)
      || b.used_today - a.used_today
      || b.used_total - a.used_total
      || String(b.last_ai_at || '').localeCompare(String(a.last_ai_at || ''))
      || String(b.created_at || '').localeCompare(String(a.created_at || ''))
    );

    return json({ ok: true, today: now.date, default_limit: DAILY_LIMIT, users });
  }

  if (body.action === 'admin_set_limit') {
    if (!owner) return json({ error: 'forbidden' }, 403);
    const targetId = String(body.target_user_id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId)) return json({ error: 'bad_user' }, 400);
    const tRole = await admin.from('app_roles').select('role').eq('user_id', targetId).maybeSingle();
    if (tRole.data?.role === 'owner') return json({ error: 'owner_unchangeable' }, 400);

    const mode = String(body.mode || 'custom');
    const noteProvided = typeof body.note === 'string';
    const note = noteProvided ? (body.note.trim().slice(0, 200) || null) : undefined;
    const updated_at = new Date().toISOString();

    if (mode === 'default') {
      if (noteProvided && note) {
        const w = await admin.from('ai_limits').upsert({ user_id: targetId, unlimited: false, daily_limit: null, note, updated_at });
        if (w.error) return json({ error: 'db', detail: w.error.message }, 500);
      } else {
        const w = await admin.from('ai_limits').delete().eq('user_id', targetId);
        if (w.error) return json({ error: 'db', detail: w.error.message }, 500);
      }
      return json({ ok: true, user_id: targetId, mode: 'default', unlimited: false, daily_limit: null, effective_limit: DAILY_LIMIT });
    }
    if (mode === 'unlimited') {
      const row: Record<string, unknown> = { user_id: targetId, unlimited: true, daily_limit: null, updated_at };
      if (noteProvided) row.note = note;
      const w = await admin.from('ai_limits').upsert(row);
      if (w.error) return json({ error: 'db', detail: w.error.message }, 500);
      return json({ ok: true, user_id: targetId, mode: 'unlimited', unlimited: true, daily_limit: null, effective_limit: null });
    }
    const n = Math.floor(Number(body.daily_limit));
    if (!Number.isFinite(n) || n < 0 || n > 1000000) return json({ error: 'bad_limit' }, 400);
    const row: Record<string, unknown> = { user_id: targetId, unlimited: false, daily_limit: n, updated_at };
    if (noteProvided) row.note = note;
    const w = await admin.from('ai_limits').upsert(row);
    if (w.error) return json({ error: 'db', detail: w.error.message }, 500);
    return json({ ok: true, user_id: targetId, mode: 'custom', unlimited: false, daily_limit: n, effective_limit: n });
  }

  if (body.action === 'admin_reset_usage') {
    if (!owner) return json({ error: 'forbidden' }, 403);
    const targetId = String(body.target_user_id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId)) return json({ error: 'bad_user' }, 400);
    const w = await admin.from('ai_usage').upsert({ user_id: targetId, day: now.date, count: 0 });
    if (w.error) return json({ error: 'db', detail: w.error.message }, 500);
    return json({ ok: true, user_id: targetId, day: now.date, used_today: 0 });
  }

  if (!GEMINI_KEY) return json({ error: 'no_key', owner, unlimited, used, limit }, 503);
  // ---- Недельный отчёт: кэш на неделю; повторная генерация для не-владельца — в лимит ----
  if (body.action === 'weekly') {
    const week = typeof body.week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.week) ? body.week : null;
    if (!week) return json({ error: 'empty' }, 400);
    const ex = await db.from('ai_reports').select('data').eq('week_start', week).maybeSingle();
    if (ex.data?.data?.summary && !body.force) return json({ report: ex.data.data, cached: true });
    if ((body.force && overLimit) || (!unlimited && limit === 0)) return json({ error: 'limit', owner, unlimited, used, limit }, 429);
    const [p2, m2] = await Promise.all([db.from('profiles').select('name,theme,settings').maybeSingle(), db.from('ai_memory').select('fact').limit(30)]);
    try {
      const report = await makeWeekly({ name: p2.data?.name, why: p2.data?.settings?.why, owner, week, stats: String(body.stats || ''), facts: (m2.data || []).map((m: { fact: string }) => m.fact) });
      await db.from('ai_reports').upsert({ user_id: user.id, week_start: week, data: report });
      if (body.force && !owner) await admin.from('ai_usage').upsert({ user_id: user.id, day: now.date, count: used + 1 });
      return json({ report });
    } catch (e) {
      const msg = String((e as Error).message || e);
      return json({ error: /high demand|overloaded|timeout|unavailable|429|quota/i.test(msg) ? 'busy' : 'gemini', detail: msg.slice(0, 200) }, 502);
    }
  }

  // ---- Мотивационные письма на день: один запрос в день, в лимит не входит ----
  if (body.action === 'letters') {
    const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : now.date;
    const ex = await db.from('ai_letters').select('data').eq('date', date).maybeSingle();
    if (ex.data?.data?.morning) return json({ letters: ex.data.data, cached: true });
    if (!unlimited && limit === 0) return json({ error: 'limit', owner, unlimited, used, limit }, 429);
    const [prof1, mem1] = await Promise.all([db.from('profiles').select('name,theme,settings').maybeSingle(), db.from('ai_memory').select('fact').limit(30)]);
    const plan = String(body.plan || '').slice(0, 6000);
    try {
      const letters = await makeLetters({ why: prof1.data?.settings?.why, name: prof1.data?.name, owner, date, facts: (mem1.data || []).map((m: { fact: string }) => m.fact), plan });
      await db.from('ai_letters').upsert({ user_id: user.id, date, data: letters });
      return json({ letters });
    } catch (e) {
      const msg = String((e as Error).message || e);
      return json({ error: /high demand|overloaded|timeout|unavailable|429|quota/i.test(msg) ? 'busy' : 'gemini', detail: msg.slice(0, 200) }, 502);
    }
  }

  if (overLimit) return json({ error: 'limit', owner, unlimited, used, limit }, 429);

  // ---- «Собрать память из чатов»: ИИ перечитывает переписку и записывает важные факты ----
  if (body.action === 'distill') {
    const [msgs, mem0, prof0] = await Promise.all([
      db.from('ai_messages').select('role,content,created_at').order('created_at', { ascending: false }).limit(120),
      db.from('ai_memory').select('id,fact').order('created_at'),
      db.from('profiles').select('name').maybeSingle(),
    ]);
    const talk = (msgs.data || []).reverse().map((m: { role: string; content: string }) => `${m.role === 'user' ? 'Пользователь' : 'Помощник'}: ${m.content.slice(0, 400)}`).join('\n');
    if (!talk.trim()) return json({ reply: 'Пока нечего запоминать — поговори со мной в чате, и я всё учту.', actions: [], changed: false, owner, unlimited, used, limit });
    const sys = `Ты — память помощника «Мой день». Пользователь: ${prof0.data?.name || 'без имени'}. Сегодня ${now.date}.
Прочитай переписку и вызови remember для КАЖДОГО устойчивого и полезного на будущее факта о пользователе: цели, учёба, работа, расписание, привычки, предпочтения, трудности, важные люди и даты.
Не запоминай разовые просьбы, приветствия и сами вопросы. Не повторяй уже записанное. Максимум 10 фактов, каждый — одно короткое предложение в третьем лице.
Уже записано:
${(mem0.data || []).map((m: { fact: string }) => '- ' + m.fact).join('\n') || '(пусто)'}
После записи ответь одним предложением, сколько фактов добавил.`;
    try {
      const rr = await converse(sys, [{ role: 'user', parts: [{ text: `Переписка:\n${talk.slice(-14000)}` }] }], db, user.id, undefined, { request: 'Собрать память из моих чатов', effort: 'fast' });
      if (!owner) await admin.from('ai_usage').upsert({ user_id: user.id, day: now.date, count: used + 1 });
      return json({ reply: rr.reply, actions: rr.actions, changed: false, owner, unlimited, used: owner ? used : used + 1, limit, model: rr.model });
    } catch (e) {
      const msg = String((e as Error).message || e);
      return json({ error: /high demand|overloaded|timeout|unavailable|429|quota/i.test(msg) ? 'busy' : 'gemini', detail: msg, owner, unlimited, used, limit }, 502);
    }
  }

  // вложения: фото, PDF, аудио, видео, текст (файлы уже лежат в хранилище пользователя ai-files/<uid>/…)
  type FileRef = { path: string; name: string; mime: string; size: number };
  const files: FileRef[] = (Array.isArray(body.files) ? body.files : []).slice(0, 6)
    .filter((f: FileRef) => f && typeof f.path === 'string' && f.path.startsWith(user.id + '/') && !f.path.includes('..'))
    .map((f: FileRef) => ({ path: f.path, name: String(f.name || 'файл').slice(0, 120), mime: String(f.mime || 'application/octet-stream').slice(0, 80), size: Number(f.size) || 0 }));
  const message = String(body.message || '').trim().slice(0, 4000);
  if (!message && !files.length) return json({ error: 'empty' }, 400);

  // ---- чат ----
  let chatId: string | null = typeof body.chat_id === 'string' ? body.chat_id : null;
  let chatTitle = '';
  let chatTeacher: TeacherId | null = null;
  if (chatId) {
    const c = await db.from('ai_chats').select('id,title,teacher').eq('id', chatId).maybeSingle();
    if (!c.data) chatId = null; else {
      chatTitle = c.data.title;
      const t = c.data.teacher as TeacherId;
      chatTeacher = Object.prototype.hasOwnProperty.call(TEACHERS, t) ? t : null;
    }
  }
  const first = typeof body.model === 'string' && CHOOSABLE.includes(body.model) ? body.model : undefined;

  // ---- данные пользователя (через RLS) ----
  const shift = (n: number) => { const d = new Date(now.date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const [prof, blocks, rems, calls, pushSubs, ovs, skills, tasks, journal, mem, hist, checks, mocks, unis] = await Promise.all([
    db.from('profiles').select('name,theme,settings').maybeSingle(),
    db.from('schedule_blocks').select('id,day_type,start_time,end_time,title,kind,area,steps_text').eq('deleted', false).order('start_time'),
    db.from('reminders').select('id,title,time,days,date,active'),
    db.from('ai_calls').select('id,kind,title,message,time,days,date,active').order('time'),
    db.from('push_subscriptions').select('id').limit(1),
    db.from('day_overrides').select('date,mode,note,blocks').gte('date', now.date).lte('date', shift(14)),
    db.from('skills').select('id,name,months,daily_minutes,start_date,active'),
    db.from('day_tasks').select('id,date,start_time,end_time,title,note,url').gte('date', shift(-1)).lte('date', shift(14)).order('date'),
    db.from('journal').select('date,went_well,went_bad,tomorrow').gte('date', shift(-7)).order('date', { ascending: false }).limit(7),
    db.from('ai_memory').select('id,fact').order('created_at'),
    chatId ? db.from('ai_messages').select('role,content,files,created_at').eq('chat_id', chatId).order('created_at', { ascending: false }).limit(14) : Promise.resolve({ data: [] }),
    db.from('checks').select('date,done').gte('date', shift(-7)).eq('done', true),
    owner ? db.from('mock_tests').select('id,date,listening,reading,writing,speaking').order('date') : Promise.resolve({ data: [] }),
    owner ? db.from('universities').select('id,name,country,scholarship,deadline,docs_status,category,notes') : Promise.resolve({ data: [] }),
  ]);
  const doneByDay: Record<string, number> = {}; (checks.data || []).forEach((c: { date: string }) => { doneByDay[c.date] = (doneByDay[c.date] || 0) + 1; });
  const snapshot = {
    profile: prof.data, schedule: blocks.data, reminders: rems.data, ai_calls: calls.data || [], push_enabled: !!(pushSubs.data && pushSubs.data.length),
    day_overrides_next_14_days: ovs.data, skills: skills.data, extra_tasks: tasks.data,
    journal_last_7_days: journal.data, checked_steps_per_day_last_7: doneByDay,
    ...(owner ? { ielts_mock_tests: mocks.data, universities: unis.data } : {}),
  };
  const others = await db.from('ai_chats').select('id,title,teacher,updated_at').order('updated_at', { ascending: false }).limit(8);
  const otherChats = (others.data || []).filter((c: { id: string }) => c.id !== chatId).slice(0, 6)
    .map((c: { title: string; teacher?: string; updated_at: string }) => `- «${c.title}»${c.teacher && TEACHERS[c.teacher as TeacherId] ? ` [${TEACHERS[c.teacher as TeacherId].name}]` : ''} (${String(c.updated_at).slice(0, 10)})`).join('\n');
  const prefs = normalizeAiPrefs(body.ai_prefs, prof.data?.settings?.ai_prefs);
  if (!chatTeacher) chatTeacher = prefs.teacher;
  const system = buildSystem({ why: prof.data?.settings?.why, name: prof.data?.name, now, owner, memory: mem.data || [], snapshot, context: body.context, otherChats, prefs });

  // история: старые → новые; первая реплика должна быть от пользователя
  // deno-lint-ignore no-explicit-any
  const histRows = (hist.data || []).reverse() as { role: string; content: string; files?: FileRef[] | null }[];
  // файлы: новые + из 3 последних сообщений с файлами (чтобы на уточняющий вопрос ИИ снова видел фото), не больше 14 МБ
  let budget = 14 * 1024 * 1024; const fileParts = new Map<FileRef, any[]>(); const failedFiles: string[] = [];
  const withFiles = [...histRows.filter(m => m.role === 'user' && m.files?.length).slice(-3).flatMap(m => m.files!), ...files];
  for (const f of [...withFiles].reverse()) { // сначала новые
    try {
      if (f.size > budget) { if (files.includes(f)) failedFiles.push(`${f.name}: слишком большой`); continue; }
      const dl = await db.storage.from('ai-files').download(f.path);
      if (dl.error || !dl.data) throw new Error(dl.error?.message || 'нет файла');
      const u8 = new Uint8Array(await dl.data.arrayBuffer()); budget -= u8.length;
      if (/^text\/|json|csv|xml/.test(f.mime)) fileParts.set(f, [{ text: `Файл «${f.name}»:\n${new TextDecoder().decode(u8).slice(0, 60000)}` }]);
      else fileParts.set(f, [{ text: `Файл «${f.name}» (${f.mime}):` }, { inlineData: { mimeType: f.mime, data: b64(u8) } }]);
    } catch (e) { if (files.includes(f)) failedFiles.push(`${f.name}: ${String((e as Error).message || e).slice(0, 80)}`); }
  }
  const isRetry = body.retry === true;
  const lastHist = histRows[histRows.length - 1];
  const alreadySavedUser = !!(isRetry && lastHist && lastHist.role === 'user' && (lastHist.content || '') === message);
  const partsFor = (fs?: FileRef[] | null) => (fs || []).flatMap(f => fileParts.get(f) || [{ text: `(было вложение «${f.name}»)` }]);
  // deno-lint-ignore no-explicit-any
  let contents: any[] = histRows.map(m => ({ role: m.role, parts: [...(m.role === 'user' ? partsFor(m.files) : []), { text: m.content || '(без текста)' }] }));
  while (contents.length && contents[0].role !== 'user') contents.shift();
  if (files.length && !fileParts.size && !message) return json({ error: 'files', detail: failedFiles.join('; ') }, 400);
  if (!alreadySavedUser) {
    contents.push({ role: 'user', parts: [...partsFor(files.filter(f => fileParts.has(f))), { text: message || (files.length ? 'Посмотри вложение и помоги с ним.' : '') }] });
  }

  // ВАЖНО: сохраняем чат и сообщение пользователя в БД СРАЗУ ДО обращения к Gemini,
  // чтобы при таймауте, обрыве связи или переключении вкладки сообщение НИКОГДА не пропало.
  const tUser = Date.now();
  const userIso = new Date(tUser).toISOString();
  if (!chatId) {
    const named = message || ('📎 ' + files.map(f => f.name).join(', '));
    chatTitle = named.replace(/\s+/g, ' ').slice(0, 48) + (named.length > 48 ? '…' : '');
    chatTeacher = prefs.teacher;
    const c = await db.from('ai_chats').insert({ user_id: user.id, title: chatTitle, teacher: chatTeacher, updated_at: userIso }).select('id').single();
    chatId = c.data?.id || null;
  } else {
    await db.from('ai_chats').update({ updated_at: userIso }).eq('id', chatId);
  }
  let savedUserMsg = alreadySavedUser;
  if (chatId && !alreadySavedUser) {
    const ins = await db.from('ai_messages').insert({
      user_id: user.id, chat_id: chatId, role: 'user', content: message, files: files.length ? files : null, created_at: userIso,
    });
    if (!ins.error) savedUserMsg = true;
  }

  let r;
  try { r = await converse(system, contents, db, user.id, first, { request: message, chatId, steps: body.steps && typeof body.steps === 'object' ? body.steps : {}, pushEnabled: snapshot.push_enabled, webMode: prefs.webMode }); }
  catch (e) {
    const msg = String((e as Error).message || e);
    const trace = (e as { log?: string[] }).log?.join(' | ') || '';
    console.error('gemini', msg, trace);
    return json({ error: /high demand|overloaded|timeout|unavailable|429|quota/i.test(msg) ? 'busy' : 'gemini', detail: msg, owner, unlimited, used, limit, chat_id: chatId, title: chatTitle, chat_teacher: chatTeacher, saved_user_msg: savedUserMsg }, 502);
  }

  // считаем только успешные запросы
  if (!owner) await admin.from('ai_usage').upsert({ user_id: user.id, day: now.date, count: used + 1 });
  const replyIso = new Date(Math.max(Date.now(), tUser + 2)).toISOString();
  if (chatId) {
    await db.from('ai_chats').update({ updated_at: replyIso }).eq('id', chatId);
    await db.from('ai_messages').insert({
      user_id: user.id, chat_id: chatId, role: 'model', content: r.reply, model: r.model, teacher: prefs.teacher,
      actions: r.actions.length ? r.actions : null, failed: r.failed.length ? r.failed : null, sources: r.sources.length ? r.sources : null, created_at: replyIso,
    });
  }
  return json({ reply: r.reply, actions: r.actions, failed: [...failedFiles.map(x => 'файл не прочитан — ' + x), ...r.failed], sources: r.sources, client_actions: r.clientActions || [], changed: r.actions.length > 0, owner, unlimited, used: owner ? used : used + 1, limit, model: r.model, teacher: prefs.teacher, chat_id: chatId, title: chatTitle, chat_teacher: chatTeacher, saved_user_msg: savedUserMsg });
});
