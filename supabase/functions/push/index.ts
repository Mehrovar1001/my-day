// Edge Function «push»: серверные Web Push уведомления и звонки ИИ (работают даже при закрытом приложении).
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { sendPush, vapidPublicKey, type VapidJwk } from './webpush.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const TZ = 'Asia/Dushanbe';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function nowTZ() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
    }).formatToParts(new Date()).map(x => [x.type, x.value]),
  );
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const h = Number(parts.hour), m = Number(parts.minute);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, dow: wdMap[parts.weekday] ?? 0, mins: h * 60 + m };
}
const toM = (t: string) => { const [h, m] = String(t || '').split(':').map(Number); return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : -999; };

function timingSafeEq(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// deno-lint-ignore no-explicit-any
async function getVapid(admin: any): Promise<VapidJwk> {
  const r = await admin.rpc('get_app_config', { p_key: 'vapid_jwk' });
  if (r.data && r.data.d && r.data.x && r.data.y) return r.data as VapidJwk;
  // Если ключ ещё не создан (новая установка с нуля) — генерируем автоматически и сохраняем.
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const raw = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const jwk: VapidJwk = { kty: 'EC', crv: 'P-256', x: raw.x!, y: raw.y!, d: raw.d! };
  await admin.rpc('set_app_config', { p_key: 'vapid_jwk', p_value: jwk });
  return jwk;
}

type SubRow = { id: string; user_id: string; endpoint: string; p256dh: string; auth: string };

// deno-lint-ignore no-explicit-any
async function deliver(admin: any, subs: SubRow[], payload: Record<string, unknown>, jwk: VapidJwk, topic?: string) {
  let sent = 0, failed = 0, removed = 0;
  const statuses: number[] = [];
  await Promise.all(subs.map(async s => {
    const r = await sendPush({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth }, payload, jwk, { urgency: 'high', ttl: 900, topic });
    statuses.push(r.status);
    if (r.status >= 200 && r.status < 300) sent++;
    else {
      failed++;
      if (r.status === 404 || r.status === 410) {
        await admin.from('push_subscriptions').delete().eq('id', s.id);
        removed++;
      } else {
        console.warn('push failed', r.status, r.text, s.endpoint.slice(0, 60));
      }
    }
  }));
  return { sent, failed, removed, statuses };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);

  const body = await req.json().catch(() => ({}));
  const admin = createClient(SUPABASE_URL, SERVICE, { auth: { persistSession: false } });

  // ---- Минутная рассылка (вызывается pg_cron по секретному заголовку) ----
  if (body.action === 'dispatch') {
    const got = req.headers.get('x-cron-secret') || '';
    const sec = await admin.rpc('get_app_config', { p_key: 'cron_secret' });
    const expected = typeof sec.data === 'string' ? sec.data : '';
    if (!expected || !timingSafeEq(got, expected)) return json({ error: 'forbidden' }, 403);

    const now = nowTZ();
    const [callsRes, remsRes] = await Promise.all([
      admin.from('ai_calls').select('id,user_id,kind,title,message,time,date,days,last_sent_date')
        .eq('active', true).or(`last_sent_date.is.null,last_sent_date.neq.${now.date}`),
      admin.from('reminders').select('id,user_id,title,time,date,days,last_sent_date')
        .eq('active', true).or(`last_sent_date.is.null,last_sent_date.neq.${now.date}`),
    ]);

    const isDue = (row: { date?: string | null; days?: number[] | null; time: string }) => {
      const dayMatch = row.date ? row.date === now.date : Array.isArray(row.days) && row.days.includes(now.dow);
      if (!dayMatch) return false;
      const m = toM(row.time);
      return m >= 0 && now.mins >= m && now.mins - m <= 10;
    };

    const dueCalls = (callsRes.data || []).filter(isDue);
    const dueRems = (remsRes.data || []).filter(isDue);
    if (!dueCalls.length && !dueRems.length) {
      return json({ ok: true, now: now.time, calls: 0, reminders: 0, sent: 0 });
    }

    const userIds = [...new Set([...dueCalls.map(c => c.user_id), ...dueRems.map(r => r.user_id)])];
    const subsRes = await admin.from('push_subscriptions').select('id,user_id,endpoint,p256dh,auth').in('user_id', userIds);
    const subsByUser = new Map<string, SubRow[]>();
    for (const s of (subsRes.data || []) as SubRow[]) {
      const arr = subsByUser.get(s.user_id) || []; arr.push(s); subsByUser.set(s.user_id, arr);
    }

    const jwk = await getVapid(admin);
    let sent = 0, failed = 0, removed = 0, callsProcessed = 0, remsProcessed = 0;

    for (const c of dueCalls) {
      const subs = subsByUser.get(c.user_id);
      if (!subs?.length) continue;
      // Атомарная отметка: не шлём дважды при параллельном запуске
      const claim = await admin.from('ai_calls').update({ last_sent_date: now.date })
        .eq('id', c.id).or(`last_sent_date.is.null,last_sent_date.neq.${now.date}`).select('id');
      if (!claim.data?.length) continue;
      callsProcessed++;
      const isCall = c.kind !== 'notify';
      const payload = isCall
        ? {
            type: 'ai_call',
            call_id: c.id,
            title: '📞 Звонит ИИ-помощник',
            body: `${c.title} · Нажми, чтобы ответить`,
            call_title: c.title,
            speech: String(c.message || c.title).slice(0, 700),
            time: c.time,
            url: `./?call=${c.id}`,
          }
        : {
            type: 'ai_notify',
            call_id: c.id,
            title: `✨ ${c.title}`,
            body: String(c.message || c.title).slice(0, 350),
            call_title: c.title,
            speech: String(c.message || c.title).slice(0, 700),
            time: c.time,
            url: `./?call=${c.id}`,
          };
      const r = await deliver(admin, subs, payload, jwk, `call-${c.id.slice(0, 12)}`);
      sent += r.sent; failed += r.failed; removed += r.removed;
    }

    for (const rem of dueRems) {
      const subs = subsByUser.get(rem.user_id);
      if (!subs?.length) continue;
      const claim = await admin.from('reminders').update({ last_sent_date: now.date })
        .eq('id', rem.id).or(`last_sent_date.is.null,last_sent_date.neq.${now.date}`).select('id');
      if (!claim.data?.length) continue;
      remsProcessed++;
      const payload = {
        type: 'reminder',
        reminder_id: rem.id,
        title: `⏰ ${rem.title}`,
        body: `Напоминание · ${rem.time}`,
        time: rem.time,
        url: './',
      };
      const r = await deliver(admin, subs, payload, jwk, `rem-${rem.id.slice(0, 12)}`);
      sent += r.sent; failed += r.failed; removed += r.removed;
    }

    return json({ ok: true, now: now.time, calls: callsProcessed, reminders: remsProcessed, sent, failed, removed });
  }

  // ---- Пользовательские действия (требуют валидный JWT) ----
  const auth = req.headers.get('Authorization');
  if (!auth) return json({ error: 'auth' }, 401);
  const db = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: { user } } = await db.auth.getUser();
  if (!user) return json({ error: 'auth' }, 401);

  const jwk = await getVapid(admin);
  if (body.action === 'vapid') {
    return json({ ok: true, publicKey: vapidPublicKey(jwk) });
  }

  if (body.action === 'test') {
    const subsRes = await db.from('push_subscriptions').select('id,user_id,endpoint,p256dh,auth');
    const subs = (subsRes.data || []) as SubRow[];
    if (!subs.length) return json({ ok: false, error: 'no_sub', sent: 0 }, 400);
    const isCall = body.kind !== 'notify';
    const now = nowTZ();
    const payload = isCall
      ? {
          type: 'ai_call',
          call_id: 'test',
          title: '📞 Звонит ИИ-помощник',
          body: 'Проверка связи · Нажми, чтобы ответить',
          call_title: 'Проверка связи',
          speech: 'Привет! Это твой ИИ-помощник из приложения Мой день. Звонки и уведомления настроены и работают отлично! Когда ты попросишь меня позвонить, я предупрежу тебя о делах точно вовремя.',
          time: now.time,
          url: './?call=test',
        }
      : {
          type: 'ai_notify',
          call_id: 'test',
          title: '✨ Проверка уведомлений',
          body: 'Уведомления от ИИ-помощника работают! Они придут даже при закрытом приложении.',
          time: now.time,
          url: './',
        };
    const r = await deliver(admin, subs, payload, jwk, 'test-push');
    return json({ ok: r.sent > 0, total: subs.length, ...r });
  }

  return json({ error: 'unknown_action' }, 400);
});
