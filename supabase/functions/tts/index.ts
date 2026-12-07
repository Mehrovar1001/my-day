// Edge Function «tts»: естественная студийная голосовая озвучка звонков ИИ (Gemini 3.8 Neural TTS).
// Ключ Gemini хранится только в секретах Supabase (GEMINI_API_KEY) и никогда не попадает в браузер.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY');

const TTS_MODELS = (Deno.env.get('GEMINI_TTS_MODELS') || 'gemini-3.8-flash-tts,gemini-3.8-flash-lite-tts,gemini-2.5-flash-preview-tts')
  .split(',').map(x => x.trim()).filter(Boolean);

const TTS_VOICES = new Set([
  'Charon', 'Orus', 'Puck', 'Fenrir', 'Algieba', 'Sadaltager', 'Achird', 'Alnilam',
  'Aoede', 'Kore', 'Zephyr', 'Leda', 'Despina', 'Sulafat',
]);

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'X-TTS-Model, X-TTS-Voice, X-TTS-Lang',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const ttsSchemaOk: Record<string, number> = {};
const ttsSkipUntil: Record<string, number> = {};

function b64ToU8(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function ensureWav(bytes: Uint8Array, mimeType: string): Uint8Array {
  // Unary gemini-3.8-flash-tts возвращает готовый RIFF WAV; для raw PCM (audio/L16) добавляем 44-байтный WAV-заголовок.
  if (bytes.length > 44 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return bytes;
  const m = /rate=(\d+)/i.exec(mimeType || '');
  const rate = m ? Number(m[1]) : 24000;
  const wav = new Uint8Array(44 + bytes.length);
  const dv = new DataView(wav.buffer);
  const wr = (off: number, str: string) => { for (let i = 0; i < str.length; i++) wav[off + i] = str.charCodeAt(i); };
  wr(0, 'RIFF'); dv.setUint32(4, 36 + bytes.length, true); wr(8, 'WAVE');
  wr(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  wr(36, 'data'); dv.setUint32(40, bytes.length, true);
  wav.set(bytes, 44);
  return wav;
}

function detectLang(text: string, reqLang?: unknown): 'ru-RU' | 'en-US' {
  if (reqLang === 'en-US' || reqLang === 'en') return 'en-US';
  if (reqLang === 'ru-RU' || reqLang === 'ru') return 'ru-RU';
  const ru = (text.match(/[а-яё]/gi) || []).length;
  const en = (text.match(/[a-z]/gi) || []).length;
  return en > ru * 1.35 && en >= 16 ? 'en-US' : 'ru-RU';
}

function ttsPayloads(text: string, voice: string, mode: 'call' | 'chat', lang: 'ru-RU' | 'en-US') {
  const style = mode === 'chat'
    ? (lang === 'en-US'
      ? 'Clear, expressive, natural English tutor voice explaining ideas smoothly with authentic pronunciation and comfortable listening pace'
      : 'Clear, natural, expressive Russian tutor voice explaining ideas smoothly with human intonation and comfortable listening pace')
    : 'Warm, natural, friendly conversational Russian phone call voice, authentic human intonation, relaxed clear pace';
  return [
    {
      contents: [{ role: 'user', parts: [{ text, speechMetadata: { style } }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: lang, voiceConfig: { voice } } },
    },
    {
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice } } },
    },
    {
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    },
  ];
}

async function synthesizeSpeech(text: string, voice: string, mode: 'call' | 'chat', lang: 'ru-RU' | 'en-US'): Promise<{ wav: Uint8Array; model: string }> {
  let lastErr = 'no_tts_model';
  for (const m of TTS_MODELS) {
    if ((ttsSkipUntil[m] || 0) > Date.now() && m !== TTS_MODELS[TTS_MODELS.length - 1]) continue;
    const payloads = ttsPayloads(text, voice, mode, lang);
    let v = ttsSchemaOk[m] ?? 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 26000);
      let res: Response;
      // deno-lint-ignore no-explicit-any
      let data: any = {};
      try {
        res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY! },
          body: JSON.stringify(payloads[v]),
          signal: ctrl.signal,
        });
        data = await res.json().catch(() => ({}));
      } catch (_e) {
        clearTimeout(timer); lastErr = `${m}: timeout`; break;
      }
      clearTimeout(timer);
      if (res.ok) {
        // deno-lint-ignore no-explicit-any
        const parts = (data?.candidates?.[0]?.content?.parts || []).filter((p: any) => p?.inlineData?.data);
        if (parts.length) {
          ttsSchemaOk[m] = v;
          const mime = String(parts[0].inlineData.mimeType || 'audio/wav');
          const chunks = parts.map((p: { inlineData: { data: string } }) => b64ToU8(p.inlineData.data));
          let raw: Uint8Array;
          if (chunks.length === 1) raw = chunks[0];
          else {
            const total = chunks.reduce((a: number, b: Uint8Array) => a + b.length, 0);
            raw = new Uint8Array(total);
            let off = 0; for (const c of chunks) { raw.set(c, off); off += c.length; }
          }
          if (raw.length > 200) return { wav: ensureWav(raw, mime), model: m };
        }
        lastErr = `${m}: empty_audio`;
        if (attempt === 0) continue;
        break;
      }
      lastErr = `${m} ${res.status}: ${String(data?.error?.message || '').slice(0, 140)}`;
      if (res.status === 400 && v < payloads.length - 1) { v++; ttsSchemaOk[m] = v; continue; }
      if (res.status === 404) { ttsSkipUntil[m] = Date.now() + 3600000; break; }
      if (res.status === 429) { ttsSkipUntil[m] = Date.now() + 60000; break; }
      if (res.status >= 500 && attempt === 0) { await new Promise(r => setTimeout(r, 350)); continue; }
      break;
    }
  }
  throw new Error(lastErr);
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
  if (!owner && !lim.data?.unlimited && lim.data?.daily_limit === 0) {
    return json({ error: 'limit' }, 429);
  }

  const body = await req.json().catch(() => ({}));
  const clean = String(body.text || '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*#_`~>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1000);
  if (!clean) return json({ error: 'empty' }, 400);

  const voice = typeof body.voice === 'string' && TTS_VOICES.has(body.voice) ? body.voice : 'Charon';
  const mode: 'call' | 'chat' = body.mode === 'chat' ? 'chat' : 'call';
  const lang = detectLang(clean, body.lang);

  try {
    const { wav, model } = await synthesizeSpeech(clean, voice, mode, lang);
    return new Response(wav, {
      status: 200,
      headers: {
        ...cors,
        'Content-Type': 'audio/wav',
        'Cache-Control': 'private, max-age=3600',
        'X-TTS-Model': model,
        'X-TTS-Voice': voice,
        'X-TTS-Lang': lang,
      },
    });
  } catch (e) {
    const msg = String((e as Error).message || e);
    console.error('tts', msg);
    return json({ error: 'tts_failed', detail: msg.slice(0, 220) }, 502);
  }
});
