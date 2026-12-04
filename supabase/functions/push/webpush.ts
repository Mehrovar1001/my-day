// Web Push без внешних библиотек: шифрование aes128gcm (RFC 8291) + подпись VAPID (RFC 8292).
// Работает и в Deno (Supabase Edge Functions), и в Node 22 (для проверки) — только Web Crypto.

const enc = new TextEncoder();

export const b64u = {
  encode(u8: Uint8Array): string {
    let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(str: string): Uint8Array {
    const s = str.replace(/-/g, '+').replace(/_/g, '/'); const pad = s + '==='.slice((s.length + 3) % 4);
    const bin = atob(pad); const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  },
};

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

export type VapidJwk = { kty: 'EC'; crv: 'P-256'; x: string; y: string; d: string };
export type Subscription = { endpoint: string; p256dh: string; auth: string };

/** Публичный ключ VAPID (65 байт, несжатая точка) в base64url — его отдаём браузеру как applicationServerKey. */
export function vapidPublicKey(jwk: VapidJwk): string {
  return b64u.encode(concat(new Uint8Array([4]), b64u.decode(jwk.x), b64u.decode(jwk.y)));
}

/** Заголовок Authorization: vapid t=<JWT>, k=<public key> */
export async function vapidHeader(endpoint: string, jwk: VapidJwk, subject: string, ttlSec = 12 * 3600): Promise<string> {
  const aud = new URL(endpoint).origin;
  const header = b64u.encode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u.encode(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + ttlSec, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${claims}`)));
  return `vapid t=${header}.${claims}.${b64u.encode(sig)}, k=${vapidPublicKey(jwk)}`;
}

/** Шифрует payload для подписки браузера (Content-Encoding: aes128gcm). */
export async function encryptPayload(sub: Subscription, payload: Uint8Array): Promise<Uint8Array> {
  const uaPublic = b64u.decode(sub.p256dh); const authSecret = b64u.decode(sub.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('bad subscription keys');
  // одноразовая пара ключей сервера
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  // RFC 8291 §3.4: IKM из общего секрета и auth
  const prkKey = await hmac(authSecret, ecdh);
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  // RFC 8188: ключ контента и nonce
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const aes = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const plain = concat(payload, new Uint8Array([2])); // одна (последняя) запись: разделитель 0x02
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, plain));
  const rs = new Uint8Array(4); new DataView(rs.buffer).setUint32(0, 4096);
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/** Отправляет push. Возвращает HTTP-статус службы push (201 — доставлено; 404/410 — подписка больше не действует). */
export async function sendPush(sub: Subscription, data: unknown, jwk: VapidJwk, opt: { subject?: string; ttl?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high'; topic?: string } = {}): Promise<{ status: number; text: string }> {
  const body = await encryptPayload(sub, enc.encode(typeof data === 'string' ? data : JSON.stringify(data)));
  const headers: Record<string, string> = {
    Authorization: await vapidHeader(sub.endpoint, jwk, opt.subject || 'mailto:mehrovar.1001@gmail.com'),
    'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
    TTL: String(opt.ttl ?? 900), Urgency: opt.urgency || 'high',
  };
  if (opt.topic) headers.Topic = opt.topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(sub.endpoint, { method: 'POST', headers, body, signal: ctrl.signal });
    return { status: r.status, text: (await r.text().catch(() => '')).slice(0, 200) };
  } catch (e) { return { status: 0, text: String((e as Error).message || e).slice(0, 200) }; }
  finally { clearTimeout(t); }
}
