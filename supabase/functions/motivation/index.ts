// Edge Function «motivation»: живые мотивационные письма дня и свежая мотивация из интернета.
// Ищет реальные цитаты, истории преодоления и советы из психологии в сети и оформляет их под план пользователя.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY');
const MODELS = (Deno.env.get('GEMINI_MOTIVATION_MODELS') || 'gemini-3.5-flash-lite,gemini-3.8-flash,gemini-3.7-flash,gemini-4-hydrogen')
  .split(',').map(x => x.trim()).filter(Boolean);
const TZ = 'Asia/Dushanbe';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function nowDate() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Mobile Safari/537.36';
const strip = (h: string) => h
  .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/\s+/g, ' ').trim();

function bingUrl(href: string) {
  href = href.replace(/&amp;/g, '&');
  const u = /[?&]u=a1([^&]+)/.exec(href);
  if (u) { try { return atob(u[1].replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((u[1].length + 3) % 4)); } catch { /* */ } }
  return href;
}

async function getText(url: string, ms = 5500) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ru,en;q=0.8' }, signal: ctrl.signal, redirect: 'follow' });
    return r.ok ? await r.text() : '';
  } catch { return ''; } finally { clearTimeout(t); }
}

const MOTIVATION_TOPICS = [
  { q: 'как выйти из зоны комфорта психология маленькие шаги', lang: 'ru', theme: 'выход из зоны комфорта' },
  { q: 'психология прокрастинации правило 2 минут как начать действовать', lang: 'ru', theme: 'победа над ленью' },
  { q: 'Джеймс Клир Атомные привычки цитаты дисциплина', lang: 'ru', theme: 'сила маленьких привычек' },
  { q: 'Марк Аврелий Сенека стоицизм цитаты действие дисциплина', lang: 'ru', theme: 'стоическая стойкость' },
  { q: 'Кэрол Дуэк гибкое мышление рост через трудности', lang: 'ru', theme: 'мышление роста' },
  { q: 'история успеха преодоление лени и провалов известные люди', lang: 'ru', theme: 'история преодоления' },
  { q: 'James Clear Atomic Habits discipline quote overcome procrastination', lang: 'en', theme: 'атомные привычки' },
  { q: 'psychologist advice overcoming comfort zone inertia micro habits', lang: 'en', theme: 'научный взгляд на привычки' },
  { q: 'дофамин мотивация и сила воли нейробиология как победить прокрастинацию', lang: 'ru', theme: 'как работает мозг и мотивация' },
  { q: 'Мел Роббинс правило 5 секунд как заставить себя действовать', lang: 'ru', theme: 'импульс к действию' },
];

type WebHit = { title: string; url: string; snippet: string };

async function searchMotivationWeb(seed: number): Promise<{ theme: string; hits: WebHit[]; quoteHint: string }> {
  const pick = MOTIVATION_TOPICS[Math.abs(seed) % MOTIVATION_TOPICS.length];
  const [bingHtml, zenRaw, wikiRaw] = await Promise.all([
    getText(`https://www.bing.com/search?q=${encodeURIComponent(pick.q)}&setlang=${pick.lang}&count=8`, 5500),
    getText('https://zenquotes.io/api/random', 3500),
    getText(`https://ru.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=3&srsearch=${encodeURIComponent(pick.theme)}`, 4000),
  ]);

  const hits: WebHit[] = [];
  for (const li of bingHtml.split('<li class="b_algo"').slice(1)) {
    const a = /class="b_algoheader"[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>\s*<h2[^>]*>([\s\S]*?)<\/h2>/.exec(li) || /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(li);
    if (!a) continue;
    const url = bingUrl(a[1]);
    if (!/^https?:\/\//.test(url) || /bing\.com|microsoft\.com\/en-us\/bing/.test(url)) continue;
    const p = /class="b_caption"[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/.exec(li) || /<p[^>]*>([\s\S]*?)<\/p>/.exec(li);
    const title = strip(a[2]).slice(0, 120);
    const snippet = p ? strip(p[1]).slice(0, 320) : '';
    if (title && snippet.length > 35) hits.push({ title, url, snippet });
    if (hits.length >= 5) break;
  }

  if (hits.length < 2 && wikiRaw) {
    try {
      const ws = JSON.parse(wikiRaw)?.query?.search || [];
      for (const x of ws) {
        hits.push({
          title: String(x.title || ''),
          url: 'https://ru.wikipedia.org/wiki/' + encodeURIComponent(String(x.title || '').replace(/ /g, '_')),
          snippet: strip(String(x.snippet || '')).slice(0, 280),
        });
      }
    } catch { /* ignore */ }
  }

  let quoteHint = '';
  if (zenRaw) {
    try {
      const z = JSON.parse(zenRaw);
      if (Array.isArray(z) && z[0]?.q && z[0]?.a && !/too many requests/i.test(z[0].q)) {
        quoteHint = `"${z[0].q}" — ${z[0].a} (источник: https://zenquotes.io)`;
        hits.push({ title: `Цитата дня — ${z[0].a}`, url: 'https://zenquotes.io', snippet: `${z[0].q} — ${z[0].a}` });
      }
    } catch { /* ignore */ }
  }

  return { theme: pick.theme, hits: hits.slice(0, 6), quoteHint };
}

// deno-lint-ignore no-explicit-any
async function callGeminiJson(system: string, userText: string, schema: Record<string, unknown>, maxTokens = 2600): Promise<{ data: any; model: string }> {
  let lastErr = 'no_model';
  for (const m of MODELS) {
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 24000);
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY! },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: userText }] }],
          generationConfig: { temperature: 0.92, maxOutputTokens: maxTokens, responseMimeType: 'application/json', responseSchema: schema },
        }),
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      clearTimeout(timer);
      if (res.ok) {
        // deno-lint-ignore no-explicit-any
        const txt = (data?.candidates?.[0]?.content?.parts || []).filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join('');
        if (txt) return { data: JSON.parse(txt), model: m };
      }
      lastErr = `${m} ${res.status}: ${String(data?.error?.message || '').slice(0, 120)}`;
    } catch (e) {
      clearTimeout(timer);
      lastErr = `${m}: ${String((e as Error).message || e).slice(0, 80)}`;
    }
  }
  throw new Error(lastErr);
}

