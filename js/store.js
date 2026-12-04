// Данные: Supabase + локальное зеркало и очередь отправки (для работы без интернета).
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { DEFAULT_SCHEDULE } from './content.js';

export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

// Первичные ключи для upsert
const PK = {
  profiles: 'id', schedule_blocks: 'id', checks: 'user_id,date,step_key', journal: 'user_id,date',
  mock_tests: 'id', pomodoros: 'id', weekly_reviews: 'user_id,week_start', universities: 'id', skills: 'id', reminders: 'id', ai_calls: 'id', day_overrides: 'user_id,date', day_tasks: 'id', change_log: 'id',
};
export const TABLES = Object.keys(PK);

const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* память переполнена или запрещена */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

export const store = {
  user: null,
  data: emptyData(),
  queue: [],
  status: 'idle', // idle | syncing | offline | error
  listeners: new Set(),
  onChange(fn) { this.listeners.add(fn); },
  emit() { this.listeners.forEach(fn => fn()); },
  statusListeners: new Set(),
  onStatus(fn) { this.statusListeners.add(fn); },
  setStatus(st) { if (this.status === st) return; this.status = st; this.statusListeners.forEach(fn => fn()); },
};

function emptyData() { return { profiles: [], schedule_blocks: [], checks: [], journal: [], mock_tests: [], pomodoros: [], weekly_reviews: [], universities: [], skills: [], reminders: [], ai_calls: [], day_overrides: [], day_tasks: [], change_log: [] }; }
const cacheKey = () => `myday:cache:${store.user.id}`;
const queueKey = () => `myday:queue:${store.user.id}`;
const keyOf = (table, row) => PK[table].split(',').map(k => row[k]).join('|');

function persist() { ls.set(cacheKey(), store.data); ls.set(queueKey(), store.queue); }

export async function initUser(user) {
  store.user = user;
  store.data = { ...emptyData(), ...ls.get(cacheKey(), {}) };
  store.queue = ls.get(queueKey(), []);
  store.emit();
  const ok = await pull();
  store.loaded = ok;
  // профиль создаём только если точно знаем, что на сервере его нет.
  // Распорядок по умолчанию (IELTS-план) получает только владелец — см. app.js.
  if (ok && !store.data.profiles.length) save('profiles', { id: user.id, name: '', theme: 'system', settings: {} });
  flush();
}

export function clearUser() { store.user = null; store.data = emptyData(); store.queue = []; store.emit(); }

export async function pull() {
  if (!navigator.onLine) { store.setStatus('offline'); return false; }
  store.setStatus('syncing');
  try {
    await flush(true);
    const res = await Promise.all(TABLES.map(t => sb.from(t).select('*').limit(10000)));
    const fresh = emptyData();
    res.forEach((r, i) => { if (r.error) throw r.error; fresh[TABLES[i]] = r.data; });
    // накладываем ещё не отправленные изменения поверх серверных данных
    for (const op of store.queue) applyLocal(fresh, op);
    const same = JSON.stringify(fresh) === JSON.stringify(store.data);
    store.data = fresh; store.pulledAt = Date.now(); persist(); store.setStatus('idle');
    if (!same) store.emit(); return true;
  } catch (e) {
    console.warn('pull failed', e); store.setStatus(navigator.onLine ? 'error' : 'offline');
  }
  return false;
}

function applyLocal(data, op) {
  const arr = data[op.table]; const k = op.key;
  const i = arr.findIndex(r => keyOf(op.table, r) === k);
  if (op.op === 'delete') { if (i >= 0) arr.splice(i, 1); }
  else if (i >= 0) arr[i] = { ...arr[i], ...op.row }; else arr.push(op.row);
}

export function save(table, row) {
  if (!store.user) return;
  if (table !== 'profiles') row.user_id = store.user.id;
  if (PK[table] === 'id' && !row.id) row.id = crypto.randomUUID();
  row.updated_at = new Date().toISOString();
  if (table === 'pomodoros' || table === 'change_log') delete row.updated_at;
  const op = { table, op: 'upsert', row, key: keyOf(table, row) };
  applyLocal(store.data, op);
  // схлопываем повторные изменения одной строки
  store.queue = store.queue.filter(q => !(q.table === table && q.key === op.key));
  store.queue.push(op); persist(); store.emit(); flush();
  return row;
}

export function remove(table, row) {
  const pkRow = Object.fromEntries(PK[table].split(',').map(k => [k, k === 'user_id' ? store.user.id : row[k]]));
  const op = { table, op: 'delete', row: pkRow, key: keyOf(table, pkRow) };
  applyLocal(store.data, op);
  store.queue = store.queue.filter(q => !(q.table === table && q.key === op.key));
  store.queue.push(op); persist(); store.emit(); flush();
}

let flushing = null;
export function flush(inner) {
  if (flushing) return flushing;
  if (!store.user || !navigator.onLine || !store.queue.length) {
    if (!navigator.onLine && !inner) store.setStatus('offline');
    return Promise.resolve();
  }
  flushing = (async () => {
    if (!inner) store.setStatus('syncing');
    while (store.queue.length && navigator.onLine) {
      const op = store.queue[0];
      const q = sb.from(op.table);
      const { error } = op.op === 'delete'
        ? await Object.entries(op.row).reduce((qq, [k, v]) => qq.eq(k, v), q.delete())
        : await q.upsert(op.row, { onConflict: PK[op.table] });
      if (error) {
        console.warn('sync error', op, error);
        // ошибка сети — попробуем позже; ошибка данных — выбрасываем операцию, чтобы не застрять
        if (!error.code || String(error.message).includes('fetch')) { store.setStatus(navigator.onLine ? 'error' : 'offline'); break; }
        store.queue.shift();
      } else store.queue.shift();
      persist();
    }
    if (!inner && store.status === 'syncing') store.setStatus(store.queue.length ? 'error' : 'idle');
    store.statusListeners.forEach(fn => fn());
  })().finally(() => { flushing = null; });
  return flushing;
}

window.addEventListener('online', () => { flush().then(() => pull()); });
window.addEventListener('offline', () => store.setStatus('offline'));
setInterval(() => { if (store.queue.length) flush(); }, 30000);

export function seedSchedule() {
  for (const [dayType, rows] of Object.entries(DEFAULT_SCHEDULE)) {
    rows.forEach(([start_time, end_time, title, kind, area]) => save('schedule_blocks', { day_type: dayType, start_time, end_time, title, kind, area, deleted: false }));
  }
}

export function resetSchedule() {
  store.data.schedule_blocks.filter(b => !b.kind?.startsWith('skill:')).forEach(b => remove('schedule_blocks', b));
  seedSchedule();
}

// ---------- Экспорт / импорт ----------
export function exportJSON() {
  const payload = { app: 'my-day', version: 1, exported_at: new Date().toISOString(), data: store.data };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `moy-den-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export async function importJSON(file) {
  const json = JSON.parse(await file.text());
  const data = json.data || json;
  let n = 0;
  for (const t of TABLES) {
    if (!Array.isArray(data[t])) continue;
    for (const row of data[t]) {
      const r = { ...row };
      if (t === 'profiles') r.id = store.user.id; else r.user_id = store.user.id;
      save(t, r); n++;
    }
  }
  return n;
}