function validUrl(u: unknown, allowed: WebHit[]): string {
  const s = String(u || '').trim();
  if (/^https?:\/\//i.test(s) && allowed.some(h => h.url === s)) return s;
  return allowed[0]?.url || '';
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
  if (!GEMINI_KEY) return json({ error: 'no_key' }, 503);

  const [role, lim] = await Promise.all([
    admin.from('app_roles').select('role').eq('user_id', user.id).maybeSingle(),
    admin.from('ai_limits').select('daily_limit,unlimited').eq('user_id', user.id).maybeSingle(),
  ]);
  const owner = role.data?.role === 'owner';
  if (!owner && !lim.data?.unlimited && lim.data?.daily_limit === 0) return json({ error: 'limit' }, 429);

  const body = await req.json().catch(() => ({}));
  const action = String(body.action || 'fresh');
  const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : nowDate();

  // ---- Ежедневные письма + мотивация из интернета (кэшируется в ai_letters на день) ----
  if (action === 'daily') {
    const ex = await db.from('ai_letters').select('data').eq('date', date).maybeSingle();
    if (ex.data?.data?.morning && ex.data?.data?.quote && !body.force) {
      return json({ ok: true, letters: ex.data.data, cached: true });
    }
    const [prof, mem, web] = await Promise.all([
      db.from('profiles').select('name,settings').maybeSingle(),
      db.from('ai_memory').select('fact').limit(25),
      searchMotivationWeb(Number(date.replace(/-/g, '')) + (body.force ? Math.floor(Date.now() / 1000) : 0)),
    ]);
    const facts = (mem.data || []).map((m: { fact: string }) => m.fact).join('; ');
    const why = prof.data?.settings?.why || '';
    const plan = String(body.plan || '').slice(0, 5000);
    const webCtx = web.hits.map((h, i) => `[${i + 1}] ${h.title} (${h.url}): ${h.snippet}`).join('\n');

    const sys = `Ты — живой, искренний наставник и психолог привычек в приложении «Мой день». Пиши по-русски, на «ты», тепло и сильно — без штампов и воды.
Имя: ${prof.data?.name || 'друг'}. Дата: ${date}. Тема дня из интернета: ${web.theme}.
${owner ? 'Главная цель: IELTS 6.5 10 января — единственный шанс. Потом Computer Science.' : ''}
${why ? `Его «зачем»: ${why}.` : ''}
Факты о человеке: ${facts || 'пока немного'}.
Опирайся на РЕАЛЬНЫЕ материалы из интернета ниже — выбери самую сильную мысль/цитату/факт, переведи красиво на русский (если на английском), укажи реального автора/источник и точный URL ТОЛЬКО из списка ниже.
Верни JSON:
- morning: утреннее письмо на сегодня (3–5 живых предложений: энергия, опора на его день и выход из зоны комфорта)
- quote: яркая реальная цитата или короткий факт из интернета (1–2 предложения)
- author: автор цитаты или источник идеи (например «Джеймс Клир» или «Марк Аврелий»)
- source_title: короткое название статьи/сайта из списка ниже
- source_url: точный URL из списка ниже (не выдумывай!)
- micro_step: один конкретный шаг на 2 минуты, который ломает инерцию прямо сейчас
- blocks: массив {id, text} — для каждого блока плана короткое живое письмо (1–2 предложения)
- cheers: 12 ярких коротких похвал (до 10 слов) за выполненный шаг`;

    try {
      const { data: p, model } = await callGeminiJson(
        sys,
        `Материалы из интернета:\n${webCtx || web.quoteHint || '(используй проверенную известную цитату по теме)'}\n\nПлан на день:\n${plan || '(план пустой — напиши вдохновляющее письмо)'}`,
        {
          type: 'OBJECT',
          properties: {
            morning: { type: 'STRING' },
            quote: { type: 'STRING' },
            author: { type: 'STRING' },
            source_title: { type: 'STRING' },
            source_url: { type: 'STRING' },
            micro_step: { type: 'STRING' },
            blocks: { type: 'ARRAY', items: { type: 'OBJECT', properties: { id: { type: 'STRING' }, text: { type: 'STRING' } }, required: ['id', 'text'] } },
            cheers: { type: 'ARRAY', items: { type: 'STRING' } },
          },
          required: ['morning', 'quote', 'author', 'micro_step', 'blocks', 'cheers'],
        },
        3400,
      );
      const srcUrl = validUrl(p.source_url, web.hits);
      const letters = {
        morning: String(p.morning || '').slice(0, 1200),
        quote: String(p.quote || '').slice(0, 420),
        author: String(p.author || '').slice(0, 100),
        source_title: String(p.source_title || web.hits[0]?.title || '').slice(0, 110),
        source_url: srcUrl,
        micro_step: String(p.micro_step || '').slice(0, 220),
        blocks: Object.fromEntries((p.blocks || []).filter((b: { id: string; text: string }) => b?.id && b?.text).map((b: { id: string; text: string }) => [String(b.id), String(b.text).slice(0, 500)])),
        cheers: (p.cheers || []).map(String).filter(Boolean).slice(0, 16),
        model,
        web_at: new Date().toISOString(),
      };
      if (!letters.morning) throw new Error('empty_daily');
      await db.from('ai_letters').upsert({ user_id: user.id, date, data: letters });
      return json({ ok: true, letters });
    } catch (e) {
      return json({ ok: false, error: 'gen_failed', detail: String((e as Error).message || e).slice(0, 180) }, 502);
    }
  }

  // ---- Свежая мотивация из интернета по кнопке (в любой момент, без повторов) ----
  const avoid = Array.isArray(body.avoid) ? body.avoid.map(String).slice(-8) : [];
  const seed = Math.floor(Math.random() * 10000) + avoid.length;
  const [prof, web] = await Promise.all([
    db.from('profiles').select('name,settings').maybeSingle(),
    searchMotivationWeb(seed),
  ]);
  const why = prof.data?.settings?.why || '';
  const webCtx = web.hits.map((h, i) => `[${i + 1}] ${h.title} (${h.url}): ${h.snippet}`).join('\n');

  const sys = `Ты — сильный, живой наставник в приложении «Мой день». Пиши по-русски, на «ты», искренне, энергично и конкретно — без банальностей.
Имя: ${prof.data?.name || 'друг'}. Тема из интернета: ${web.theme}.
${why ? `Его «зачем»: ${why}.` : ''}
${avoid.length ? `НЕ повторяй эти уже показанные цитаты/темы: ${avoid.join(' | ')}` : ''}
Возьми реальную идею, цитату или мини-историю из материалов интернета ниже и оформи короткое живое письмо-импульс, которое реально помогает встать и сделать первый шаг из зоны комфорта.
Верни JSON:
- title: живой короткий заголовок письма (до 45 символов)
- text: 2–4 сильных человеческих предложения (история/разбор мысли из интернета + обращение лично к пользователю)
- quote: точная вдохновляющая цитата или вывод (1–2 предложения)
- author: имя автора / учёного / спортсмена
- source_title: короткое название статьи/сайта из списка ниже
- source_url: точный URL из списка ниже (не выдумывай!)
- micro_step: одно действие на 2 минуты прямо сейчас`;

  try {
    const { data: p, model } = await callGeminiJson(
      sys,
      `Свежие материалы из интернета:\n${webCtx || web.quoteHint || '(используй реальную известную цитату и психологический принцип выхода из зоны комфорта)'}`,
      {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          text: { type: 'STRING' },
          quote: { type: 'STRING' },
          author: { type: 'STRING' },
          source_title: { type: 'STRING' },
          source_url: { type: 'STRING' },
          micro_step: { type: 'STRING' },
        },
        required: ['title', 'text', 'quote', 'author', 'micro_step'],
      },
      1400,
    );
    const srcUrl = validUrl(p.source_url, web.hits);
    return json({
      ok: true,
      letter: {
        title: String(p.title || 'Импульс дня').slice(0, 70),
        sub: `Из интернета · ${web.theme}`,
        text: String(p.text || '').slice(0, 900),
        quote: String(p.quote || '').slice(0, 380),
        author: String(p.author || '').slice(0, 100),
        source_title: String(p.source_title || web.hits[0]?.title || '').slice(0, 110),
        source_url: srcUrl,
        micro_step: String(p.micro_step || '').slice(0, 220),
        model,
      },
    });
  } catch (e) {
    return json({ ok: false, error: 'gen_failed', detail: String((e as Error).message || e).slice(0, 180) }, 502);
  }
});
