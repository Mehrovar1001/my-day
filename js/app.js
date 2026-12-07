import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { icon } from './icons.js';
import { sb, store, initUser, clearUser, save, remove, pull, flush, exportJSON, importJSON, resetSchedule, seedSchedule } from './store.js';
import {
  PLAN_START, EXAM_DAY, DEFAULT_SCHEDULE, KINDS, AREAS, MANDALA, MANDALA_GOAL, mandalaLabel, WEEKS, SIX_MONTHS,
  LEARN_METHOD, COMFORT_INTRO, COMFORT_MECHANISMS, COMFORT_RULES, DEFAULT_ENV_CHECKS, DEFAULT_IF_THEN,
  AI_TEACHERS, DEFAULT_AI_PREFS,
  blockContent, buildSkillPlan, nowInTZ, humanDate, addDays, diffDays, dayType, mondayOf, weekIdx,
  toMin, PHASE_LABEL, parseD,
} from './content.js';

// ---------- Утилиты ----------
try { history.scrollRestoration = 'manual'; } catch { /* */ }
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = x => `${Math.round(x * 100)}%`;
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

const ui = {
  tab: 'today', // при каждом входе — главный экран
  date: null,
  open: new Set(),
  dayTypeEdit: 'weekday',
  uniFilter: 'all',
  authMode: 'login',
  journalOpen: false,
  settingsSub: null, // null | 'users'
};
let ownerRole = null;
const isOwner = () => ownerRole === 'owner' || !!ai.status?.owner;
const fmtNum = n => new Intl.NumberFormat('ru-RU').format(Number(n) || 0);
const adminUsers = { loaded: false, loading: false, error: '', list: [], defaultLimit: 10, filter: 'all', q: '' };
const pushState = {
  supported: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
  subscribed: false, busy: false, endpoint: null,
};

// ---------- Тема ----------
function applyTheme(theme) {
  let t = theme || lsGet('myday:theme', 'system');
  if (t === 'white') t = 'light'; // белая тема убрана — светлой стала голубая
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
  lsSet('myday:theme', t);
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#091326' : '#e3edf9');
}
applyTheme();

// ---------- Журнал изменений ----------
function logUser(action, summary, forDate = null) {
  if (!store.user) return;
  save('change_log', { source: 'user', action, summary: String(summary).slice(0, 300), for_date: forDate, created_at: new Date().toISOString() });
}

// ---------- Модель дня ----------
function today() { return nowInTZ().date; }
function profile() { return store.data.profiles[0] || {}; }
// IELTS-план видит только владелец (profiles.settings.plan = 'ielts'); остальные строят свой день сами
function isIelts() { return profile().settings?.plan === 'ielts'; }

const overrideFor = date => store.data.day_overrides.find(o => o.date === date);
function tasksFor(date) {
  return store.data.day_tasks.filter(t => t.date === date).map(t => ({ id: `task-${t.id}`, day_type: dayType(date), start_time: t.start_time, end_time: t.end_time, title: t.title, kind: 'custom', area: t.area || 'other', steps_text: t.title, task: t }));
}
function blocksFor(date) { return [...blocksBase(date), ...tasksFor(date)].sort((a, b) => a.start_time.localeCompare(b.start_time)); }
function blocksBase(date) {
  const ov = overrideFor(date);
  if (ov?.mode === 'off') return [];
  if (ov?.mode === 'custom') return (ov.blocks || []).map((b, i) => ({ id: `ov-${date}-${i}`, day_type: dayType(date), kind: 'custom', area: b.area || 'other', ...b }))
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
  const dt = dayType(date);
  let blocks = store.data.schedule_blocks.filter(b => b.day_type === dt && !b.deleted);
  if (isIelts() && !blocks.length && !store.data.schedule_blocks.length) {
    blocks = DEFAULT_SCHEDULE[dt].map(([start_time, end_time, title, kind, area], i) => ({ id: `def-${dt}-${i}`, day_type: dt, start_time, end_time, title, kind, area }));
  }
  return blocks.slice().sort((a, b) => a.start_time.localeCompare(b.start_time));
}

const DOW_SHORT = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
function remindersFor(date) {
  const wd = parseD(date).getUTCDay();
  return store.data.reminders.filter(r => r.active !== false && (r.date ? r.date === date : (r.days || []).includes(wd)))
    .sort((a, b) => a.time.localeCompare(b.time));
}
function callsFor(date) {
  const wd = parseD(date).getUTCDay();
  return (store.data.ai_calls || []).filter(c => c.active !== false && (c.date ? c.date === date : (c.days || []).includes(wd)))
    .sort((a, b) => a.time.localeCompare(b.time));
}
function repeatLabel(r) {
  if (r.date) return `один раз, ${humanDate(r.date).split(',')[0]}`;
  const d = (r.days || []).slice().sort();
  if (d.length === 7) return 'каждый день';
  if (d.join() === '1,2,3,4,5') return 'по будням';
  if (d.join() === '0,6') return 'по выходным';
  return [1, 2, 3, 4, 5, 6, 0].filter(x => d.includes(x)).map(x => DOW_SHORT[x]).join(', ');
}

let checkIdx = null;
function checks() {
  if (!checkIdx) { checkIdx = new Map(); store.data.checks.forEach(c => checkIdx.set(`${c.date}|${c.step_key}`, c)); }
  return checkIdx;
}
const isDone = (date, key) => !!checks().get(`${date}|${key}`)?.done;

const planCache = new Map();
// Свободное время для нового дела: сначала «Свободное время», потом окно между блоками (07:00–22:30)
function freeSlot(date, minutes, strict = false) {
  const now = nowInTZ(); const earliest = date === now.date ? Math.ceil((now.minutes + 10) / 5) * 5 : 7 * 60;
  const blocks = blocksBase(date); const tasks = tasksFor(date).map(t => [toMin(t.start_time), toMin(t.end_time)]);
  const isFree = b => b.kind === 'free' || /свобод/i.test(b.title);
  const busy = [...blocks.filter(b => !isFree(b)).map(b => [toMin(b.start_time), toMin(b.end_time)]), ...tasks]; // еда и отдых тоже заняты
  const fits = (s, e, list) => list.every(([a, b]) => e <= a || s >= b);
  const win = (ws, we, list) => { for (let s = Math.max(ws, earliest); s + minutes <= we; s += 5) if (fits(s, s + minutes, list)) return s; return -1; };
  for (const b of blocks.filter(isFree)) { const s = win(toMin(b.start_time), toMin(b.end_time), tasks); if (s >= 0) return s; }
  const s = win(7 * 60, 22 * 60 + 30, busy); return s >= 0 ? s : strict ? -1 : Math.max(earliest, 20 * 60);
}
const hm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// Что переносится на следующий день, если не сделано: задания, привязанные к дате
const CARRY_KINDS = new Set(['ielts1', 'ielts2', 'mock', 'mistakes', 'uni']);
const CARRY_DAYS = 7;
const shortDay = d => { const x = parseD(d); return `${x.getUTCDate()} ${['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'][x.getUTCMonth()]}`; };
// «Свободное время» уступает место делам, «Догоняем» и вставкам: делится на оставшиеся куски (короче 10 минут — не показываем)
function trimFree(items) {
  const isFree = it => !it.block.task && (it.block.kind === 'free' || /свобод/i.test(it.block.title || ''));
  const others = items.filter(it => !isFree(it)).map(it => [toMin(it.block.start_time), toMin(it.block.end_time)]);
  const out = [];
  for (const it of items) {
    if (!isFree(it)) { out.push(it); continue; }
    let segs = [[toMin(it.block.start_time), toMin(it.block.end_time)]];
    for (const [a, b] of others) segs = segs.flatMap(([s, e]) => (b <= s || a >= e) ? [[s, e]] : [[s, Math.min(a, e)], [Math.max(b, s), e]]).filter(([s, e]) => e - s >= 10);
    if (segs.length === 1 && segs[0][0] === toMin(it.block.start_time) && segs[0][1] === toMin(it.block.end_time)) { out.push(it); continue; }
    const big = segs.reduce((m, sg, k) => (sg[1] - sg[0] > segs[m][1] - segs[m][0] ? k : m), 0);
    segs.forEach(([a, b], k) => out.push({ ...it, block: { ...it.block, id: k === big ? it.block.id : `${it.block.id}~${k}`, start_time: hm(a), end_time: hm(b) }, steps: k === big ? it.steps : [] }));
  }
  return out.sort((a, b) => a.block.start_time.localeCompare(b.block.start_time));
}
function dayPlan(date) {
  if (planCache.has(date)) return planCache.get(date);
  const ctx = { skills: store.data.skills.filter(s => s.active), firstDay: date === PLAN_START, own: !isIelts() };
  const off = overrideFor(date)?.mode === 'off';
  const light = !!profile().settings?.light?.[date];
  let items = blocksFor(date).map(b => {
    const c = { block: b, ...blockContent(b, date, ctx) };
    if (b.task) { const min = Math.max(5, toMin(b.end_time) - toMin(b.start_time)); Object.assign(c, { title: b.title, note: b.task.note || null, url: b.task.url || null, area: b.area, steps: [{ t: b.title, min, m: null, area: b.area, key: `${b.id}:0` }] }); }
    return c;
  });
  if (light) { // минимум: только самое важное и по 2 первых шага
    if (!ctx.own) items = items.filter(i => ['ielts', 'sport'].includes(i.area) || i.block.task);
    items = items.map(i => ({ ...i, steps: i.steps.filter(st => st.min > 0 || !i.steps.some(x => x.min > 0)).slice(0, 2) }));
  }
  const prev = store.data.journal.find(j => j.date === addDays(date, -1));
  const top = (prev?.tomorrow || []).filter(Boolean).map((t, i) => ({ t, min: 0, m: null, area: 'mind', key: `top:${i}` }));
  const rems = remindersFor(date).map(r => ({ t: `${r.time} · ${r.title}`, min: 0, m: null, area: 'mind', key: `rem:${r.id}`, rem: r }));
  // перенесённое со вчерашнего дня (цепочкой, но не старше CARRY_DAYS)
  let carried = [];
  if (date > firstDay() && date <= addDays(today(), 1)) {
    const seen = new Set();
    carried = dayPlan(addDays(date, -1)).carryOut.filter(c => c.origDate >= addDays(date, -CARRY_DAYS) && !seen.has(c.key) && seen.add(c.key));
  }
  // что уйдёт на завтра, если не сделать сегодня
  const own = [
    ...top.map(s => ({ s, from: '3 задачи' })),
    ...items.filter(i => CARRY_KINDS.has(i.block.kind) && !ctx.own || String(i.block.id).startsWith('ov-') || i.block.task)
      .flatMap(i => i.steps.filter(st => st.min > 0).map(st => ({ s: st, from: i.title }))),
  ];
  const carryOut = [
    ...carried.filter(c => !isDone(date, c.key)),
    ...own.filter(o => !isDone(date, o.s.key)).map(o => ({ t: o.s.t, min: o.s.min, m: o.s.m, area: o.s.area, key: `carry:${date}:${o.s.key}`, origDate: date, from: `${o.from} · ${shortDay(date)}` })),
  ];
  let shownCarried = off ? [] : carried;
  let catchup = null;
  if (!off && date >= today() && carried.length) {
    const quota = light ? 1 : 2;
    const prio = c => (c.area === 'ielts' ? 0 : c.area === 'mind' ? 2 : 1);
    const doneHere = carried.filter(c => isDone(date, c.key));
    const undone = carried.filter(c => !isDone(date, c.key)).sort((a, b) => prio(a) - prio(b) || b.origDate.localeCompare(a.origDate) || b.min - a.min);
    const pick = [...doneHere, ...undone].slice(0, quota);
    if (pick.length) {
      let mins = Math.min(60, Math.max(15, pick.reduce((t, c) => t + (c.min || 15), 0)));
      // ищем окно без наложений; если целиком не влезает — укорачиваем до 30/20/15 минут
      let st = -1;
      for (const m of [mins, 30, 20, 15].filter(m => m <= mins)) { st = freeSlot(date, m, true); if (st >= 0) { mins = m; break; } }
      if (st < 0) st = freeSlot(date, mins);
      catchup = { block: { id: 'catchup', start_time: hm(st), end_time: hm(Math.min(st + mins, 23 * 60 + 55)), title: 'Догоняем', kind: 'catchup', area: 'ielts' },
        title: 'Догоняем пропущенное', area: pick[0].area || 'ielts', note: `${quota === 1 ? 'Одно самое важное дело' : 'Два самых важных дела'} из прошлых дней. Сделаешь — пропущенный день будет отработан, серия сохранится.`, steps: pick };
      items = [...items, catchup].sort((a, b) => a.block.start_time.localeCompare(b.block.start_time));
      const picked = new Set(pick.map(c => c.key));
      shownCarried = shownCarried.filter(c => !picked.has(c.key));
    }
  }
  items = trimFree(items);

  const all = [...top, ...rems, ...items.flatMap(i => i.steps)];
  const done = all.filter(s => isDone(date, s.key)).length;
  const res = { items, top, rems, carried: shownCarried, catchup, carryOut, off, light, all, total: all.length, done, ratio: all.length ? done / all.length : 0 };
  planCache.set(date, res);
  return res;
}
store.onChange(() => { checkIdx = null; planCache.clear(); });

// День засчитан: ≥50% шагов ИЛИ в режиме «Минимум» закрыт хотя бы 1 шаг (Джеймс Клир: «никогда не пропускай дважды» — 1% сохраняет цепочку)
function dayCounts(date) { const p = dayPlan(date); return !p.off && p.total > 0 && (p.ratio >= 0.5 || (p.light && p.done >= 1)); }
// Пропущенный день считается ОТРАБОТАННЫМ, если потом сделаны 2 дела из него (или все, если их меньше),
// либо следующий день закрыт на 80%+. Отработанный день не рвёт серию.
function repairInfo(date) {
  const from = dayPlan(date).carryOut.filter(c => c.origDate === date).length;
  const need = Math.min(2, from);
  const done = store.data.checks.filter(c => c.done && c.date > date && c.step_key.startsWith(`carry:${date}:`)).length;
  const next = addDays(date, 1);
  const strongNext = next <= today() && dayCounts(next) && dayPlan(next).ratio >= 0.8;
  return { need, done: Math.min(done, need), repaired: (need > 0 && done >= need) || strongNext };
}
function dayOk(date) { return dayCounts(date) || (date < today() && repairInfo(date).repaired); }
function firstDay() {
  const dates = store.data.checks.filter(c => c.done).map(c => c.date).sort();
  const f = dates[0] && dates[0] < PLAN_START ? dates[0] : PLAN_START;
  return f;
}
function streakInfo() {
  const t = today(); const start = firstDay();
  if (t < start) return { streak: 0, missedYesterday: false, broken: false };
  let streak = 0, misses = 0, d = t;
  const todayDone = dayCounts(t);
  if (todayDone) streak++;
  d = addDays(t, -1);
  let missedYesterday = false, broken = false;
  while (d >= start) {
    if (dayOk(d)) { streak++; misses = 0; }
    else { misses++; if (d === addDays(t, -1)) missedYesterday = true; if (misses >= 2) { broken = streak === 0 || misses >= 2; break; } }
    d = addDays(d, -1);
  }
  const brokenNow = !dayOk(addDays(t, -1)) && !dayOk(addDays(t, -2)) && addDays(t, -2) >= start;
  return { streak, missedYesterday: missedYesterday && !todayDone, broken: brokenNow && !todayDone };
}
function rangeRatio(from, to) {
  const t = today(); const end = to < t ? to : t;
  let sum = 0, n = 0;
  for (let d = from; d <= end; d = addDays(d, 1)) { if (d < firstDay()) continue; const p = dayPlan(d); if (p.total) { sum += p.ratio; n++; } }
  return n ? sum / n : 0;
}

// ---------- Психологическая стратегия: среда (+20 сек трения), «Если — То», правило 3:1 ----------
function saveSettingsPatch(patch) {
  if (!store.user) return;
  const st = { ...(profile().settings || {}), ...patch };
  save('profiles', { ...profile(), id: store.user.id, settings: st });
}
function envItems() {
  const saved = profile().settings?.env_items;
  return Array.isArray(saved) && saved.length ? saved : DEFAULT_ENV_CHECKS;
}
function envDoneMap(date = today()) {
  return profile().settings?.env_done?.[date] || {};
}
function toggleEnvCheck(id, date = today(), forceVal = null) {
  const all = { ...(profile().settings?.env_done || {}) };
  const day = { ...(all[date] || {}) };
  const next = forceVal === null ? !day[id] : !!forceVal;
  if (next) day[id] = true; else delete day[id];
  all[date] = day;
  for (const k of Object.keys(all)) if (k < addDays(today(), -30)) delete all[k];
  saveSettingsPatch({ env_done: all });
  return next;
}
function ifThenList() {
  const saved = profile().settings?.if_then;
  return Array.isArray(saved) ? saved : DEFAULT_IF_THEN;
}
function saveIfThenList(list) { saveSettingsPatch({ if_then: list }); }
function ifThenLog(date = today()) { return profile().settings?.if_then_done?.[date] || {}; }
function toggleIfThenDone(id, date = today()) {
  const all = { ...(profile().settings?.if_then_done || {}) };
  const day = { ...(all[date] || {}) };
  const next = !day[id];
  if (next) day[id] = true; else delete day[id];
  all[date] = day;
  for (const k of Object.keys(all)) if (k < addDays(today(), -30)) delete all[k];
  saveSettingsPatch({ if_then_done: all });
  return next;
}
function aiTalkKey(d = today()) { return `myday:ai-talks:${store.user?.id || 'anon'}:${d}`; }
function aiTalksToday(d = today()) {
  const local = Number(lsGet(aiTalkKey(d), 0)) || 0;
  const fromChat = (ai.msgs || []).filter(m => m.role === 'user' && m.created_at && tzDate(m.created_at) === d).length;
  return Math.max(local, fromChat);
}
function bumpAiTalks(d = today()) { lsSet(aiTalkKey(d), aiTalksToday(d) + 1); }
function microActionsToday(d = today()) {
  const checksN = store.data.checks.filter(c => c.done && c.date === d).length;
  const pomosN = store.data.pomodoros.filter(p => p.date === d).length;
  const envN = Object.keys(envDoneMap(d)).length;
  const itN = Object.keys(ifThenLog(d)).length;
  return checksN + pomosN + envN + itN;
}
function rule31Info(d = today()) {
  const actions = microActionsToday(d);
  const talks = aiTalksToday(d);
  const needFirst = actions === 0;
  const balanced = actions >= Math.max(1, talks * 3);
  const ratio = talks > 0 ? `${actions}:${talks}` : `${actions}:0`;
  const pctFill = Math.min(100, Math.round((actions / Math.max(3, talks * 3)) * 100));
  return { actions, talks, needFirst, balanced, ratio, pctFill };
}
function currentActionTarget(d = today()) {
  const now = nowInTZ();
  const plan = dayPlan(d);
  if (d === now.date) {
    const cur = plan.items.find(i => toMin(i.block.start_time) <= now.minutes && now.minutes < toMin(i.block.end_time) && i.steps.length);
    if (cur) return { area: cur.area || 'other', label: cur.title };
    const next = plan.items.find(i => toMin(i.block.start_time) > now.minutes && i.steps.length);
    if (next) return { area: next.area || 'other', label: next.title };
  }
  const first = plan.items.find(i => i.steps.length && i.steps.some(s => !isDone(d, s.key))) || plan.items[0];
  return first ? { area: first.area || 'other', label: first.title } : { area: isIelts() ? 'ielts' : 'other', label: 'Первый шаг на 2 мин' };
}

// ---------- Таймер помидорки ----------
let timerMem = lsGet('myday:timer', null);
let timerLastSaved = 0;
const timer = {
  get s() { return timerMem ?? lsGet('myday:timer', null); },
  set s(v) { timerMem = v; lsSet('myday:timer', v); },
  start(area, label, mins = 25) { this.s = { mode: 'work', mins, endsAt: Date.now() + mins * 60000, area: area || 'ielts', label: label || '', count: (this.s?.count || 0), paused: null }; tick(); },
  stop() { this.s = null; tick(); },
  pause() { const s = this.s; if (!s) return; if (s.paused) { s.endsAt = Date.now() + s.paused; s.paused = null; } else s.paused = s.endsAt - Date.now(); this.s = { ...s }; tick(); },
};
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.35, 0.7].forEach(t => { const o = ctx.createOscillator(); const g = ctx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(ctx.destination); g.gain.setValueAtTime(0.2, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.3); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.3); });
  } catch { /* звук недоступен */ }
  navigator.vibrate?.([300, 150, 300]);
}
function tick() {
  const bar = $('#timerbar'); const s = timer.s;
  if (!bar) return;
  if (!s) { bar.hidden = true; return; }
  const nowMs = Date.now();
  const left = s.paused ?? (s.endsAt - nowMs);
  if (left <= 0 && !s.paused) {
    const endedAt = s.endsAt;
    const stale = nowMs - endedAt > 120000; // истёк давно, пока вкладка была закрыта — не зацикливаем
    const canSave = store.user && s.mode === 'work' && timerLastSaved !== endedAt && (nowMs - endedAt) < 3600000;
    if (canSave) timerLastSaved = endedAt;
    // ВАЖНО: сначала обновляем timer.s, и только ПОТОМ save('pomodoros'), чтобы store.emit()->render()->tick() не вызвал повторное сохранение!
    if (stale) {
      timer.s = null;
      if (canSave) save('pomodoros', { date: today(), area: s.area, minutes: s.mins || 25 });
      toast('Таймер завершился ⏱');
      return tick();
    }
    beep();
    if (s.mode === 'work') {
      const n = s.count + 1;
      const minsDone = s.mins || 25;
      if (minsDone < 25) {
        timer.s = { ...s, mode: 'work', mins: 20, count: n, endsAt: nowMs + 20 * 60000 };
        if (canSave) save('pomodoros', { date: today(), area: s.area, minutes: minsDone });
        toast(minsDone <= 2
          ? '⚡ 2 минуты позади — сработал эффект Зейгарник! Можешь закрыть, или продолжаем ещё 20 мин 🔥'
          : `${minsDone} мин позади — ты уже в процессе! Продолжаем ещё 20 минут 💪`);
        return tick();
      }
      const long = n % 4 === 0;
      timer.s = { ...s, mode: 'break', count: n, endsAt: nowMs + (long ? 20 : 5) * 60000 };
      if (canSave) save('pomodoros', { date: today(), area: s.area, minutes: minsDone });
      toast(long ? '4 помидорки! Длинный перерыв 20 минут 🎉' : 'Помидорка готова. Перерыв 5 минут');
    } else {
      timer.s = { ...s, mode: 'work', mins: 25, endsAt: nowMs + 25 * 60000 };
      toast('Перерыв окончен. Следующая помидорка');
    }
    return tick();
  }
  const mm = String(Math.floor(left / 60000)).padStart(2, '0'), ss = String(Math.floor((left % 60000) / 1000)).padStart(2, '0');
  bar.hidden = false;
  bar.className = `timerbar ${s.mode}`;
  bar.innerHTML = `<div class="tb-info"><span class="tb-mode">${s.mode === 'work' ? icon('timer', 'sm') + ' Работа' : icon('coffee', 'sm') + ' Перерыв'}${s.label ? ' · ' + esc(s.label) : ''}</span><span class="tb-count">помидорок сегодня: ${s.count}</span></div>
    <div class="tb-time">${mm}:${ss}</div>
    <button class="icon-btn" data-act="timer-pause" aria-label="Пауза">${icon(s.paused ? 'play' : 'pause')}</button>
    <button class="icon-btn" data-act="timer-stop" aria-label="Стоп">${icon('stop')}</button>`;
}
setInterval(tick, 1000);

// ---------- Тосты и модалки ----------
function toast(msg) {
  const el = document.createElement('div'); el.className = 'toast'; el.textContent = msg;
  document.body.appendChild(el); setTimeout(() => el.classList.add('show'), 10);
  setTimeout(() => { el.classList.add('hide'); setTimeout(() => el.remove(), 260); }, 2800);
}
let modalSubmit = null;
function modal(title, body, onSubmit, submitText = 'Сохранить', extra = '') {
  modalSubmit = onSubmit;
  const m = $('#modal');
  m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="sheet-head"><h2>${esc(title)}</h2><button class="icon-btn" data-act="modal-close" aria-label="Закрыть">${icon('x')}</button></div>
    <form id="modal-form" class="form">${body}
      <div class="row gap wrap">${extra}<span class="grow"></span>${onSubmit ? `<button class="btn primary" type="submit">${esc(submitText)}</button>` : ''}</div>
    </form></div>`;
  m.hidden = false;
  m.querySelector('input,textarea,select')?.focus({ preventScroll: true });
}
function closeModal() {
  const m = $('#modal'); modalSubmit = null;
  if (m.hidden) return;
  m.classList.add('closing');
  setTimeout(() => { m.classList.remove('closing', 'center-sheet'); m.hidden = true; m.innerHTML = ''; }, 190);
}

// ---------- Рендер ----------
let seeded = false, lastView = null, enterT = null, pendingEnter = false;
function playEnter() {
  const app = $('#app'); pendingEnter = false;
  app.classList.remove('enter'); void app.offsetWidth; app.classList.add('enter');
  clearTimeout(enterT); enterT = setTimeout(() => app.classList.remove('enter'), 1200);
}
window.addEventListener('splashdone', () => { if (pendingEnter) playEnter(); });

// ---------- Установка приложения (PWA) ----------
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let installShown = false;
function maybeInstall() {
  if (installShown || isStandalone() || !$('#modal').hidden) return;
  const last = lsGet('myday:install-later', 0);
  if (Date.now() - last < 3 * 86400000) return;
  installShown = true; showInstall();
}
function showInstall() {
  const ios = isIOS(); const can = !!window.__installPrompt;
  modal('', `<div class="install">
      <img class="install-ico" src="icons/logo-256.png" alt="" width="96" height="96">
      <h2>Установи «Мой день»</h2>
      <p class="muted">Приложение откроется с главного экрана как обычное — быстро, на весь экран и даже без интернета.</p>
      ${ios ? `<ol class="install-steps"><li>Нажми <b>«Поделиться»</b> <span class="ios-share" aria-hidden="true">${icon('upload')}</span> внизу Safari</li><li>Выбери <b>«На экран Домой»</b></li><li>Нажми <b>«Добавить»</b></li></ol>`
      : can ? '' : `<ol class="install-steps"><li>Открой меню браузера <b>⋮</b></li><li>Выбери <b>«Установить приложение»</b> или <b>«Добавить на главный экран»</b></li></ol>`}
    </div>`, can ? async () => { closeModal(); window.__installPrompt.prompt(); const r = await window.__installPrompt.userChoice; window.__installPrompt = null; if (r.outcome === 'accepted') toast('Готово! Ищи «Мой день» на главном экране'); } : null,
  '⬇ Установить', `<button type="button" class="btn" data-act="install-later">Позже</button>`);
  $('#modal').classList.add('center-sheet');
}

function render() {
  try { renderInner(); } catch (e) {
    console.error(e);
    $('#app').innerHTML = `<div class="card center" style="margin-top:20vh"><h3>Что-то пошло не так</h3><p class="small muted">Данные в безопасности. Обнови страницу.</p><button class="btn primary" onclick="location.reload()">Обновить</button></div>`;
  }
}
function renderInner() {
  const app = $('#app');
  const viewKey = store.user ? ui.tab : 'auth';
  if (viewKey !== lastView) {
    lastView = viewKey;
    // анимация появления — ровно один раз: после заставки (если она ещё на экране)
    if (window.__splashDone) playEnter(); else { app.classList.remove('enter'); pendingEnter = true; }
  } else if (app.classList.contains('enter')) {
    // данные обновились, пока шла анимация, — не проигрываем её второй раз
    app.classList.remove('enter'); clearTimeout(enterT);
  }
  setTimeout(maybeInstall, 1500);
  if (!store.user) { document.body.classList.remove('ai-fullscreen'); app.dataset.tab = 'auth'; app.innerHTML = authView(); $('#nav').hidden = true; ai.open = false; return; }
  const isAI = ui.tab === 'ai';
  $('#nav').hidden = isAI;
  document.body.classList.toggle('ai-fullscreen', isAI);
  const unisBtn = document.querySelector('#nav [data-tab=unis]'); if (unisBtn) unisBtn.hidden = !isIelts();
  if (ui.tab === 'unis' && !isIelts()) ui.tab = 'today';
  if (isIelts() && store.loaded && !store.data.schedule_blocks.length && !seeded) { seeded = true; seedSchedule(); return; }
  document.querySelectorAll('#nav button[data-tab]').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === ui.tab);
    b.classList.toggle('active-m', (ui.tab === 'unis' || ui.tab === 'mindset') && b.dataset.tab === 'plan');
  });
  updateSidebar();
  if (!isAI) ai.open = false;
  if (isAI) {
    // раздел помощника не перерисовываем целиком при каждом обновлении данных — чтобы не терять ввод
    if (app.dataset.tab === 'ai' && $('#ai')) return;
    app.dataset.tab = 'ai'; app.innerHTML = '<div id="ai" class="ai-panel in-page ai-fs" aria-label="ИИ-помощник"></div>';
    openAI(); return;
  }
  const views = { today: todayView, progress: progressView, plan: planView, mindset: mindsetView, unis: unisView, settings: settingsView };
  const y = ui.resetScroll ? 0 : window.scrollY; ui.resetScroll = false;
  if (y === 0 && window.scrollY !== 0) window.scrollTo({ top: 0, behavior: 'instant' });
  app.dataset.tab = ui.tab; app.dataset.sub = ui.tab === 'progress' ? (ui.progTab || 'stats') : (ui.tab === 'settings' && ui.settingsSub ? ui.settingsSub : '');
  app.innerHTML = (views[ui.tab] || todayView)();
  if (window.scrollY !== y) window.scrollTo({ top: y, behavior: 'instant' });
  tick();
}

function updateSidebar() {
  if (!store.user) return;
  const now = nowInTZ(); const d = now.date;
  const plan = dayPlan(d); const st = streakInfo();
  const envAll = envItems(); const envDone = Object.keys(envDoneMap(d)).length;
  const r31 = rule31Info(d);
  const tgt = currentActionTarget(d);
  const curI = plan.items.find(i => toMin(i.block.start_time) <= now.minutes && now.minutes < toMin(i.block.end_time));
  const nextI = plan.items.find(i => toMin(i.block.start_time) > now.minutes);

  const sd = $('#side-date');
  if (sd) sd.textContent = humanDate(d);
  const setBadge = (id, txt, cls = '') => {
    const el = $('#' + id); if (!el) return;
    el.textContent = txt;
    el.hidden = !txt;
    el.className = `nav-badge${cls ? ' ' + cls : ''}`;
  };
  setBadge('nb-today', plan.total ? pct(plan.ratio) : '', plan.ratio >= 1 ? 'ok' : '');
  setBadge('nb-progress', st.streak > 0 ? `🔥 ${st.streak}` : '');
  setBadge('nb-mindset', `${envDone}/${envAll.length}`, envDone >= envAll.length ? 'ok' : '');
  setBadge('nb-unis', isIelts() && store.data.universities.length ? String(store.data.universities.length) : '');
  setBadge('nb-ai', r31.ratio, r31.balanced ? 'ok' : (r31.needFirst ? 'warn' : ''));

  const dock = $('#side-dock');
  if (!dock) return;
  const why = (profile().settings?.why || '').trim();
  const firstRule = ifThenList()[0];
  const profName = profile().name || (store.user.email || '').split('@')[0] || 'Профиль';
  const ini = profName.trim().charAt(0).toUpperCase();
  const nowHint = curI
    ? `Сейчас: ${curI.title} · ${Math.max(1, toMin(curI.block.end_time) - now.minutes)} мин`
    : nextI
      ? `Дальше в ${nextI.block.start_time}: ${nextI.title}`
      : 'Все основные блоки пройдены';

  dock.innerHTML = `
    <div class="sd-card sd-focus">
      <div class="sd-top">
        <span class="sd-kicker">${curI ? '<i class="sd-dot"></i>Сейчас' : 'Фокус дня'}</span>
        <span class="sd-stat mono">${plan.done}/${plan.total} · ${pct(plan.ratio)}</span>
      </div>
      <div class="sd-now" title="${esc(nowHint)}">${esc(nowHint)}</div>
      <div class="sd-bar"><i style="width:${Math.round(plan.ratio * 100)}%"></i></div>
      <button type="button" class="sd-cta" data-act="timer-start" data-min="2" data-area="${esc(tgt.area)}" data-label="${esc(tgt.label)}">
        ${icon('bolt', 'sm')} <span>Старт 2 мин</span>
      </button>
      <div class="sd-quick">
        <button type="button" class="sd-mini ${!hasSeenMorning(d) ? 'fresh' : ''}" data-act="letter-day" title="Открыть письмо на сегодня">${icon('mail', 'sm')}<span>Письмо</span></button>
        <button type="button" class="sd-mini" data-act="task-new" title="Добавить дело">${icon('plus', 'sm')}<span>Дело</span></button>
        <button type="button" class="sd-mini ${plan.light ? 'on' : ''}" data-act="light-day" title="Режим минимума (1%)">${icon('auto', 'sm')}<span>Минимум</span></button>
      </div>
    </div>
    <button type="button" class="sd-card sd-psy" data-act="go-tab" data-t="mindset">
      <div class="sd-top">
        <span class="sd-kicker">${icon('compass', 'sm')} Правило 3:1</span>
        <span class="sd-pill ${r31.balanced ? 'ok' : (r31.needFirst ? 'warn' : '')}">${r31.needFirst ? 'Нужен 1 шаг' : `${r31.actions} дел / ${r31.talks} ИИ`}</span>
      </div>
      <div class="sd-bar sd-bar-psy"><i style="width:${r31.pctFill}%"></i></div>
      <div class="sd-cue">${why ? `<b>Зачем:</b> ${esc(why)}` : (firstRule ? `<b>Если</b> ${esc(firstRule.trigger)} → ${esc(firstRule.action)}` : 'Открой 5 правил выхода из зоны комфорта')}</div>
    </button>
    <div class="sd-foot">
      <button type="button" class="sd-user" data-act="go-tab" data-t="settings" title="${esc(store.user.email || '')}">
        <span class="sd-av">${esc(ini)}</span>
        <span class="sd-uname">${esc(profName)}</span>
      </button>
      ${syncBadge()}
    </div>`;
}
let renderQueued = false;
function scheduleRender() { if (renderQueued) return; renderQueued = true; requestAnimationFrame(() => { renderQueued = false; render(); }); }
store.onChange(scheduleRender);
// тема могла поменяться на другом устройстве или через помощника
store.onChange(() => { const th = store.user && profile().theme; if (th && th !== lsGet('myday:theme', 'system')) applyTheme(th); });
// строка «Сохранено / Сохраняю…» обновляется на месте, без перерисовки экрана
store.onStatus(() => { document.querySelectorAll('.sync').forEach(el => { el.outerHTML = syncBadge(); }); });

function syncBadge() {
  const q = store.queue.length;
  const map = { idle: q ? ['wait', `${q} в очереди`] : ['ok', 'Сохранено'], syncing: ['wait', 'Сохраняю…'], offline: ['off', q ? `Без сети · ${q} ждут` : 'Без сети'], error: ['err', q ? `Не отправлено: ${q}` : 'Ошибка связи'] };
  const [cls, txt] = map[store.status] || map.idle;
  return `<span class="sync ${cls}" title="Синхронизация с Supabase">${txt}</span>`;
}

// ---------- Вход ----------
function pwField(label, name, ac) {
  return `<label>${label}<span class="pw-wrap"><input type="password" name="${name}" required minlength="6" autocomplete="${ac}"><button type="button" class="pw-eye" data-act="pw-toggle" aria-label="Показать пароль" aria-pressed="false" title="Показать пароль">${icon('eye')}</button></span></label>`;
}

function authView() {
  const m = ui.authMode;
  return `<div class="auth">
    <div class="auth-logo"><img src="icons/logo-256.png" alt="" width="112" height="112"></div>
    <h1>Мой день</h1>
    <p class="muted center auth-sub">Развивайся каждый день — маленькими шагами к большим целям.</p>
    <div class="feats"><span>${icon('clipboard')} План дня</span><span>${icon('bell')} Напоминания</span><span>${icon('progress')} Прогресс</span></div>
    ${m !== 'reset' ? `<div class="seg" role="tablist">
      <button class="${m === 'login' ? 'on' : ''}" data-act="auth-mode" data-mode="login">Вход</button>
      <button class="${m === 'signup' ? 'on' : ''}" data-act="auth-mode" data-mode="signup">Регистрация</button></div>` : ''}
    <form id="auth-form" class="form card">
      <label>Email<input type="email" name="email" required autocomplete="email" inputmode="email"></label>
      ${m !== 'reset' ? pwField('Пароль', 'password', m === 'signup' ? 'new-password' : 'current-password') : ''}
      <button class="btn primary wide" type="submit">${m === 'login' ? 'Войти' : m === 'signup' ? 'Создать аккаунт' : 'Прислать ссылку'}</button>
      <p id="auth-msg" class="muted small center"></p>
    </form>
    <button class="link" data-act="auth-mode" data-mode="${m === 'reset' ? 'login' : 'reset'}">${m === 'reset' ? '← Назад ко входу' : 'Забыл пароль?'}</button>
  </div>`;
}

async function onAuthSubmit(form) {
  const f = new FormData(form); const msg = $('#auth-msg'); const email = f.get('email'), password = f.get('password');
  const btn = form.querySelector('button[type="submit"]'); btn.disabled = true; msg.textContent = '…';
  try {
    const redirect = location.origin + location.pathname;
    if (ui.authMode === 'login') {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    } else if (ui.authMode === 'signup') {
      const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: redirect } });
      if (error) throw error;
      msg.textContent = data.session ? '' : '✉️ Готово! Открой письмо на почте и нажми ссылку подтверждения, потом войди.';
    } else {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: redirect });
      if (error) throw error;
      msg.textContent = '✉️ Ссылка для смены пароля отправлена на почту.';
    }
  } catch (e) {
    const t = String(e.message || e);
    msg.textContent = t.includes('Invalid login') ? 'Неверный email или пароль.' : t.includes('not confirmed') ? 'Почта не подтверждена — открой письмо и нажми ссылку.' : t.includes('fetch') ? 'Нет интернета. Для первого входа нужна сеть.' : 'Ошибка: ' + t;
  }
  btn.disabled = false;
}

// ---------- Сегодня ----------
function todayView() {
  const now = nowInTZ(); const date = ui.date || now.date; const isToday = date === now.date;
  const plan = dayPlan(date); const st = streakInfo(); const w = weekIdx(date);
  const name = profile().name;
  let cur = -1, next = -1;
  if (isToday) {
    cur = plan.items.findIndex(i => toMin(i.block.start_time) <= now.minutes && now.minutes < toMin(i.block.end_time));
    next = plan.items.findIndex(i => toMin(i.block.start_time) > now.minutes);
  }
  const curI = plan.items[cur], nextI = plan.items[next];
  const examLeft = diffDays(EXAM_DAY, now.date);
  const tgt = currentActionTarget(date);

  let nowCard = '';
  if (isToday && (curI || nextI)) {
    const ctaTarget = curI || nextI;
    nowCard = `<div class="card now-card">
      <div class="now-row">
        <div class="grow">
          ${curI ? `<div class="now-title"><span class="dot" style="background:${AREAS[curI.area]?.color}"></span>Сейчас: <b>${esc(curI.title)}</b></div>
          <div class="now-left">осталось <b>${toMin(curI.block.end_time) - now.minutes} мин</b>${nextI ? ` · дальше: ${esc(nextI.title)} в ${nextI.block.start_time}` : ''}</div>`
            : `<div class="now-title">Свободно</div><div class="now-left">дальше: <b>${esc(nextI.title)}</b> в ${nextI.block.start_time} (через ${toMin(nextI.block.start_time) - now.minutes} мин)</div>`}
        </div>
        <button class="btn small now-2m" data-act="timer-start" data-min="2" data-area="${esc(ctaTarget.area || 'other')}" data-label="${esc(ctaTarget.title)}">${icon('bolt', 'sm')} 2 мин</button>
      </div>
    </div>`;
  }

  let banner = '';
  const y = addDays(date, -1); const ri = isToday && !dayCounts(y) && y >= firstDay() ? repairInfo(y) : null;
  if (isToday && st.broken) {
    banner = `<div class="banner warm"><b>Правило «Никогда не пропускай дважды» — перезапуск без вины.</b> За прошлые дни ругать себя нельзя: вина только толкает обратно в комфорт. Сделай сегодня 1% — нажми «Минимум» и закрой хотя бы 1 шаг. Цепочка важнее идеальности.
      <div class="row gap wrap mt10">
        <button class="btn small" data-act="light-day">${icon('auto', 'sm')} ${plan.light ? 'Минимум включён ✓' : 'Включить Минимум (1%)'}</button>
        <button class="btn small" data-act="timer-start" data-min="2" data-area="${esc(tgt.area)}" data-label="${esc(tgt.label)}">${icon('bolt', 'sm')} Старт 2 мин</button>
      </div></div>`;
  } else if (ri && ri.repaired) {
    banner = `<div class="banner ok-banner">${icon('check')} <b>Вчерашний день отработан!</b> Цепочка сохранена. Вот это характер 💪</div>`;
  } else if (ri) {
    banner = `<div class="banner warm"><b>Никогда не пропускай дважды.</b> Срыв на 1 день — норма, не ругай себя. Чтобы цепочка не прервалась: включи «Минимум» и закрой хотя бы 1 шаг${ri.need ? `, или сделай ${ri.need === 1 ? 'дело' : '2 дела'} в «Догоняем» <span class="pill">${ri.done}/${ri.need}</span>` : ''}.
      <div class="row gap wrap mt10">
        <button class="btn small" data-act="light-day">${icon('auto', 'sm')} ${plan.light ? 'Минимум включён ✓' : 'Включить Минимум (1%)'}</button>
        <button class="btn small" data-act="timer-start" data-min="2" data-area="${esc(tgt.area)}" data-label="${esc(tgt.label)}">${icon('bolt', 'sm')} Старт 2 мин</button>
      </div></div>`;
  }

  const carryLeft = plan.carried.filter(c => !isDone(date, c.key));
  const carryShown = ui.carryAll ? plan.carried : [...carryLeft.slice(0, 3), ...plan.carried.filter(c => isDone(date, c.key))];
  const carryCard = plan.carried.length ? `<div class="card carry-card"><h3 class="h-ic">${icon('refresh')} Перенесено <span class="pill">${carryLeft.length}</span></h3>
    <p class="small muted">Бонус, а не долг: не влияет на процент дня. Закрой, что успеешь, — остальное перенесётся ещё (до ${CARRY_DAYS} дней).</p>
    ${carryShown.map(s => stepRow(date, s)).join('')}
    ${!ui.carryAll && carryLeft.length > 3 ? `<button class="link small" data-act="carry-all">Показать все (${carryLeft.length})</button>` : ''}</div>` : '';
  const topCard = plan.top.length ? `<div class="card"><h3 class="h-ic">${icon('target')} 3 задачи на сегодня</h3>${plan.top.map(s => stepRow(date, s)).join('')}</div>` : '';

  const timeline = plan.items.map((it, i) => {
    const s = it.block.start_time, e = it.block.end_time;
    const doneN = it.steps.filter(x => isDone(date, x.key)).length;
    const isCur = i === cur, past = isToday && toMin(e) <= now.minutes;
    const open = ui.open.has(`${date}|${it.block.id}`) || (isCur && !ui.open.has(`${date}|${it.block.id}|closed`));
    const allDone = it.steps.length && doneN === it.steps.length;
    const progress = isCur ? Math.min(100, Math.round(((now.minutes - toMin(s)) / Math.max(1, toMin(e) - toMin(s))) * 100)) : 0;
    return `<div class="blk ${isCur ? 'cur' : ''} ${past ? 'past' : ''} ${allDone ? 'done' : ''}" style="--ac:${AREAS[it.area]?.color || 'var(--c-rest)'}">
      <div class="blk-time"><span>${s}</span><span class="muted">${e}</span></div>
      <div class="blk-card">
        <button class="blk-head" data-act="toggle-block" data-key="${esc(`${date}|${it.block.id}`)}" data-cur="${isCur ? 1 : ''}" aria-expanded="${open}">
          <span class="blk-title">${esc(it.title)}</span>
          ${it.steps.length && isToday ? `<span class="env-mini" role="button" tabindex="0" data-act="letter-blk" data-date="${date}" data-id="${esc(it.block.id)}" title="Письмо к этому блоку">${icon('mail', 'sm')}</span>` : ''}
          ${it.steps.length ? `<span class="pill ${allDone ? 'ok' : ''}">${doneN}/${it.steps.length}</span>` : ''}
          ${it.steps.length ? `<span class="chev ${open ? 'open' : ''}">${icon('chevD')}</span>` : ''}
        </button>
        ${isCur ? `<div class="blk-progress"><i style="width:${progress}%"></i></div>` : ''}
        ${it.note ? `<div class="blk-note">${esc(it.note)}</div>` : ''}
        ${it.block.task ? `<div class="task-actions">${it.url && /^https?:\/\//i.test(it.url) ? `<a class="btn small" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${icon('send', 'sm')} Открыть ссылку</a>` : ''}<button class="btn small ghost" data-act="task-edit" data-id="${it.block.task.id}">${icon('edit', 'sm')} Изменить</button></div>` : ''}
        ${open && it.steps.length ? `<div class="steps">${it.steps.map(st2 => stepRow(date, st2)).join('')}
          <div class="row gap wrap"><button class="btn small primary" data-act="timer-start" data-min="2" data-area="${it.area}" data-label="${esc(it.title)}">${icon('bolt', 'sm')} Старт 2 мин</button>
          ${['ielts', 'code', 'mind', 'uni', 'books', 'other'].includes(it.area) ? `<button class="btn small ghost" data-act="timer-start" data-area="${it.area}" data-label="${esc(it.title)}">${icon('timer')} Помидорка 25/5</button>` : ''}</div>
        </div>` : ''}
      </div></div>`;
  }).join('');

  const nowLine = isToday ? `<div class="muted small center">Сейчас ${String(Math.floor(now.minutes / 60)).padStart(2, '0')}:${String(now.minutes % 60).padStart(2, '0')} (Душанбе)</div>` : '';
  const helloTxt = isToday && name ? `Привет, ${name}! ${plan.ratio >= 1 ? 'День закрыт полностью — ты молодец 🌟' : plan.ratio >= 0.5 ? 'Половина дня уже сделана 👏' : 'Не думай про весь блок — начни ровно на 2 минуты.'}` : '';

  return `<header class="top today-top">
      <div class="today-top-main">
        <div class="row today-date-row"><button class="icon-btn" data-act="day-prev" aria-label="Предыдущий день">${icon('chevL')}</button>
        <div class="grow center today-date-t"><div class="h-date">${isToday ? 'Сегодня, ' : ''}${humanDate(date)}</div>${isIelts() ? `<div class="muted small">${esc(PHASE_LABEL(date))}</div>` : ''}</div>
        <button class="icon-btn" data-act="day-next" aria-label="Следующий день">${icon('chevR')}</button></div>
        ${helloTxt ? `<p class="hello desk-hello">${esc(helloTxt)}</p>` : ''}
      </div>
      ${!isToday ? `<button class="link small" data-act="day-today">← вернуться к сегодня</button>` : `<div class="quick">
        <button class="qa qa-letter ${!hasSeenMorning(date) ? 'fresh' : ''}" data-act="letter-day"><span class="qa-ic">${icon('mail')}</span><span class="qa-t">Письмо</span></button>
        <button class="qa" data-act="task-new"><span class="qa-ic">${icon('plus')}</span><span class="qa-t">Дело</span></button>
        <button class="qa ${plan.light ? 'on' : ''}" data-act="light-day"><span class="qa-ic">${icon('auto')}</span><span class="qa-t">${plan.light ? 'Минимум ✓' : 'Минимум'}</span></button>
        <button class="qa qa-2m" data-act="timer-start" data-min="2" data-area="${esc(tgt.area)}" data-label="${esc(tgt.label)}"><span class="qa-ic">${icon('bolt')}</span><span class="qa-t">Старт 2 мин</span></button>
      </div>`}
    </header>
    <div class="tgrid"><div class="tmain">
    <div class="o1">${helloTxt ? `<p class="hello mob-hello">${esc(helloTxt)}</p>` : ''}</div>
    <div class="o2"><div class="stats3">
      <div class="stat"><div class="ring" style="--p:${plan.ratio}"><span>${pct(plan.ratio)}</span></div><div class="muted small">день</div></div>
      <div class="stat"><div class="big fl">${icon('flame')} ${st.streak}</div><div class="muted small">дней подряд</div></div>
      ${isIelts() ? `<div class="stat"><div class="big">${examLeft > 0 ? examLeft : '✓'}</div><div class="muted small">${examLeft > 0 ? 'дн. до 10 января' : 'цель 10 января'}</div></div>`
    : `<div class="stat"><div class="big">${plan.done}/${plan.total}</div><div class="muted small">шагов сделано</div></div>`}
    </div></div>
    <div class="o3">${overrideBanner(date)}${plan.light ? `<div class="card light-card"><b class="h-ic">${icon('auto')} Тяжёлый день — режим минимума (1%)</b><div class="small muted">Только самое важное и по 2 первых шага. Закрой хотя бы 1 шаг — цепочка сохранится. Завтра вернёмся к полному плану.</div></div>` : ''}</div><div class="o4">${banner}</div>
    <div class="o9">${nowLine}</div>
    <section class="timeline o10">${timeline || emptyDay(date)}</section>
    </div><aside class="tside">
    <div class="o5">${nowCard}${whyCard()}${isToday ? todayStrategyCard(date) : ''}</div><div class="o6">${topCard}${carryCard}</div><div class="o7">${remCard(date, plan)}</div>
    <div class="o8">${isIelts() && date <= EXAM_DAY && date >= PLAN_START ? `<div class="card slim"><span class="muted small">Неделя ${w}: </span><b class="small">${esc(WEEKS[Math.min(w, 5)].focus)}</b><div class="muted small">Цель недели: ${esc(WEEKS[Math.min(w, 5)].goal)}</div></div>` : ''}</div>
    <div class="o11">${journalCard(date, now)}</div>
    <div class="muted small center pad o12">${syncBadge()}</div>
    </aside></div>`;
}

function todayStrategyCard(date) {
  const envs = envItems();
  const doneMap = envDoneMap(date);
  const envDone = envs.filter(e => doneMap[e.id]).length;
  const rules = ifThenList();
  const r31 = rule31Info(date);
  const tgt = currentActionTarget(date);
  const firstRule = rules[0];
  return `<div class="card today-anti">
    <div class="row gap">
      <h3 class="grow h-ic">${icon('compass')} Выход из комфорта</h3>
      <span class="pill ${r31.balanced ? 'ok' : ''}">3:1 · ${r31.actions}/${r31.talks}</span>
    </div>
    <div class="ta-env">
      <div class="ta-sub">Среда (+20 сек трения) · ${envDone}/${envs.length}</div>
      ${envs.slice(0, 2).map(it => {
        const checked = !!doneMap[it.id];
        return `<label class="step env-step ${checked ? 'done' : ''}">
          <input type="checkbox" data-act="env-check" data-id="${esc(it.id)}" data-date="${date}" ${checked ? 'checked' : ''}>
          <span class="box" aria-hidden="true"></span>
          <span class="step-t">${esc(it.text)}</span>
        </label>`;
      }).join('')}
    </div>
    ${firstRule ? `<div class="ta-ifthen">
      <span class="ta-if">ЕСЛИ</span> ${esc(firstRule.trigger)} <span class="ta-then">→ ТО</span> ${esc(firstRule.action)}
    </div>` : ''}
    <div class="row gap wrap mt10">
      <button class="btn small primary" data-act="timer-start" data-min="2" data-area="${esc(tgt.area)}" data-label="${esc(tgt.label)}">${icon('bolt', 'sm')} Старт 2 мин</button>
      <button class="btn small" data-act="go-tab" data-t="mindset">${icon('compass', 'sm')} Вся стратегия</button>
    </div>
  </div>`;
}

function whyCard() {
  const w = (profile().settings?.why || '').trim();
  if (!w) return `<button class="card why-card empty-why" data-act="why-edit">${icon('target')} <span><b>Зачем тебе это?</b><br><span class="small muted">Запиши свою цель и причину — это главный источник мотивации.</span></span></button>`;
  return `<button class="card why-card" data-act="why-edit" title="Изменить">${icon('target')} <span><span class="small muted">Моё «зачем»</span><br><b>${esc(w)}</b></span></button>`;
}
function overrideBanner(date) {
  const ov = overrideFor(date); if (!ov) return '';
  return `<div class="card ov-card ${ov.mode}"><div class="row gap"><span class="ov-ico">${icon(ov.mode === 'off' ? 'palm' : 'pencilLine')}</span>
    <div class="grow"><b>${ov.mode === 'off' ? 'День отдыха' : 'Особое расписание на этот день'}</b>${ov.note ? `<div class="small">${esc(ov.note)}</div>` : ''}
    ${ov.mode === 'off' ? '<div class="small muted">Этот день не засчитывается как выполненный. Невыполненные дела перенесутся на завтра. Отдохни и возвращайся 💙</div>' : ''}</div></div>
    <button class="btn small" data-act="ov-clear" data-date="${date}">Вернуть обычный распорядок</button></div>`;
}

function emptyDay(date) {
  if (overrideFor(date)?.mode === 'off') return '';
  const dt = { weekday: 'будни', saturday: 'субботу', sunday: 'воскресенье' }[dayType(date)];
  return `<div class="card center empty">
    <div class="empty-ico">${icon('calendar')}</div>
    <h3>Создай свой день</h3>
    <p class="muted small">Добавь блоки распорядка на ${dt}: время, название и шаги с галочками. Например: «07:00–07:30 Зарядка», «16:00–17:30 Учёба».</p>
    <div class="row gap wrap" style="justify-content:center"><button class="btn primary" data-act="block-new" data-dt="${dayType(date)}">${icon('plus')} Добавить блок</button>
    <button class="btn" data-act="rem-new">${icon('bell')} Напоминание</button></div>
  </div>`;
}

function remCard(date, plan) {
  const calls = callsFor(date);
  const callsBlock = calls.length ? `<div class="card"><div class="row"><h3 class="grow h-ic">${icon('phoneCall')} Звонки ИИ</h3><button class="btn small" data-act="call-new">${icon('plus')} Добавить</button></div>
    ${calls.map(c => `<div class="call-row" data-act="call-edit" data-id="${c.id}" role="button" tabindex="0">
      <span class="mono">${esc(c.time)}</span>
      <div class="grow"><b>${esc(c.title)}</b><div class="call-row-msg">${esc(c.message)}</div></div>
      <button type="button" class="call-play-btn" data-act="call-now" data-id="${c.id}" aria-label="Позвонить сейчас" title="Позвонить сейчас">${icon(c.kind === 'notify' ? 'bell' : 'phoneCall', 'sm')}</button>
    </div>`).join('')}</div>` : '';
  const head = `<div class="row"><h3 class="grow h-ic">${icon('bell')} Напоминания</h3><button class="btn small" data-act="rem-new">${icon('plus')} Добавить</button></div>`;
  if (!plan.rems.length) return `${callsBlock}<div class="card slim">${head}<p class="muted small">Напоминаний на этот день нет.</p></div>`;
  return `${callsBlock}<div class="card">${head}${plan.rems.map(s => stepRow(date, s, `data-rem="${s.rem.id}"`)).join('')}</div>`;
}

function stepRow(date, s, extra = '') {
  const done = isDone(date, s.key);
  return `<label class="step ${done ? 'done' : ''}">
    <input type="checkbox" data-act="check" data-date="${date}" data-key="${esc(s.key)}" data-area="${esc(s.area || '')}" data-min="${s.min || 0}" data-m="${esc(s.m || '')}" ${done ? 'checked' : ''}>
    <span class="box" aria-hidden="true"></span>
    <span class="step-t">${esc(s.t)}${s.from ? `<small class="step-from">${esc(s.from)}</small>` : ''}</span>
    ${s.min ? `<span class="step-min">${s.min} мин</span>` : ''}
    ${extra ? `<button class="icon-btn sm" data-act="rem-edit" ${extra.replace('data-rem', 'data-id')} aria-label="Изменить">${icon('edit')}</button>` : ''}
  </label>`;
}

function journalCard(date, now) {
  const j = store.data.journal.find(x => x.date === date) || {};
  const open = ui.journalOpen || (date === now.date && now.minutes >= 21 * 60) || date < now.date && !j.went_well;
  const g = j.gratitude || [], t = j.tomorrow || [];
  const deskReady = !!envDoneMap(date)['env-desk'];
  return `<div class="card">
    <button class="blk-head" data-act="journal-toggle"><span class="blk-title h-ic">${icon('moon')} Вечер: дневник и 3 задачи на завтра</span>${j.updated_at ? '<span class="pill ok">✓</span>' : ''}<span class="chev ${open ? 'open' : ''}">${icon('chevD')}</span></button>
    ${open ? `<form id="journal-form" class="form" data-date="${date}">
      <label>Что получилось сегодня?<textarea name="went_well" rows="2">${esc(j.went_well)}</textarea></label>
      <label>Что не получилось и почему?<textarea name="went_bad" rows="2">${esc(j.went_bad)}</textarea></label>
      <fieldset><legend>3 благодарности</legend>${[0, 1, 2].map(i => `<input name="g${i}" value="${esc(g[i])}" placeholder="${i + 1}. Я благодарен за…">`).join('')}</fieldset>
      <fieldset><legend>3 задачи на завтра${isIelts() ? ' (первая — про IELTS)' : ''}</legend>${[0, 1, 2].map(i => `<input name="t${i}" value="${esc(t[i])}" placeholder="${i + 1}.">`).join('')}</fieldset>
      <label class="step env-step ${deskReady ? 'done' : ''}"><input type="checkbox" data-act="env-check" data-id="env-desk" data-date="${date}" ${deskReady ? 'checked' : ''}><span class="box" aria-hidden="true"></span><span class="step-t">Среда на завтра: тетрадь/книга открыты на столе, нужная вкладка открыта</span></label>
      <button class="btn primary wide" type="submit">Сохранить</button>
      <p class="muted small center">Строгость к плану, мягкость к себе после ошибки.</p>
    </form>` : ''}
  </div>`;
}

// ---------- Прогресс ----------
function progressView() {
  const tabs = `<header class="top"><h1>Прогресс</h1><div class="seg">${[['stats', 'progress', 'Статистика'], ['badges', 'star', 'Значки'], ['report', 'clipboard', 'Отчёт'], ['history', 'calendar', 'История']].map(([k, ic, v]) => `<button class="${(ui.progTab || 'stats') === k ? 'on' : ''}" data-act="prog-tab" data-t="${k}">${icon(ic, 'sm')} ${v}</button>`).join('')}</div></header>`;
  const t = ui.progTab || 'stats';
  return tabs + (t === 'history' ? historyView() : t === 'badges' ? badgesView() : t === 'report' ? reportView() : statsView());
}
function statsView() {
  const t = today(); const mon = mondayOf(t); const sun = addDays(mon, 6);
  const month0 = t.slice(0, 8) + '01';
  const st = streakInfo();
  const weekR = rangeRatio(mon, sun), monthR = rangeRatio(month0 < PLAN_START ? PLAN_START : month0, t);

  // часы по направлениям
  const hours = {}; const poms = store.data.pomodoros.filter(p => p.date >= mon && p.date <= sun);
  store.data.checks.filter(c => c.done && c.date >= mon && c.date <= sun).forEach(c => { const a = c.area || 'other'; hours[a] = (hours[a] || 0) + (c.minutes || 0); });
  const areas = isIelts() ? ['ielts', 'sport', 'books', 'code'] : Object.keys(AREAS).filter(k => k !== 'ielts' && (hours[k] || 0) > 0);
  const maxH = Math.max(60, ...areas.map(a => hours[a] || 0));
  const short = { ielts: 'IELTS', sport: 'Спорт', books: 'Книги', code: 'Код', mind: 'Ум', uni: 'Вузы', rest: 'Отдых', other: 'Другое' };
  const bars = !areas.length ? '<p class="muted small">Отмечай шаги в своих блоках — здесь появятся часы по направлениям.</p>' : areas.map(a => `<div class="hbar"><span class="hb-l">${short[a]}</span><span class="hb-track"><i style="width:${((hours[a] || 0) / maxH) * 100}%;background:${AREAS[a].color}"></i></span><span class="hb-v">${((hours[a] || 0) / 60).toFixed(1)} ч</span></div>`).join('');

  // последние 14 дней
  const days14 = Array.from({ length: 14 }, (_, i) => addDays(t, i - 13));
  const strip = days14.map(d => { const p = d >= firstDay() ? dayPlan(d) : null; const r = p ? p.ratio : 0; const rep = p && d < today() && !dayCounts(d) && repairInfo(d).repaired; const off = p?.off;
    return `<div class="dayc ${rep ? 'rep' : ''} ${off ? 'offd' : ''}" title="${humanDate(d)}: ${pct(r)}${rep ? ' · отработан' : ''}${off ? ' · отдых' : ''}" style="--r:${r}"><span>${parseD(d).getUTCDate()}</span></div>`; }).join('');

  // обзор недели
  const rv = store.data.weekly_reviews.find(r => r.week_start === mon) || {};
  const daysDone = Array.from({ length: 5 }, (_, i) => addDays(mon, i)).filter(d => d <= t && dayCounts(d)).length;
  const lastMock = store.data.mock_tests.filter(m => m.date >= mon && m.date <= sun).map(overall).filter(Boolean)[0];

  const reviewCard = `<div class="card"><h3>Обзор недели</h3>
        <form id="review-form" class="form" data-week="${mon}">
          <div class="row gap"><div class="tile grow"><div class="big">${daysDone}/5</div><div class="muted small">будних дней</div></div>${isIelts() ? `<div class="tile grow"><div class="big">${lastMock ?? '–'}</div><div class="muted small">пробник</div></div>` : ''}</div>
          <label>Что мешало?<textarea name="obstacles" rows="2">${esc(rv.obstacles)}</textarea></label>
          <label>Что меняю на следующей неделе?<textarea name="changes" rows="2">${esc(rv.changes)}</textarea></label>
          <input type="hidden" name="days_done" value="${daysDone}"><input type="hidden" name="mock_score" value="${lastMock ?? ''}">
          <button class="btn primary wide" type="submit">Сохранить обзор</button>
        </form>
        ${store.data.weekly_reviews.filter(r => r.week_start !== mon).sort((a, b) => b.week_start.localeCompare(a.week_start)).map(r => `<details class="past-review"><summary>Неделя с ${humanDate(r.week_start).split(',')[0]} · ${r.days_done ?? '–'}/5 · пробник ${r.mock_score ?? '–'}</summary><p><b>Мешало:</b> ${esc(r.obstacles)}</p><p><b>Меняю:</b> ${esc(r.changes)}</p></details>`).join('')}
      </div>`;
  return `<div class="tiles">
      <div class="tile"><div class="big">${pct(dayPlan(t).ratio)}</div><div class="muted small">сегодня</div></div>
      <div class="tile"><div class="big">${pct(weekR)}</div><div class="muted small">неделя</div></div>
      <div class="tile"><div class="big">${pct(monthR)}</div><div class="muted small">месяц</div></div>
      <div class="tile"><div class="big fl">${icon('flame')} ${st.streak}</div><div class="muted small">серия</div></div>
    </div>
    <p class="muted small full-span">День засчитан — сделано ≥ 50% шагов (или хотя бы 1 шаг в режиме «Минимум» — правило Джеймса Клира). Пропустил — <b>отработай</b>: 2 дела из блока «Догоняем» или следующий день на 80%. Один пропуск серию не рвёт, два подряд — да. День отдыха не засчитывается.</p>
    <div class="desk-cols"><div class="desk-col">
      <div class="card"><h3>Последние 14 дней</h3><div class="strip">${strip}</div><div class="legend2 small muted"><span><i class="lg"></i>сделано</span><span><i class="lg rep"></i>отработан</span><span><i class="lg offd"></i>отдых</span></div></div>
      <div class="card"><h3>Часы за неделю</h3>${bars}<p class="muted small">Помидорок за неделю: ${poms.length} (${(poms.reduce((s, p) => s + p.minutes, 0) / 60).toFixed(1)} ч)</p></div>
      ${isIelts() ? reviewCard : ''}
    </div><div class="desk-col">
      ${isIelts() ? `<div class="card"><div class="row"><h3 class="grow">Пробные тесты IELTS</h3><button class="btn small" data-act="mock-add">${icon('plus')} Балл</button></div>
        ${mockChart()}
        <div class="mock-list">${store.data.mock_tests.slice().sort((a, b) => b.date.localeCompare(a.date)).map(m => `<button class="mock-row" data-act="mock-edit" data-id="${m.id}"><span>${humanDate(m.date).split(',')[0]}</span><span>L ${m.listening ?? '–'} · R ${m.reading ?? '–'} · W ${m.writing ?? '–'} · S ${m.speaking ?? '–'}</span><b>${overall(m) ?? '–'}</b></button>`).join('') || '<p class="muted small">Внеси баллы после субботнего теста — тут появится график.</p>'}</div>
      </div>
      <div class="card"><h3>Мандала 9×9</h3><p class="muted small">Клетки закрашиваются, когда делаешь связанные шаги. <span class="only-phone">Нажми на направление — откроются его 8 действий.</span><span class="only-wide">Нажми на клетку, чтобы отметить вручную.</span></p>${mandalaGrid()}</div>` : reviewCard}
    </div></div>`;
}

function roundBand(x) { return Math.round(x * 2) / 2; }
function overall(m) { const v = [m.listening, m.reading, m.writing, m.speaking].map(Number).filter(x => !isNaN(x) && x > 0); return v.length === 4 ? roundBand(v.reduce((a, b) => a + b) / 4).toFixed(1) : null; }

function mockChart() {
  const ms = store.data.mock_tests.slice().sort((a, b) => a.date.localeCompare(b.date));
  if (!ms.length) return '';
  const W = 320, H = 170, pl = 28, pr = 8, pt = 10, pb = 22;
  const y = v => pt + (H - pt - pb) * (1 - (v - 3) / (8 - 3));
  const x = i => pl + (ms.length === 1 ? (W - pl - pr) / 2 : (i * (W - pl - pr)) / (ms.length - 1));
  const series = [['listening', 'L', 'var(--c-ielts)'], ['reading', 'R', 'var(--c-books)'], ['writing', 'W', 'var(--c-code)'], ['speaking', 'S', 'var(--c-sport)']];
  const grid = [4, 5, 6, 7].map(v => `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" class="gl"/><text x="${pl - 6}" y="${y(v) + 4}" class="tl" text-anchor="end">${v}</text>`).join('');
  const goal = `<line x1="${pl}" x2="${W - pr}" y1="${y(6.5)}" y2="${y(6.5)}" class="goal"/><text x="${W - pr}" y="${y(6.5) - 4}" class="tl goal-t" text-anchor="end">цель 6.5</text>`;
  const lines = series.map(([k, , c]) => {
    const pts = ms.map((m, i) => m[k] ? [x(i), y(Number(m[k]))] : null).filter(Boolean);
    return `<polyline points="${pts.map(p => p.join(',')).join(' ')}" fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>${pts.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" fill="${c}"/>`).join('')}`;
  }).join('');
  const xl = ms.map((m, i) => `<text x="${x(i)}" y="${H - 6}" class="tl" text-anchor="middle">${parseD(m.date).getUTCDate()}.${parseD(m.date).getUTCMonth() + 1}</text>`).join('');
  const legend = series.map(([, l, c]) => `<span><i style="background:${c}"></i>${l}</span>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="График баллов пробных тестов">${grid}${goal}${lines}${xl}</svg><div class="legend">${legend}</div>`;
}

function mandalaCounts() {
  const c = {}; store.data.checks.forEach(k => { if (k.done && k.mandala) c[k.mandala] = (c[k.mandala] || 0) + 1; }); return c;
}
const MANDALA_SHORT = { L: 'List', R: 'Read', W: 'Writ', S: 'Speak', M: 'Пам', B: 'Тело', U: 'Ум', D: 'Дисц' };
const MANDALA_HINT = {
  L: 'Слушание: каждый день секция и разбор ошибок', R: 'Чтение: текст с таймером и стратегии', W: 'Письмо: эссе, шаблоны и проверка', S: 'Речь: запись, карточки Part 2, разговор',
  M: 'Память: Anki, пересказ, сон', B: 'Тело: спорт, сон, вода', U: 'Ум и психика: пауза, дневник, благодарность', D: 'Дисциплина: телефон, 3 задачи, обзор недели',
};
const mLevel = n => n >= 15 ? 4 : n >= 7 ? 3 : n >= 3 ? 2 : n >= 1 ? 1 : 0;
function mandalaGrid() {
  const cnt = mandalaCounts();
  const pos = [[0, 0], [0, 1], [0, 2], [1, 0], [1, 2], [2, 0], [2, 1], [2, 2]]; // 8 мест вокруг центра
  const dirAt = (r, c) => MANDALA[pos.findIndex(p => p[0] === r && p[1] === c)];
  // ---- компьютер: 9 одинаковых блоков 3×3 ----
  const blocks = [];
  for (let br = 0; br < 3; br++) for (let bc = 0; bc < 3; bc++) {
    const cells = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const center = r === 1 && c === 1;
      if (br === 1 && bc === 1) cells.push(center ? `<div class="mc goal"><span>${esc(MANDALA_GOAL)}</span></div>` : `<div class="mc dir"><span>${esc(dirAt(r, c).name)}</span></div>`);
      else {
        const d = dirAt(br, bc);
        if (center) cells.push(`<div class="mc dir"><span>${esc(d.name)}</span></div>`);
        else { const idx = pos.findIndex(p => p[0] === r && p[1] === c) + 1; const id = d.id + idx; const n = cnt[id] || 0;
          cells.push(`<button class="mc l${mLevel(n)}" data-act="mandala" data-cell="${id}" title="${esc(d.items[idx - 1])}: ${n}"><span>${esc(d.items[idx - 1])}</span>${n ? `<i class="mc-n">${n}</i>` : ''}</button>`); }
      }
    }
    blocks.push(`<div class="mblock ${br === 1 && bc === 1 ? 'center' : ''}">${cells.join('')}</div>`);
  }
  // ---- телефон: 9 плиток-направлений и список действий выбранного ----
  const sel = ui.mandalaDir;
  const tiles = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    if (r === 1 && c === 1) { const tot = Object.values(cnt).reduce((a, b) => a + b, 0); tiles.push(`<div class="mtile goal"><b>Цель</b><span>${esc(MANDALA_GOAL)}</span><i>${tot} отметок</i></div>`); continue; }
    const d = dirAt(r, c); const touched = d.items.filter((_, i) => cnt[d.id + (i + 1)]).length; const sum = d.items.reduce((a, _, i) => a + (cnt[d.id + (i + 1)] || 0), 0);
    tiles.push(`<button class="mtile l${mLevel(Math.round(sum / 3))} ${sel === d.id ? 'sel' : ''}" data-act="mandala-dir" data-d="${d.id}"><b>${esc(d.name)}</b><span class="mt-bar"><i style="width:${touched / 8 * 100}%"></i></span><i>${touched}/8 · ${sum}×</i></button>`);
  }
  let detail = '';
  if (sel) {
    const d = MANDALA.find(x => x.id === sel); const today_ = today();
    detail = `<div class="mdetail"><div class="row"><b class="grow">${esc(d.name)}</b><button class="icon-btn sm" data-act="mandala-dir" data-d="" aria-label="Закрыть">${icon('x')}</button></div>
      <p class="small muted">${esc(MANDALA_HINT[d.id])}. Клетка закрашивается сильнее с каждым выполнением: 1, 3, 7, 15 раз. Многие действия отмечаются сами, когда ставишь галочку в шагах дня.</p>
      ${d.items.map((it, i) => { const id = d.id + (i + 1); const n = cnt[id] || 0; const doneToday = isDone(today_, `mandala:${id}`);
        return `<div class="mrow"><span class="mdot l${mLevel(n)}"></span><span class="grow">${esc(it)}</span><span class="small muted">${n}×</span>
          <button class="btn small ${doneToday ? 'primary' : ''}" data-act="mandala-mark" data-cell="${id}">${doneToday ? '✓ Сегодня' : 'Сделал'}</button></div>`; }).join('')}
    </div>`;
  }
  return `<div class="mandala">${blocks.join('')}</div>
    <div class="mandala-m">${tiles.join('')}</div>${detail}`;
}

// ---------- План ----------
function planSeg(cur) {
  const tabs = [['plan', 'plan', 'План'], ['mindset', 'compass', 'Стратегия'], ...(isIelts() ? [['unis', 'unis', 'Вузы']] : [])];
  return `<div class="seg plan-seg">${tabs.map(([k, ic, v]) => `<button class="${cur === k ? 'on' : ''}" data-act="go-tab" data-t="${k}">${icon(ic, 'sm')} ${v}</button>`).join('')}</div>`;
}
function planView() {
  const t = today(); const w = weekIdx(t); const mi = parseD(t).getUTCMonth(); const curMonth = mi === 11 ? 0 : mi + 1;
  const skills = store.data.skills;
  const skillsCard = `<div class="card"><div class="row"><h3 class="grow">Мои навыки</h3><button class="btn small primary" data-act="skill-new">${icon('plus')} Новый навык</button></div>
      ${skills.length ? skills.map(s => { const d = diffDays(t, s.start_date); const total = (s.plan?.days || s.months * 30); const h = Math.max(0, Math.min(d, total)) * s.daily_minutes / 60;
    return `<div class="skill"><div class="grow"><b>${esc(s.name)}</b><div class="muted small">${s.months} мес · ${s.daily_minutes} мин/день · ~${h.toFixed(1)} ч практики${h < 20 ? ` (до 20 ч осталось ${(20 - h).toFixed(1)})` : ' ✓ 20 часов пройдено'}</div>
      <div class="bar"><i style="width:${Math.min(100, (Math.max(0, d) / total) * 100)}%"></i></div></div>
      <button class="icon-btn" data-act="skill-del" data-id="${s.id}" aria-label="Удалить навык">${icon('trash')}</button></div>`; }).join('') : '<p class="muted small">Добавь навык (например, «рисование» или «публичные выступления») — приложение построит план и добавит блок в твой день.</p>'}
    </div>`;
  const learnCard = `<div class="card"><h3>Как учиться чему угодно</h3>
      <ol class="method">${LEARN_METHOD.map(x => `<li><b>${esc(x.t)}</b><p>${esc(x.d)}</p></li>`).join('')}</ol>
      <p class="muted small">Каждый новый навык строится по этим 6 шагам.</p>
    </div>`;
  const readCard = `<div class="card"><h3>Как читать, чтобы понимать и помнить</h3>
      <ol class="method small">
        <li>До чтения 2 минуты: просмотри содержание, спроси себя «что я хочу узнать?»</li>
        <li>Подчёркивай только главную мысль абзаца.</li>
        <li>После главы закрой книгу и напиши 3 главные идеи своими словами.</li>
        <li>Метод Фейнмана: объясни, как младшему брату.</li>
        <li>Найди один пример идеи из своей жизни.</li>
        <li>Через неделю перечитай свои заметки 5 минут.</li>
        <li>Обсуди главу с ИИ-помощником: попроси задать вопросы и найти ошибки.</li>
      </ol></div>`;
  const stratCta = `<button class="card nav-card" data-act="go-tab" data-t="mindset">
      <div class="row gap">
        <span class="nav-card-ic">${icon('compass')}</span>
        <div class="grow">
          <b>Психологическая стратегия выхода из зоны комфорта</b>
          <div class="small muted">3 механизма мозга + 5 рабочих правил: 2 минуты, 20 сек трения, «Если — То», «Никогда не пропускай дважды» и 3:1</div>
        </div>
        ${icon('chevR', 'sm')}
      </div>
    </button>`;
  const ieltsWeeks = `<div class="card"><h3>IELTS по неделям</h3>
      ${WEEKS.map(x => `<div class="wk ${x.n === w && t <= EXAM_DAY ? 'cur' : ''}"><div class="wk-n">${x.n}</div><div><div class="small muted">${esc(x.dates)}</div><div>${esc(x.focus)}</div><div class="small"><b>Цель:</b> ${esc(x.goal)}</div></div></div>`).join('')}
      <p class="muted small">Каждый день без исключений: Anki 20 слов + повтор, 10 минут Speaking с записью, 1 секция Listening или 1 текст Reading.</p>
    </div>`;
  const sixM = `<div class="card"><h3>6 месяцев</h3>
      ${SIX_MONTHS.map((m, i) => `<details class="month ${i === curMonth ? 'cur' : ''}" ${i === curMonth ? 'open' : ''}><summary><b>${m.m}</b> — ${esc(m.main)}</summary>
        <div class="kv"><span>${icon('code', 'sm')} Программирование</span><span>${esc(m.code)}</span><span>${icon('unis', 'sm')} Университеты</span><span>${esc(m.uni)}</span><span>${icon('book', 'sm')} Книги</span><span>${esc(m.books)}</span></div></details>`).join('')}
      <p class="small goal-line">🎯 Цель одна — <b>6.5 10 января</b>. Это твой шанс, и план построен так, чтобы к концу декабря ты уже стабильно брал 6.5 на пробниках и пришёл на экзамен с запасом.</p>
    </div>`;
  return `<header class="top"><h1>План</h1>${planSeg('plan')}</header>
    <div class="desk-cols">
      <div class="desk-col">${isIelts() ? ieltsWeeks + sixM : skillsCard + stratCta}</div>
      <div class="desk-col">${isIelts() ? stratCta + skillsCard + learnCard + readCard : learnCard + readCard}</div>
    </div>`;
}

// ---------- Стратегия выхода из зоны комфорта ----------
function mindsetView() {
  const t = today();
  const plan = dayPlan(t);
  const st = streakInfo();
  const tgt = currentActionTarget(t);
  const envs = envItems();
  const envMap = envDoneMap(t);
  const envDone = envs.filter(e => envMap[e.id]).length;
  const rules = ifThenList();
  const itDone = ifThenLog(t);
  const r31 = rule31Info(t);
  const blocks = plan.items.filter(i => i.steps.length && i.area !== 'rest').slice(0, 5);
  const days7 = Array.from({ length: 7 }, (_, i) => addDays(t, i - 6));

  const ruleActionHtml = r => {
    if (r.id === '2min') return `<button class="btn small primary" data-act="timer-start" data-min="2" data-area="${esc(tgt.area)}" data-label="${esc(tgt.label)}">${icon('bolt', 'sm')} Старт 2 мин: ${esc(tgt.label)}</button>`;
    if (r.id === 'env') return `<span class="pill ${envDone >= envs.length ? 'ok' : ''}">Среда сегодня: ${envDone}/${envs.length}</span><button class="btn small" data-act="env-add">${icon('plus', 'sm')} Свой пункт среды</button>`;
    if (r.id === 'ifthen') return `<button class="btn small" data-act="ifthen-new">${icon('plus', 'sm')} Добавить «Если — То»</button>`;
    if (r.id === 'never2') return `<button class="btn small ${plan.light ? 'primary' : ''}" data-act="light-day">${icon('auto', 'sm')} ${plan.light ? 'Минимум включён ✓' : 'Включить «Минимум» (1%)'}</button>`;
    if (r.id === 'rule31') return `<span class="pill ${r31.balanced ? 'ok' : ''}">Сегодня: ${r31.actions} действ. / ${r31.talks} ИИ</span><button class="btn small primary" data-act="timer-start" data-min="2" data-area="${esc(tgt.area)}" data-label="${esc(tgt.label)}">${icon('bolt', 'sm')} 1 микродействие</button>`;
    return '';
  };

  return `<header class="top"><h1>Выход из зоны комфорта</h1>${planSeg('mindset')}</header>
    <div class="card mindset-hero full-span">
      <div class="mh-top">
        <div class="grow">
          <div class="mh-sub">Психологическая стратегия · для тех, кто хочет, но не может</div>
          <h2>Система без «силы воли»</h2>
          <p class="small muted">Не борись с мозгом в лоб — обойди миндалину через 2 минуты, среду (+20 сек трения), программы «Если — То», правило «Никогда не пропускай дважды» и баланс 3:1.</p>
        </div>
        <div class="mh-actions">
          <button class="btn primary" data-act="timer-start" data-min="2" data-area="${esc(tgt.area)}" data-label="${esc(tgt.label)}">${icon('bolt')} Старт 2 мин</button>
          <button class="btn ${plan.light ? 'primary' : ''}" data-act="light-day">${icon('auto')} ${plan.light ? 'Минимум ✓' : 'Минимум (1%)'}</button>
        </div>
      </div>
      <div class="mh-metrics">
        <div class="mh-stat"><b>${r31.actions}</b><span>микродействий сегодня</span></div>
        <div class="mh-stat"><b>${envDone}/${envs.length}</b><span>среда готова</span></div>
        <div class="mh-stat"><b>🔥 ${st.streak}</b><span>цепочка дней</span></div>
        <div class="mh-stat"><b>${r31.ratio}</b><span>баланс 3:1 (дела : ИИ)</span></div>
      </div>
    </div>

    <div class="mindset-grid">
      <div class="mindset-guide">
        <div class="card">
          <h3 class="h-ic">${icon('brain')} Почему так происходит: 3 механизма мозга</h3>
          <p class="small muted">${esc(COMFORT_INTRO)}</p>
          <div class="mech-list">
            ${COMFORT_MECHANISMS.map((m, idx) => `<div class="mech-item">
              <div class="mech-ic">${icon(m.icon, 'sm')}</div>
              <div class="grow">
                <div class="mech-t">${idx + 1}. ${esc(m.title)}</div>
                <p>${esc(m.text)}</p>
              </div>
            </div>`).join('')}
          </div>
        </div>

        <div class="card">
          <h3 class="h-ic">${icon('compass')} Пошаговая стратегия без «силы воли»</h3>
          <div class="rule-list">
            ${COMFORT_RULES.map(r => `<div class="rule-item">
              <div class="rule-head">
                <span class="rule-num">${r.n}</span>
                <div class="grow">
                  <div class="rule-tag">${esc(r.tag)}</div>
                  <h4>${esc(r.title)}</h4>
                </div>
              </div>
              <p class="rule-txt">${esc(r.text)}</p>
              ${r.bullets ? `<ul class="rule-bullets">${r.bullets.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
              <div class="row gap wrap rule-act">${ruleActionHtml(r)}</div>
            </div>`).join('')}
          </div>
        </div>
      </div>

      <div class="mindset-tools">
        <div class="card tool-2m">
          <h3 class="h-ic">${icon('bolt')} 1. Правило 2 минут (эффект Зейгарник)</h3>
          <p class="small muted">Договорись с собой честно: ровно 2 минуты. Прозвенит таймер — имеешь полное право всё закрыть. В 7–8 из 10 случаев мозг сам захочет продолжить.</p>
          <div class="quick-2m-list">
            ${blocks.length ? blocks.map(b => `<button class="q2m-btn" data-act="timer-start" data-min="2" data-area="${esc(b.area || 'other')}" data-label="${esc(b.title)}">
              <span class="dot" style="background:${AREAS[b.area]?.color || 'var(--accent)'}"></span>
              <span class="grow"><b>${esc(b.title)}</b><small class="muted">${b.block.start_time}–${b.block.end_time}</small></span>
              <span class="pill ok">2 мин ▶</span>
            </button>`).join('') : `<button class="btn primary wide" data-act="timer-start" data-min="2" data-area="other" data-label="Старт на 2 минуты">${icon('bolt')} Запустить 2 минуты прямо сейчас</button>`}
          </div>
        </div>

        <div class="card">
          <div class="row gap">
            <h3 class="grow h-ic">${icon('shield')} 2. Среда (+20 секунд трения)</h3>
            <button class="btn small" data-act="env-add">${icon('plus', 'sm')} Добавить</button>
          </div>
          <p class="small muted">Сделай комфорт неудобным (+20 сек усилий), а нужное дело — в один клик.</p>
          <div class="env-list">
            ${envs.map(it => {
              const checked = !!envMap[it.id];
              const isCustom = !DEFAULT_ENV_CHECKS.some(d => d.id === it.id);
              return `<div class="env-row">
                <label class="step env-step grow ${checked ? 'done' : ''}">
                  <input type="checkbox" data-act="env-check" data-id="${esc(it.id)}" data-date="${t}" ${checked ? 'checked' : ''}>
                  <span class="box" aria-hidden="true"></span>
                  <span class="step-t">${it.timing ? `<small class="env-time">${esc(it.timing)}</small>` : ''}${esc(it.text)}</span>
                </label>
                ${isCustom ? `<button class="icon-btn sm" data-act="env-del" data-id="${esc(it.id)}" aria-label="Удалить">${icon('trash')}</button>` : ''}
              </div>`;
            }).join('')}
          </div>
        </div>

        <div class="card">
          <div class="row gap">
            <h3 class="grow h-ic">${icon('target')} 3. Мои программы «Если — То»</h3>
            <button class="btn small primary" data-act="ifthen-new">${icon('plus', 'sm')} Добавить</button>
          </div>
          <p class="small muted">Метод Питера Гольвитцера: решение принимается заранее, чтобы в момент лени не спорить с мозгом.</p>
          <div class="ifthen-list">
            ${rules.map(r => {
              const done = !!itDone[r.id];
              return `<div class="ifthen-card ${done ? 'done' : ''}">
                <div class="ifthen-line"><span class="ifthen-b if">ЕСЛИ</span><span>${esc(r.trigger)}</span></div>
                <div class="ifthen-line"><span class="ifthen-b then">ТО</span><span>${esc(r.action)}</span></div>
                <div class="row gap wrap ifthen-acts">
                  <button class="btn small ${done ? 'primary' : ''}" data-act="ifthen-hit" data-id="${esc(r.id)}">${icon('check', 'sm')} ${done ? 'Сработало сегодня ✓' : 'Сработало!'}</button>
                  <button class="btn small" data-act="timer-start" data-min="2" data-area="${esc(tgt.area)}" data-label="${esc(r.trigger.slice(0, 40))}">${icon('bolt', 'sm')} 2 мин</button>
                  <span class="grow"></span>
                  <button class="icon-btn sm" data-act="ifthen-edit" data-id="${esc(r.id)}" aria-label="Изменить">${icon('edit')}</button>
                  <button class="icon-btn sm" data-act="ifthen-del" data-id="${esc(r.id)}" aria-label="Удалить">${icon('trash')}</button>
                </div>
              </div>`;
            }).join('') || '<p class="muted small">Добавь первое правило «Если — То».</p>'}
          </div>
        </div>

        <div class="card">
          <h3 class="h-ic">${icon('flame')} 4. Никогда не пропускай дважды</h3>
          <p class="small muted">Срыв на 1 день — норма, не ругай себя. На следующий день сделай хотя бы 1% — нажми «Минимум» и закрой 1 шаг.</p>
          <div class="chain7">
            ${days7.map(d => {
              const p = dayPlan(d);
              const ok = d < t ? dayOk(d) : dayCounts(d);
              const cls = d === t ? (ok ? 'ok today' : 'today') : p.off ? 'off' : ok ? (p.light ? 'ok min' : 'ok') : 'miss';
              return `<div class="c7-day ${cls}" title="${humanDate(d)}: ${pct(p.ratio)}"><span>${DOW_SHORT[parseD(d).getUTCDay()]}</span><b>${parseD(d).getUTCDate()}</b></div>`;
            }).join('')}
          </div>
          <div class="row gap wrap mt10">
            <button class="btn small ${plan.light ? 'primary' : ''}" data-act="light-day">${icon('auto', 'sm')} ${plan.light ? 'Режим «Минимум» включён ✓' : 'Включить «Минимум» (1%)'}</button>
            <button class="btn small" data-act="go-tab" data-t="today">К шагам дня →</button>
          </div>
        </div>

        <div class="card">
          <div class="row gap">
            <h3 class="grow h-ic">${icon('sparkles')} 5. Правило 3:1 (действие → чат)</h3>
            <span class="pill ${r31.balanced ? 'ok' : ''}">${r31.ratio}</span>
          </div>
          <p class="small muted">${r31.needFirst
            ? 'Прежде чем писать ИИ или строить новый план, сделай 1 маленькое физическое действие (галочка или 2-минутный таймер).'
            : r31.balanced
              ? 'Отличный баланс! Мозг связывает дофамин с реальным выполнением, а не с планированием.'
              : 'Добавь ещё 1–2 маленьких действия, чтобы опережать разговоры о целях в 3 раза.'}</p>
          <div class="r31-bar"><i style="width:${r31.pctFill}%"></i></div>
          <div class="row small muted r31-meta"><span>Микродействий сегодня: <b>${r31.actions}</b></span><span class="grow"></span><span>Сообщений ИИ: <b>${r31.talks}</b></span></div>
        </div>
      </div>
    </div>`;
}


// ---------- История ----------
const tzTime = iso => { try { return new Intl.DateTimeFormat('ru', { timeZone: 'Asia/Dushanbe', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)); } catch { return ''; } };
const tzDate = iso => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dushanbe' }).format(new Date(iso)); } catch { return ''; } };
const AI_ACTION_NAMES = { add_block: 'Добавил блок', update_block: 'Изменил блок', delete_block: 'Удалил блок', set_day_off: 'День отдыха', set_day_plan: 'Особое расписание', clear_day_override: 'Вернул распорядок',
  add_reminder: 'Напоминание', update_reminder: 'Изменил напоминание', delete_reminder: 'Удалил напоминание', set_tasks_for_day: 'Задачи на день', remember: 'Запомнил', forget: 'Забыл',
  write_journal: 'Дневник', add_mock_test: 'Пробник', add_university: 'Вуз', set_name: 'Имя', add_task: 'Новое дело', delete_task: 'Удалил дело',
  schedule_call: 'Звонок ИИ', call_now: 'Позвонил сейчас', request_push_permission: 'Запросил разрешение', update_call: 'Изменил звонок ИИ', delete_call: 'Отменил звонок ИИ', change_days: 'Изменил дни', mark_steps: 'Отметил шаги' };
function historyStart() {
  const ds = [...store.data.checks.filter(c => c.done).map(c => c.date), ...store.data.journal.map(j => j.date), ...store.data.change_log.map(c => tzDate(c.created_at))].filter(Boolean).sort();
  const f = firstDay();
  return ds[0] && ds[0] < f ? ds[0] : f;
}
function stepTextFor(date, key) {
  if (key.startsWith('mandala:')) return 'Мандала: ' + mandalaLabel(key.slice(8));
  const p = dayPlan(date);
  const all = [...p.all, ...(p.carried || [])];
  const s = all.find(x => x.key === key); if (s) return s.t;
  if (key.startsWith('carry:')) { const [, od, ...rest] = key.split(':'); const op = dayPlan(od); const o = op.all.find(x => x.key === rest.join(':')); return (o ? o.t : 'Перенесённое дело') + ` (с ${shortDay(od)})`; }
  return 'Шаг';
}
function dayStatus(d) {
  const p = dayPlan(d); const t = today();
  if (d === t) return ['today', 'Сегодня'];
  if (d > t) return ['future', 'Впереди'];
  if (p.off) return ['off', 'Отдых'];
  if (dayCounts(d)) return ['ok', p.light ? 'Засчитан · минимум' : 'Засчитан'];
  if (repairInfo(d).repaired) return ['rep', 'Отработан'];
  if (!p.total) return ['empty', 'Без плана'];
  return ['miss', 'Пропуск'];
}
function historyView() {
  const t = today(); const start = historyStart(); const f = ui.histFilter || 'all';
  const dayN = diffDays(t, start) + 1;
  const doneChecks = store.data.checks.filter(c => c.done);
  const hours = doneChecks.reduce((a, c) => a + (c.minutes || 0), 0) / 60;
  let okDays = 0, best = 0, run = 0;
  for (let d = start; d <= t; d = addDays(d, 1)) { const ok = d < t ? dayOk(d) : dayCounts(d); if (ok) { okDays++; run++; best = Math.max(best, run); } else if (d < t) run = 0; }
  const logs = store.data.change_log.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

  // Впереди: 7 дней и вехи
  const future = [];
  for (let i = 1; i <= 7; i++) {
    const d = addDays(t, i); const p = dayPlan(d);
    const main = p.items.filter(it => it.steps.length && !['rest', 'other'].includes(it.area) && it.block.kind !== 'catchup').slice(0, 3).map(it => it.title);
    const tasks = p.items.filter(it => it.block.task).map(it => it.title);
    future.push(`<div class="fut"><div class="fut-d"><b>${humanDate(d).split(',')[0]}</b><span class="small muted">${DOW_SHORT[parseD(d).getUTCDay()]}</span></div>
      <div class="grow small">${p.off ? `${icon('palm', 'sm')} День отдыха` : `${main.map(esc).join(' · ') || 'Свой распорядок'}${tasks.length ? `<div class="fut-task">${icon('plus', 'sm')} ${tasks.map(esc).join(', ')}</div>` : ''}${p.light ? '<div class="muted">режим минимума</div>' : ''}`}</div>
      <span class="pill">${p.total} шаг.</span></div>`);
  }
  const miles = isIelts() ? [['2027-01-10', 'Экзамен IELTS — цель 6.5'], ['2027-01-11', 'Старт: программирование и документы в вузы'], ['2027-02-01', 'Подача заявок с ранними дедлайнами']].filter(([d]) => d > t) : [];

  // Прошлое по дням
  const limit = ui.histDays || 14; const days = [];
  for (let d = t; d >= start && days.length < limit; d = addDays(d, -1)) days.push(d);
  const moreLeft = diffDays(days[days.length - 1] || t, start) > 0;
  const dayCards = days.map(d => {
    const p = dayPlan(d); const [cls, label] = dayStatus(d);
    const done = doneChecks.filter(c => c.date === d).sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)));
    const j = store.data.journal.find(x => x.date === d);
    const ai = logs.filter(l => l.source === 'ai' && tzDate(l.created_at) === d);
    const mine = logs.filter(l => l.source === 'user' && tzDate(l.created_at) === d);
    const showDone = f === 'all' || f === 'done', showAi = f === 'all' || f === 'ai', showMine = f === 'all' || f === 'user';
    if (d !== t && !((showDone && done.length) || (showAi && ai.length) || (showMine && mine.length) || (f === 'all' && (j || cls === 'miss' || cls === 'off')))) return '';
    const open = f !== 'all' || (ui.histOpen ? ui.histOpen.has(d) : d === t);
    return `<div class="hday ${cls}">
      <button class="hday-head" data-act="hist-day" data-d="${d}" aria-expanded="${open}">
        <div class="hday-date"><b>${humanDate(d).split(',')[0]}</b><span class="small muted">${DOW_SHORT[parseD(d).getUTCDay()]} · день ${diffDays(d, start) + 1}</span></div>
        <span class="hst ${cls}">${label}</span>
        <span class="hpbar"><i style="width:${Math.round(p.ratio * 100)}%"></i></span><b class="small">${pct(p.ratio)}</b>
        <span class="chev ${open ? 'open' : ''}">${icon('chevD')}</span></button>
      ${open ? `<div class="hday-body">
        ${showDone ? (done.length ? `<div class="hsec"><div class="hsec-t">${icon('check', 'sm')} Сделано: ${done.length}</div>${(ui.histAll?.has(d) ? done : done.slice(0, 8)).map(c => `<div class="hrow"><span class="htime">${tzTime(c.updated_at)}</span><span>${esc(stepTextFor(d, c.step_key))}</span></div>`).join('')}${done.length > 8 && !ui.histAll?.has(d) ? `<button class="link small" data-act="hist-all" data-d="${d}">Показать все ${done.length}</button>` : ''}</div>`
          : `<div class="hsec muted small">${d === t ? 'Сегодня пока ничего не отмечено — начни с 2 минут.' : 'Ничего не отмечено.'}</div>`) : ''}
        ${f === 'all' && j && (j.went_well || j.went_bad) ? `<div class="hsec"><div class="hsec-t">${icon('moon', 'sm')} Дневник</div>${j.went_well ? `<div class="hrow"><span class="htime">+</span><span>${esc(j.went_well)}</span></div>` : ''}${j.went_bad ? `<div class="hrow"><span class="htime">−</span><span>${esc(j.went_bad)}</span></div>` : ''}</div>` : ''}
        ${showAi && ai.length ? `<div class="hsec ai"><div class="hsec-t">${icon('sparkles', 'sm')} Помощник изменил</div>${ai.map(l => `<div class="hchg"><div class="hrow"><span class="htime">${tzTime(l.created_at)}</span><span><b>${esc(AI_ACTION_NAMES[l.action] || l.action)}:</b> ${esc(l.summary)}</span></div>
            ${l.reason ? `<div class="hwhy"><b>Почему:</b> ${esc(l.reason)}</div>` : ''}${l.request ? `<div class="hwhy muted">По просьбе: «${esc(l.request)}»</div>` : ''}${l.chat_id ? `<button class="link small" data-act="hist-chat" data-id="${l.chat_id}">Открыть чат</button>` : ''}</div>`).join('')}</div>` : ''}
        ${showMine && mine.length ? `<div class="hsec"><div class="hsec-t">${icon('edit', 'sm')} Ты изменил</div>${mine.map(l => `<div class="hrow"><span class="htime">${tzTime(l.created_at)}</span><span>${esc(l.summary)}</span></div>`).join('')}</div>` : ''}
      </div>` : ''}
    </div>`;
  }).join('');

  return `<div class="hist-grid"><div class="hist-side"><div class="card hist-top">
      <div class="row gap"><div class="hist-ic">${icon('calendar')}</div><div class="grow"><div class="small muted">Ты начал</div><b class="h-big">${humanDate(start)}</b></div><div class="center"><div class="big">${dayN}</div><div class="small muted">день пути</div></div></div>
      <div class="tiles mt10"><div class="tile"><div class="big">${okDays}</div><div class="muted small">дней засчитано</div></div><div class="tile"><div class="big">${doneChecks.length}</div><div class="muted small">шагов сделано</div></div>
      <div class="tile"><div class="big">${hours.toFixed(1)}</div><div class="muted small">часов</div></div><div class="tile"><div class="big fl">${icon('flame')} ${best}</div><div class="muted small">лучшая серия</div></div></div>
    </div>
    <div class="card"><h3 class="h-ic">${icon('chevR')} Впереди</h3>
      ${miles.map(([d, txt]) => `<div class="mile">${icon('star', 'sm')} <b>${humanDate(d).split(',')[0]}</b> — ${esc(txt)} <span class="small muted">через ${diffDays(d, t)} дн.</span></div>`).join('')}
      ${future.join('')}</div></div>
    <div class="hist-main"><div class="seg hist-filter">${[['all', 'Всё'], ['done', 'Сделано'], ['ai', 'Изменения ИИ'], ['user', 'Мои изменения']].map(([k, v]) => `<button class="${f === k ? 'on' : ''}" data-act="hist-filter" data-f="${k}">${v}</button>`).join('')}</div>
    <div class="hist-list">${dayCards || '<p class="muted center small">Здесь пока пусто.</p>'}</div>
    ${moreLeft ? `<button class="btn wide" data-act="hist-more">Показать ещё 14 дней</button>` : ''}</div></div>`;
}


// ---------- Достижения-значки ----------
const TIERS = [['bronze', 'Бронза'], ['silver', 'Серебро'], ['gold', 'Золото'], ['diamond', 'Бриллиант']];
const BADGES = [
  { id: 'streak', cat: 'Серия', icon: 'flame', title: 'Огонь серии', hint: 'Дней подряд без двух пропусков', tiers: [3, 7, 21, 50], v: s => s.bestStreak },
  { id: 'days', cat: 'Серия', icon: 'calendar', title: 'Дни в копилку', hint: 'Засчитанных дней всего', tiers: [5, 20, 50, 100], v: s => s.okDays },
  { id: 'steps', cat: 'Шаги', icon: 'check', title: 'Шаг за шагом', hint: 'Отмеченных шагов', tiers: [25, 100, 500, 1500], v: s => s.steps },
  { id: 'perfect', cat: 'Шаги', icon: 'star', title: 'Идеальный день', hint: 'Дней, закрытых на 100%', tiers: [1, 5, 15, 40], v: s => s.perfect },
  { id: 'essay', cat: 'IELTS', icon: 'edit', title: 'Писатель', hint: 'Написанных эссе', tiers: [1, 5, 15, 30], v: s => s.essays, ielts: true },
  { id: 'speak', cat: 'IELTS', icon: 'mic', title: 'Голос', hint: 'Тренировок Speaking', tiers: [3, 15, 40, 80], v: s => s.speaking, ielts: true },
  { id: 'listen', cat: 'IELTS', icon: 'bell', title: 'Чуткое ухо', hint: 'Секций Listening', tiers: [5, 20, 50, 100], v: s => s.listening, ielts: true },
  { id: 'read', cat: 'IELTS', icon: 'book', title: 'Читатель', hint: 'Текстов Reading', tiers: [5, 20, 50, 100], v: s => s.reading, ielts: true },
  { id: 'mock', cat: 'IELTS', icon: 'clipboard', title: 'Экзаменатор', hint: 'Пробных тестов', tiers: [1, 3, 6, 10], v: s => s.mocks, ielts: true },
  { id: 'band', cat: 'IELTS', icon: 'target', title: 'Цель 6.5', hint: 'Лучший общий балл пробника (×10)', tiers: [55, 60, 65, 70], v: s => Math.round(s.bestBand * 10), fmt: v => (v / 10).toFixed(1), ielts: true },
  { id: 'pomo', cat: 'Фокус', icon: 'timer', title: 'Помидорный мастер', hint: 'Помидорок 25/5', tiers: [5, 25, 75, 200], v: s => s.pomodoros },
  { id: 'early', cat: 'Фокус', icon: 'sunSmall', title: 'Ранняя пташка', hint: 'Дней с шагом до 8:00', tiers: [1, 7, 20, 50], v: s => s.earlyDays },
  { id: 'journal', cat: 'Привычки', icon: 'moon', title: 'Дневник', hint: 'Дней с записью в дневнике', tiers: [3, 10, 30, 60], v: s => s.journal },
  { id: 'sport', cat: 'Привычки', icon: 'flame', title: 'Сильное тело', hint: 'Выполненных шагов спорта', tiers: [5, 25, 60, 120], v: s => s.sport },
  { id: 'books', cat: 'Привычки', icon: 'book', title: 'Книжный червь', hint: 'Шагов чтения книг', tiers: [5, 20, 50, 100], v: s => s.books },
  { id: 'phoenix', cat: 'Восстановление', icon: 'refresh', title: 'Феникс', hint: 'Отработанных пропусков', tiers: [1, 3, 7, 15], v: s => s.repaired },
  { id: 'comeback', cat: 'Восстановление', icon: 'play', title: 'Возвращение', hint: 'Возвращений после двух пропусков', tiers: [1, 2, 4, 8], v: s => s.comebacks },
  { id: 'small', cat: 'Восстановление', icon: 'auto', title: 'Маленький шаг', hint: 'Засчитанных дней в режиме минимума', tiers: [1, 3, 7, 15], v: s => s.lightDone },
  { id: 'dirs', cat: 'Мандала', icon: 'target', title: 'Все направления', hint: 'Направлений мандалы, где есть отметки', tiers: [2, 4, 6, 8], v: s => s.dirs },
  { id: 'cells', cat: 'Мандала', icon: 'star', title: 'Мастер мандалы', hint: 'Клеток мандалы с отметками (из 64)', tiers: [8, 24, 40, 64], v: s => s.cells },
  { id: 'tasks', cat: 'Дела', icon: 'plus', title: 'Делатель', hint: 'Выполненных дополнительных дел', tiers: [1, 5, 15, 40], v: s => s.tasks },
  { id: 'ai', cat: 'Дела', icon: 'sparkles', title: 'В команде с ИИ', hint: 'Изменений через помощника', tiers: [1, 5, 15, 30], v: s => s.aiChanges },
];
let badgeCache = null;
store.onChange(() => { badgeCache = null; });
function badgeStats() {
  if (badgeCache) return badgeCache;
  const t = today(); const start = historyStart();
  const done = store.data.checks.filter(c => c.done);
  const s = { steps: done.filter(c => !c.step_key.startsWith('mandala:')).length, okDays: 0, bestStreak: 0, perfect: 0, repaired: 0, comebacks: 0, lightDone: 0 };
  let run = 0, misses = 0;
  for (let d = start; d <= t; d = addDays(d, 1)) {
    const p = dayPlan(d); const ok = d < t ? dayOk(d) : dayCounts(d);
    if (dayCounts(d)) { s.okDays++; if (p.light) s.lightDone++; if (misses >= 2) s.comebacks++; }
    if (p.total && p.done === p.total && !p.off) s.perfect++;
    if (d < t && !dayCounts(d) && repairInfo(d).repaired) s.repaired++;
    if (ok) { run++; misses = 0; s.bestStreak = Math.max(s.bestStreak, run); } else if (d < t) { misses++; if (misses >= 2) run = 0; }
  }
  const m = id => done.filter(c => c.mandala === id).length;
  s.essays = m('W1'); s.speaking = m('S1') + m('S2') + m('S3'); s.listening = m('L1') + m('L8'); s.reading = m('R1') + m('R7');
  s.mocks = store.data.mock_tests.length;
  s.bestBand = Math.max(0, ...store.data.mock_tests.map(x => Number(overall(x)) || 0));
  s.pomodoros = store.data.pomodoros.length;
  s.earlyDays = new Set(done.filter(c => c.updated_at && c.date === tzDate(c.updated_at) && Number(tzTime(c.updated_at).slice(0, 2)) < 8).map(c => c.date)).size;
  s.journal = store.data.journal.filter(j => (j.went_well || '').trim() || (j.went_bad || '').trim()).length;
  s.sport = done.filter(c => c.area === 'sport').length; s.books = done.filter(c => c.area === 'books').length;
  const cnt = mandalaCounts(); s.cells = Object.keys(cnt).filter(k => cnt[k] > 0).length; s.dirs = new Set(Object.keys(cnt).filter(k => cnt[k] > 0).map(k => k[0])).size;
  s.tasks = done.filter(c => c.step_key.startsWith('task-')).length;
  s.aiChanges = store.data.change_log.filter(c => c.source === 'ai').length;
  return (badgeCache = s);
}
function badgeList() {
  const st = badgeStats();
  return BADGES.filter(b => !b.ielts || isIelts()).map(b => {
    const v = b.v(st); const level = b.tiers.filter(x => v >= x).length; const next = b.tiers[level];
    const prev = level ? b.tiers[level - 1] : 0;
    return { ...b, value: v, level, next, prog: next ? Math.max(0, Math.min(1, (v - prev) / (next - prev))) : 1 };
  });
}
const fmtV = (b, v) => (b.fmt ? b.fmt(v) : v);
function medal(b, level, size = '') {
  const tier = level ? TIERS[level - 1][0] : 'locked';
  return `<span class="medal ${tier} ${size}"><span class="medal-in">${icon(b.icon)}</span>${level ? `<i class="medal-lv">${'★'.repeat(level)}</i>` : ''}</span>`;
}
function badgesView() {
  const list = badgeList(); const got = list.reduce((a, b) => a + b.level, 0); const max = list.length * 4;
  const near = list.filter(b => b.next).sort((a, b) => b.prog - a.prog)[0];
  const cats = [...new Set(list.map(b => b.cat))];
  return `<div class="card badges-top full-span">
      <div class="row gap"><div class="bt-ring" style="--p:${got / max}"><span>${got}</span></div>
      <div class="grow"><b>Уровней открыто: ${got} из ${max}</b><div class="small muted">${list.filter(b => b.level).length} из ${list.length} значков. Каждый значок — 4 уровня: бронза, серебро, золото, бриллиант.</div></div></div>
      ${near ? `<div class="bt-near">${medal(near, near.level, 'sm')}<div class="grow"><div class="small muted">Ближе всего</div><b>${esc(near.title)} — ${TIERS[near.level][1].toLowerCase()}</b>
        <div class="bprog"><i style="width:${Math.round(near.prog * 100)}%"></i></div><div class="small muted">${esc(near.hint)}: ${fmtV(near, near.value)} / ${fmtV(near, near.next)}</div></div></div>` : ''}
    </div>
    <div class="desk-grid">${cats.map(c => `<div class="card"><h3>${esc(c)}</h3><div class="bgrid">${list.filter(b => b.cat === c).map(b => `
      <button class="badge ${b.level ? 'got' : 'locked'}" data-act="badge" data-id="${b.id}">
        ${medal(b, b.level)}
        <b>${esc(b.title)}</b>
        <span class="small muted">${b.level ? TIERS[b.level - 1][1] : 'Не открыт'}</span>
        ${b.next ? `<span class="bprog"><i style="width:${Math.round(b.prog * 100)}%"></i></span><span class="tiny muted">${fmtV(b, b.value)} / ${fmtV(b, b.next)}</span>` : '<span class="tiny max">Максимум 💎</span>'}
      </button>`).join('')}</div></div>`).join('')}</div>`;
}
// открытие новых уровней: праздник один раз, значок остаётся навсегда
let badgeTimer = null;
function checkBadges() {
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => {
    if (!store.user || !store.loaded) return;
    const st = { ...(profile().settings || {}) }; const saved = { ...(st.badges || {}) };
    const first = !st.badges; let changed = false; const fresh = [];
    for (const b of badgeList()) {
      const was = saved[b.id]?.l || 0;
      if (b.level > was) { saved[b.id] = { l: b.level, d: today() }; changed = true; if (!first) fresh.push(b); }
    }
    if (!changed) return;
    save('profiles', { ...profile(), id: store.user.id, settings: { ...st, badges: saved } });
    fresh.sort((a, b) => b.level - a.level).slice(0, 2).forEach(b => queueLetter({ badge: b }));
  }, 1500);
}
store.onChange(() => { if (store.user) checkBadges(); });

// ---------- Недельный отчёт ----------
const rep = { cache: {}, loading: null, checked: new Set() };
function weekStatsText(ws) {
  const t = today(); const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i)).filter(d => d <= t);
  const lines = [];
  let sum = 0;
  for (const d of days) {
    const p = dayPlan(d); const [, label] = dayStatus(d); sum += p.ratio;
    lines.push(`${d} ${DOW_SHORT[parseD(d).getUTCDay()]}: ${label}, ${pct(p.ratio)} (${p.done}/${p.total})${p.light ? ', режим минимума' : ''}${p.off ? ', отдых' : ''}`);
  }
  const done = store.data.checks.filter(c => c.done && c.date >= ws && c.date <= addDays(ws, 6));
  const hours = {}; done.forEach(c => { hours[c.area || 'other'] = (hours[c.area || 'other'] || 0) + (c.minutes || 0); });
  const mocks = store.data.mock_tests.filter(m => m.date >= ws && m.date <= addDays(ws, 6));
  const js = store.data.journal.filter(j => j.date >= ws && j.date <= addDays(ws, 6) && (j.went_well || j.went_bad));
  const rv = store.data.weekly_reviews.find(r => r.week_start === ws);
  const newBadges = Object.entries(profile().settings?.badges || {}).filter(([, v]) => v.d >= ws && v.d <= addDays(ws, 6)).map(([k, v]) => `${BADGES.find(b => b.id === k)?.title || k} (${TIERS[v.l - 1]?.[1]})`);
  return [`Неделя с ${ws}${days.length < 7 ? ` (идёт, прошло дней: ${days.length})` : ''}. Средний процент: ${pct(days.length ? sum / days.length : 0)}.`, 'По дням:', ...lines,
    `Часы по направлениям: ${Object.entries(hours).map(([k, v]) => `${AREAS[k]?.name || k} ${(v / 60).toFixed(1)} ч`).join(', ') || 'нет'}.`,
    `Шагов отмечено: ${done.length}. Помидорок: ${store.data.pomodoros.filter(p => p.date >= ws && p.date <= addDays(ws, 6)).length}.`,
    mocks.length ? `Пробники: ${mocks.map(m => `${m.date} L${m.listening ?? '–'} R${m.reading ?? '–'} W${m.writing ?? '–'} S${m.speaking ?? '–'} = ${overall(m) ?? '–'}`).join('; ')}.` : 'Пробников не было.',
    js.length ? `Дневник: ${js.map(j => `${j.date}: «+ ${(j.went_well || '').slice(0, 120)}» «− ${(j.went_bad || '').slice(0, 120)}»`).join(' | ')}` : 'Дневник не заполнялся.',
    rv ? `Обзор недели от пользователя: мешало — «${rv.obstacles || ''}», хочет изменить — «${rv.changes || ''}».` : '',
    newBadges.length ? `Новые значки: ${newBadges.join(', ')}.` : '', `Текущая серия: ${streakInfo().streak}.`].filter(Boolean).join('\n');
}
function localReport(ws) {
  const t = today(); const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i)).filter(d => d <= t);
  const ps = days.map(d => [d, dayPlan(d)]); const avg = ps.reduce((a, [, p]) => a + p.ratio, 0) / (ps.length || 1);
  const best = ps.slice().sort((a, b) => b[1].ratio - a[1].ratio)[0]; const ok = days.filter(d => dayCounts(d)).length;
  return { score: Math.round(avg * 10), title: 'Итоги недели', ai: false,
    summary: `Засчитано дней: ${ok} из ${days.length}, средний процент ${pct(avg)}. ${avg >= .6 ? 'Хороший темп — держи ритм.' : 'Неделя была непростой — это нормально, главное вернуться.'}`,
    wins: best && best[1].ratio > 0 ? [`Лучший день — ${humanDate(best[0]).split(',')[0]}: ${pct(best[1].ratio)}`] : [], struggles: avg < .5 ? ['Много пропущенных шагов'] : [],
    insights: [], next: ['Начинай каждый день с правила 2 минут', 'Убирай телефон в другую комнату (+20 сек трения)', 'Никогда не пропускай два дня подряд'], focus: 'Ритм', message: 'ИИ сейчас недоступен — это краткий отчёт по твоим цифрам.' };
}
async function loadReport(ws, force) {
  rep.loading = ws; render();
  let r = null;
  if (!force) { const x = await sb.from('ai_reports').select('data').eq('week_start', ws).maybeSingle(); if (x.data?.data?.summary) r = x.data.data; }
  if (!r) { const res = await aiCall({ action: 'weekly', week: ws, stats: weekStatsText(ws), force: !!force }); r = res.report || null;
    if (!r) { rep.cache[ws] = { ...localReport(ws), err: res.error }; rep.loading = null; render(); return; } }
  rep.cache[ws] = r; rep.loading = null; render();
}
function reportView() {
  const t = today(); const cur = mondayOf(t); const ws = ui.repWeek || (parseD(t).getUTCDay() === 1 && dayPlan(addDays(t, -1)).total ? addDays(cur, -7) : cur);
  const weeks = Array.from({ length: 6 }, (_, i) => addDays(cur, -7 * i)).filter(w => addDays(w, 6) >= historyStart());
  const r = rep.cache[ws];
  if (!r && rep.loading !== ws && navigator.onLine && !rep.checked.has(ws)) { rep.checked.add(ws); setTimeout(() => { if (!rep.cache[ws] && rep.loading !== ws) sb.from('ai_reports').select('data').eq('week_start', ws).maybeSingle().then(x => { if (x.data?.data) { rep.cache[ws] = x.data.data; render(); } }); }, 0); }
  const sunday = addDays(ws, 6);
  const wk = `<div class="rep-weeks full-span">${weeks.map(w => `<button class="chip ${w === ws ? 'on' : ''}" data-act="rep-week" data-w="${w}">${w === cur ? 'Эта неделя' : `${shortDay(w)} – ${shortDay(addDays(w, 6))}`}</button>`).join('')}</div>`;
  if (rep.loading === ws) return wk + `<div class="card center rep-loading full-span"><div class="ai-big">${icon('sparkles')}</div><b>Помощник анализирует неделю…</b><p class="small muted">Смотрю на дни, часы, пропуски, дневник и пробники.</p><div class="typing"><i></i><i></i><i></i></div></div>`;
  if (!r) return wk + `<div class="card center full-span"><div class="ai-big">${icon('clipboard')}</div><h3>Отчёт за неделю ${shortDay(ws)} – ${shortDay(sunday)}</h3>
    <p class="small muted">Помощник посмотрит, как прошла неделя: победы, что мешало, закономерности и 3 конкретных шага на следующую неделю.${ws === cur ? ' Неделя ещё идёт — отчёт будет по прошедшим дням.' : ''}</p>
    <button class="btn primary" data-act="rep-make" data-w="${ws}">${icon('sparkles')} Сформировать отчёт</button></div>`;
  const li = (arr, ic, cls) => arr?.length ? arr.map(x => `<li class="${cls}">${icon(ic, 'sm')}<span>${esc(x)}</span></li>`).join('') : '';
  return wk + `<div class="desk-cols"><div class="desk-col">
      <div class="card rep-head">
        <div class="row gap"><div class="rep-score" style="--p:${(r.score || 0) / 10}"><span>${r.score ?? '–'}<small>/10</small></span></div>
        <div class="grow"><div class="small muted">Неделя ${shortDay(ws)} – ${shortDay(sunday)}</div><h2>${esc(r.title)}</h2>${r.focus ? `<span class="pill focus">${icon('target', 'sm')} Фокус: ${esc(r.focus)}</span>` : ''}</div></div>
        <p class="rep-sum">${esc(r.summary)}</p>
        ${r.err ? `<p class="small muted">⚠︎ ИИ сейчас недоступен — показан краткий отчёт по цифрам. Попробуй «Обновить» позже.</p>` : ''}
      </div>
      ${r.message ? `<div class="card rep-msg"><p>${esc(r.message)}</p><div class="l-sign">— твой помощник ✨${r.model ? ` · ${esc(modelName(r.model))}` : ''}</div></div>` : ''}
      <button class="btn wide" data-act="rep-make" data-w="${ws}" data-force="1">${icon('refresh')} Обновить отчёт</button>
    </div><div class="desk-col">
      ${r.wins?.length ? `<div class="card"><h3 class="h-ic">${icon('star')} Победы</h3><ul class="rep-list">${li(r.wins, 'check', 'win')}</ul></div>` : ''}
      ${r.struggles?.length ? `<div class="card"><h3 class="h-ic">${icon('auto')} Что мешало</h3><ul class="rep-list">${li(r.struggles, 'chevR', 'str')}</ul></div>` : ''}
      ${r.insights?.length ? `<div class="card"><h3 class="h-ic">${icon('brain')} Наблюдения</h3><ul class="rep-list">${li(r.insights, 'sparkles', 'ins')}</ul></div>` : ''}
      ${r.next?.length ? `<div class="card rep-next"><h3 class="h-ic">${icon('target')} 3 шага на следующую неделю</h3><ol class="rep-steps">${r.next.map(x => `<li>${esc(x)}</li>`).join('')}</ol>
        <button class="btn primary wide" data-act="rep-take" data-w="${ws}">${icon('plus')} Взять в «3 задачи» на понедельник</button></div>` : ''}
    </div></div>`;
}
// воскресенье вечером (или понедельник) — письмо «отчёт готов»
async function checkWeekly() {
  if (!store.user || !navigator.onLine) return;
  const now = nowInTZ(); const wd = parseD(now.date).getUTCDay();
  let ws = null;
  if (wd === 0 && now.minutes >= 18 * 60) ws = mondayOf(now.date); else if (wd === 1) ws = addDays(mondayOf(now.date), -7);
  if (!ws || addDays(ws, 6) < historyStart()) return;
  const k = `myday:weekly:${store.user.id}:${ws}`; if (lsGet(k, false)) return; lsSet(k, true);
  const res = await aiCall({ action: 'weekly', week: ws, stats: weekStatsText(ws) });
  if (res.report) { rep.cache[ws] = res.report; queueLetter({ title: 'Твой отчёт за неделю готов 📊', sub: `${shortDay(ws)} – ${shortDay(addDays(ws, 6))} · оценка ${res.report.score}/10`, text: `${res.report.summary}\n\nОткрой «Прогресс → Отчёт»: там победы, наблюдения и 3 шага на следующую неделю.`, icon: 'clipboard' }); }
}

// ---------- Вузы ----------
const CAT = { dream: 'Мечта', real: 'Реально', safe: 'Надёжно' };
const STATUS = { not_started: 'Не начато', collecting: 'Собираю документы', submitted: 'Подано', answer: 'Есть ответ' };
function unisView() {
  const t = today();
  const list = store.data.universities.filter(u => ui.uniFilter === 'all' || u.category === ui.uniFilter).sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999'));
  const counts = Object.fromEntries(Object.keys(CAT).map(k => [k, store.data.universities.filter(u => u.category === k).length]));
  return `<header class="top"><div class="row"><h1 class="grow">Университеты</h1><button class="btn small primary" data-act="uni-new">${icon('plus')} Добавить</button></div>${planSeg('unis')}</header>
    <p class="muted small">Цель: 5–8 заявок — 2 «мечта», 3–4 «реально», 2 «надёжно». Подходит, если закрывает главные три: CS, бесплатно, на английском.</p>
    <div class="seg">${[['all', 'Все'], ...Object.entries(CAT)].map(([k, v]) => `<button class="${ui.uniFilter === k ? 'on' : ''}" data-act="uni-filter" data-f="${k}">${v}${k !== 'all' ? ` ${counts[k]}` : ''}</button>`).join('')}</div>
    ${list.map(u => { const left = u.deadline ? diffDays(u.deadline, t) : null;
    return `<button class="card uni" data-act="uni-edit" data-id="${u.id}">
      <div class="row"><b class="grow">${esc(u.name)}</b><span class="pill cat-${u.category}">${icon('star', 'sm')} ${CAT[u.category] || ''}</span></div>
      <div class="muted small">${esc([u.country, u.scholarship].filter(Boolean).join(' · '))}</div>
      <div class="row gap small"><span class="pill st-${u.docs_status}">${STATUS[u.docs_status] || ''}</span>${u.deadline ? `<span class="${left !== null && left < 14 && left >= 0 ? 'hot' : 'muted'}">дедлайн ${humanDate(u.deadline).split(',')[0]}${left >= 0 ? ` · ${left} дн.` : ' · прошёл'}</span>` : '<span class="muted">дедлайн не указан</span>'}</div>
    </button>`; }).join('') || '<div class="card"><p class="muted">Пока пусто. Добавь первые вузы в субботу, в блоке «Вузы и гранты».</p></div>'}
    <div class="card"><h3>Где искать бесплатное обучение</h3><ul class="small">
      <li><b>Государственные стипендии:</b> Stipendium Hungaricum (Венгрия), Türkiye Bursları (Турция), GKS (Корея), CSC (Китай), квота правительства России (education-in-russia.com).</li>
      <li><b>Бесплатные государственные вузы:</b> Германия, Чехия (на чешском), Норвегия.</li>
      <li><b>Стипендии вузов:</b> раздел «Scholarships for international students» на сайте вуза.</li>
      <li><b>Поиск:</b> bachelorsportal.com (Computer Science + стоимость), стипендия Президента Таджикистана.</li>
      <li>Дедлайны всегда проверяй на официальном сайте — они меняются каждый год.</li></ul></div>`;
}

function uniForm(u = {}) {
  const inp = (n, l, type = 'text') => `<label>${l}<input type="${type}" name="${n}" value="${esc(u[n])}"></label>`;
  const ta = (n, l) => `<label>${l}<textarea name="${n}" rows="2">${esc(u[n])}</textarea></label>`;
  return `${inp('name', 'Вуз или стипендия *')}${inp('country', 'Страна')}${inp('scholarship', 'Стипендия / программа')}
    <div class="row gap"><label class="grow">Категория<select name="category">${Object.entries(CAT).map(([k, v]) => `<option value="${k}" ${u.category === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label class="grow">Дедлайн<input type="date" name="deadline" value="${esc(u.deadline)}"></label></div>
    <label>Статус документов<select name="docs_status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${u.docs_status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <h4>Что требует вуз</h4>${inp('req_language', 'Язык (минимальный IELTS)')}${inp('req_grades', 'Оценки, SAT, вступительный тест')}${inp('req_money', 'Нужно ли доказывать деньги')}${ta('req_docs', 'Документы (письмо, рекомендации, олимпиады)')}
    <h4>Что важно мне</h4>${inp('my_cs', 'Сильная программа CS? На английском?')}${inp('my_money', 'Учёба 0, жильё, подработка')}${ta('my_life', 'Жизнь: климат, наши студенты, халяльная еда, безопасность')}${inp('my_future', 'Стажировки в IT, работа после учёбы')}
    ${ta('notes', 'Заметки и ссылки')}`;
}

// ---------- Настройки ----------
function settingsView() {
  if (ui.settingsSub === 'users' && isOwner()) return usersAdminView();
  const p = profile(); const theme = lsGet('myday:theme', 'system');
  const dts = { weekday: 'Будни', saturday: 'Суббота', sunday: 'Воскресенье' };
  const blocks = store.data.schedule_blocks.filter(b => b.day_type === ui.dayTypeEdit && !b.deleted).sort((a, b) => a.start_time.localeCompare(b.start_time));
  const calls = (store.data.ai_calls || []).slice().sort((a, b) => a.time.localeCompare(b.time));
  const iosNeedsInstall = isIOS() && !isStandalone();
  return `<header class="top"><h1>Настройки</h1></header>
    <div class="desk-cols"><div class="desk-col">
      <div class="card"><form id="profile-form" class="form"><label>Name<input name="name" value="${esc(p.name)}" placeholder="Name" autocomplete="nickname"></label><button class="btn small" type="submit">Сохранить</button></form>
        <div class="muted small">Аккаунт: ${esc(store.user.email)}</div></div>
      ${isOwner() ? `<button class="card nav-card" data-act="settings-users">
        <div class="row gap">
          <span class="nav-card-ic">${icon('users')}</span>
          <div class="grow">
            <b>Пользователи</b>
            <div class="small muted">Пользователи Gemini и их лимиты (∞, тысячи, сотни, десятки)</div>
          </div>
          ${icon('chevR', 'sm')}
        </div>
      </button>` : ''}
      <div class="card"><h3 class="h-ic">${icon('sparkles')} Помощник и учителя ИИ</h3>
        <div class="small muted">Активный учитель: <b style="color:var(--text)">${esc(activeTeacher().name)}</b> (${esc(activeTeacher().badge)})</div>
        <label class="small muted mt6" style="display:block" for="settings-model">Модель Gemini (если она занята — автоматически ответит другая)</label>
        <select id="settings-model" class="mt6">${['auto', ...((ai.status?.models) || Object.keys(MODEL_NAMES).filter(k => k !== 'auto'))].map(m => `<option value="${m}" ${m === ai.model ? 'selected' : ''}>${esc(modelName(m))}</option>`).join('')}</select>
        <div class="row gap wrap mt10"><button class="btn small primary" data-act="go-ai" data-v="settings">${icon('sliders', 'sm')} 7 учителей и настройки ИИ</button><button class="btn small" data-act="go-ai" data-v="chat">${icon('sparkles', 'sm')} Чат</button><button class="btn small" data-act="go-ai" data-v="chats">${icon('chats', 'sm')} Чаты</button><button class="btn small" data-act="go-ai" data-v="memory">${icon('brain', 'sm')} Память</button></div>
      </div>
      <div class="card"><div class="row"><h3 class="grow h-ic">${icon('phoneCall')} Звонки и уведомления ИИ</h3><button class="btn small primary" data-act="call-new">${icon('plus')} Звонок</button></div>
        <p class="small muted">Попроси помощника в чате: «Позвони мне в 18:00 и предупреди о делах» — в нужное время придёт уведомление (даже если приложение закрыто), зазвонит экран звонка и ИИ голосом всё расскажет.</p>
        <div class="push-status ${pushState.subscribed ? 'on' : ''}">
          <span class="grow small">${pushState.subscribed
            ? '<b>✓ Уведомления на этом устройстве включены</b><br><span class="muted">Звонки ИИ и напоминания придут даже при закрытом приложении.</span>'
            : iosNeedsInstall
              ? '<b>На iPhone сначала установи приложение</b><br><span class="muted">Safari → «Поделиться» → «На экран Домой», затем включи здесь уведомления.</span>'
              : !pushState.supported
                ? '<b>Браузер не поддерживает фоновые push</b><br><span class="muted">Звонки сработают, пока приложение открыто.</span>'
                : notifPerm() === 'denied'
                  ? '<b>Уведомления заблокированы браузером</b><br><span class="muted">Нажми кнопку ниже — покажу, как быстро разрешить их в 2 клика.</span>'
                  : '<b>Фоновые уведомления выключены</b><br><span class="muted">Включи, чтобы ИИ дозванивался даже когда приложение закрыто.</span>'}</span>
        </div>
        <div class="row gap wrap">
          ${iosNeedsInstall
            ? `<button class="btn small primary" data-act="push-enable">${icon('bell')} Как включить на iPhone</button>`
            : pushState.supported ? (pushState.subscribed
              ? `<button class="btn small" data-act="push-test" ${pushState.busy ? 'disabled' : ''}>${icon('bell')} Тест push</button><button class="btn small" data-act="push-disable" ${pushState.busy ? 'disabled' : ''}>Отключить push</button>`
              : `<button class="btn small primary" data-act="push-enable" ${pushState.busy ? 'disabled' : ''}>${icon('bell')} ${notifPerm() === 'denied' ? 'Разблокировать уведомления' : 'Включить уведомления'}</button>`) : ''}
          <button class="btn small" data-act="call-test">${icon('phoneCall')} Проверить звонок</button>
        </div>
        <label class="small muted mt10" for="settings-call-voice" style="display:block">Голос ИИ при звонке (живой нейросетевой)</label>
        <select id="settings-call-voice" class="mt6">${callVoices().map(([id, label]) => `<option value="${id}" ${id === getCallVoice() ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>
        ${calls.length ? `<div class="mt10">${calls.map(c => `<div class="call-row ${c.active === false ? 'off' : ''}" data-act="call-edit" data-id="${c.id}" role="button" tabindex="0">
          <span class="mono">${esc(c.time)}</span>
          <div class="grow"><b>${c.kind === 'notify' ? '🔔 ' : '📞 '}${esc(c.title)}</b>
            <div class="call-row-msg">${esc(c.message)}</div>
            <div class="muted small">${esc(repeatLabel(c))}${c.active === false ? ' · выкл' : ''}</div>
          </div>
          <button type="button" class="call-play-btn" data-act="call-now" data-id="${c.id}" aria-label="Проверить сейчас" title="Проверить сейчас">${icon('play', 'sm')}</button>
        </div>`).join('')}</div>` : '<p class="muted small mt10">Запланированных звонков пока нет. Попроси Gemini в чате или нажми «+ Звонок».</p>'}
      </div>
      <div class="card"><h3 class="h-ic">${icon('mail')} Мотивационные письма</h3>
        <p class="small muted">Каждое утро и к началу каждого блока — письмо от помощника (пишет ИИ, один раз в день). За каждый выполненный шаг — маленький конверт с похвалой.</p>
        <div class="row gap wrap">${[['morning', 'Утром'], ['blocks', 'К началу блока'], ['steps', 'За каждый шаг']].map(([k, v]) => `<label class="chk"><input type="checkbox" data-pref="${k}" ${lettersPrefs()[k] ? 'checked' : ''}> ${v}</label>`).join('')}</div>
      </div>
    </div><div class="desk-col">
      <div class="card"><h3>Тема</h3><div class="seg">${[['light', 'sunSmall', 'Светлая'], ['dark', 'moon', 'Тёмная'], ['system', 'auto', 'Авто']].map(([k, ic, v]) => `<button class="${theme === k ? 'on' : ''}" data-act="theme" data-t="${k}">${icon(ic, 'sm')} ${v}</button>`).join('')}</div></div>
      <div class="card"><div class="row"><h3 class="grow">Мой распорядок</h3><button class="btn small primary" data-act="block-new">${icon('plus')} Блок</button></div>
        <div class="seg">${Object.entries(dts).map(([k, v]) => `<button class="${ui.dayTypeEdit === k ? 'on' : ''}" data-act="dt-edit" data-dt="${k}">${v}</button>`).join('')}</div>
        ${blocks.map(b => `<button class="sched-row" data-act="block-edit" data-id="${b.id}" style="--ac:${AREAS[b.area]?.color || 'var(--c-rest)'}"><span class="mono">${b.start_time}–${b.end_time}</span><span class="grow">${esc(b.title)}</span><span class="muted small">${esc(isIelts() ? (KINDS[b.kind] || (b.kind?.startsWith('skill:') ? 'Навык' : '')) : (b.kind?.startsWith('skill:') ? 'Навык' : `${(b.steps_text || '').split('\n').filter(Boolean).length} шаг.`))}</span></button>`).join('') || '<p class="muted small">Нет блоков.</p>'}
        ${isIelts() ? '<button class="link small" data-act="schedule-reset">Вернуть распорядок по умолчанию</button>' : ''}
      </div>
      <div class="card"><div class="row"><h3 class="grow h-ic">${icon('bell')} Напоминания</h3><button class="btn small primary" data-act="rem-new">${icon('plus')} Добавить</button></div>
        ${store.data.reminders.slice().sort((a, b) => a.time.localeCompare(b.time)).map(r => `<button class="sched-row" data-act="rem-edit" data-id="${r.id}" style="--ac:var(--accent)"><span class="mono">${esc(r.time)}</span><span class="grow">${esc(r.title)}</span><span class="muted small">${esc(repeatLabel(r))}</span></button>`).join('') || '<p class="muted small">Пока нет. Добавь, например: «07:00 Выпить воду» каждый день.</p>'}
        <p class="muted small">${pushState.subscribed ? 'Напоминания придут по push-уведомлению даже при закрытом приложении.' : 'Включи уведомления выше, чтобы напоминания приходили даже при закрытом приложении, или добавь их в календарь телефона.'}</p>
        ${'Notification' in window && Notification.permission !== 'granted' ? `<button class="btn small" data-act="notif-allow">${icon('bell')} Разрешить уведомления</button>` : ''}
      </div>
      <div class="card"><h3>Данные</h3>
        <p class="small">Всё хранится в Supabase и доступно с любого телефона после входа. ${syncBadge()}</p>
        <div class="row gap wrap"><button class="btn small" data-act="sync-now">${icon('refresh')} Синхронизировать</button><button class="btn small" data-act="export">${icon('download')} Экспорт JSON</button><label class="btn small">${icon('upload')} Импорт JSON<input type="file" accept="application/json,.json" id="import-file" hidden></label></div>
      </div>
      <div class="card"><h3>Установить на телефон</h3>
        <p class="small"><b>Android (Chrome):</b> меню ⋮ → «Добавить на главный экран».<br><b>iPhone (Safari):</b> кнопка «Поделиться» → «На экран Домой».</p>
        ${isStandalone() ? '<p class="small">✓ Приложение уже установлено.</p>' : `<button class="btn small primary" data-act="install">${icon('phone')} Установить приложение</button>`}</div>
      <button class="btn wide danger" data-act="logout">${icon('logout')} Выйти из аккаунта</button>
    </div></div>
    <p class="muted small center pad full-span">Мой день · v${window.APP_VERSION || ''}</p>`;
}

// ---------- Пользователи Gemini и управление лимитами (только владелец) ----------
function userLimitBadge(u) {
  if (u.owner) return '<span class="pill ok">Владелец · ∞</span>';
  if (u.unlimited) return '<span class="pill ok">∞ Безлимит</span>';
  if (u.effective_limit === 0) return '<span class="pill bad">0 / день · отключён</span>';
  if (u.is_default) return `<span class="pill">${fmtNum(u.effective_limit)} / день · стандарт</span>`;
  return `<span class="pill acc">${fmtNum(u.effective_limit)} / день</span>`;
}
function renderAdminUsersList() {
  if (adminUsers.loading && !adminUsers.loaded) return '<div class="card center"><p class="muted small">Загружаю список пользователей…</p></div>';
  if (adminUsers.error) return `<div class="card center"><p class="small">${esc(adminUsers.error)}</p><button class="btn small" data-act="admin-users-reload">Повторить</button></div>`;
  const q = adminUsers.q.trim().toLowerCase();
  const rows = adminUsers.list.filter(u => {
    if (adminUsers.filter === 'gemini' && !u.used_gemini) return false;
    if (q && !(u.email.toLowerCase().includes(q) || (u.name || '').toLowerCase().includes(q) || (u.note || '').toLowerCase().includes(q))) return false;
    return true;
  });
  if (!rows.length) return `<div class="card center"><p class="muted small">${adminUsers.filter === 'gemini' ? 'Пока никто из отфильтрованных не пользовался Gemini.' : 'Пользователи не найдены.'}</p></div>`;
  return rows.map(u => {
    const ini = (u.name || u.email || '?').trim().charAt(0).toUpperCase();
    const ratio = !u.unlimited && u.effective_limit > 0 ? Math.min(1, u.used_today / u.effective_limit) : 0;
    const full = !u.unlimited && u.effective_limit !== null && u.used_today >= u.effective_limit;
    const limText = u.unlimited ? `${fmtNum(u.used_today)} / ∞` : `${fmtNum(u.used_today)} / ${fmtNum(u.effective_limit)}`;
    return `<div class="card user-card">
      <div class="user-head">
        <div class="user-av">${esc(ini)}</div>
        <div class="grow">
          <div class="user-name">${esc(u.name || 'Без имени')}</div>
          <div class="user-email">${esc(u.email)}</div>
          ${u.note ? `<div class="small muted">${esc(u.note)}</div>` : ''}
        </div>
        ${userLimitBadge(u)}
      </div>
      ${!u.unlimited && u.effective_limit > 0 ? `<div class="user-bar"><div class="user-bar-fill ${full ? 'full' : ''}" style="width:${Math.round(ratio * 100)}%"></div></div>` : ''}
      <div class="user-meta">
        <span>Сегодня: <b>${limText}</b></span>
        <span>Всего запросов: <b>${fmtNum(u.used_total)}</b></span>
        ${u.chats_count ? `<span>Чатов: <b>${u.chats_count}</b></span>` : ''}
        ${u.letters_count ? `<span>Писем ИИ: <b>${u.letters_count}</b></span>` : ''}
        ${u.last_ai_at ? `<span>Активность: ${esc(u.last_ai_at)}</span>` : '<span class="muted">Ещё не писал ИИ</span>'}
      </div>
      ${!u.owner ? `<div class="row gap wrap">
        <button class="btn small primary" data-act="admin-limit-modal" data-id="${u.id}">Изменить лимит</button>
        ${!u.unlimited ? `<button class="btn small" data-act="admin-quick-limit" data-id="${u.id}" data-mode="unlimited">∞ Безлимит</button>` : ''}
        ${u.used_today > 0 ? `<button class="btn small" data-act="admin-reset-usage" data-id="${u.id}">Сбросить сегодня</button>` : ''}
      </div>` : ''}
    </div>`;
  }).join('');
}
function usersAdminView() {
  const nonOwners = adminUsers.list.filter(u => !u.owner);
  const geminiUsers = adminUsers.list.filter(u => u.used_gemini);
  const customCount = nonOwners.filter(u => u.unlimited || !u.is_default).length;
  return `<header class="top">
      <div class="row gap">
        <button class="icon-btn" data-act="settings-back" aria-label="Назад">${icon('back')}</button>
        <h1 class="grow">Пользователи</h1>
        <button class="icon-btn" data-act="admin-users-reload" aria-label="Обновить">${icon('refresh')}</button>
      </div>
    </header>
    <div class="stats3">
      <div class="stat"><div class="big">${adminUsers.list.length}</div><div class="muted small">всего</div></div>
      <div class="stat"><div class="big">${geminiUsers.length}</div><div class="muted small">с Gemini</div></div>
      <div class="stat"><div class="big">${customCount}</div><div class="muted small">свой лимит</div></div>
    </div>
    <div class="card slim">
      <input type="search" id="admin-users-q" value="${esc(adminUsers.q)}" placeholder="Поиск по имени, почте или заметке…">
      <div class="seg">
        <button class="${adminUsers.filter === 'all' ? 'on' : ''}" data-act="admin-users-filter" data-f="all">Все (${adminUsers.list.length})</button>
        <button class="${adminUsers.filter === 'gemini' ? 'on' : ''}" data-act="admin-users-filter" data-f="gemini">Используют Gemini (${geminiUsers.length})</button>
      </div>
      <div class="small muted">По умолчанию у новых пользователей <b>${adminUsers.defaultLimit}</b> запросов в день. Здесь можно выдать безлимит (∞) или любой дневной лимит — от десятков до десятков тысяч.</div>
    </div>
    <div id="admin-users-list" class="desk-grid">${renderAdminUsersList()}</div>`;
}
async function loadAdminUsers(force = false) {
  if (!isOwner() || (adminUsers.loading && !force)) return;
  adminUsers.loading = true; adminUsers.error = '';
  if (ui.tab === 'settings' && ui.settingsSub === 'users') render();
  const r = await aiCall({ action: 'admin_users' });
  adminUsers.loading = false;
  if (r.ok && Array.isArray(r.users)) {
    adminUsers.list = r.users;
    adminUsers.defaultLimit = r.default_limit ?? 10;
    adminUsers.loaded = true;
    adminUsers.error = '';
  } else {
    adminUsers.error = r.error === 'forbidden' ? 'Доступ только для владельца.' : 'Не удалось загрузить список пользователей.';
  }
  if (ui.tab === 'settings' && ui.settingsSub === 'users') render();
}
function openLimitModal(u) {
  const def = adminUsers.defaultLimit || 10;
  const curNum = u.unlimited ? '' : String(u.effective_limit ?? def);
  const presetBtn = (val, label, cls = '') => {
    const on = val === 'inf' ? u.unlimited : (!u.unlimited && Number(u.effective_limit) === Number(val));
    return `<button type="button" class="preset-btn ${cls} ${on ? 'on' : ''}" data-act="admin-preset-limit" data-v="${val}">${label}</button>`;
  };
  modal('Лимит Gemini', `
    <div class="small"><b>${esc(u.name || 'Без имени')}</b> · <span class="muted">${esc(u.email)}</span><br><span class="muted">Сегодня использовано: ${fmtNum(u.used_today)} · Всего: ${fmtNum(u.used_total)}</span></div>
    <div class="preset-sec">
      <div class="preset-lbl">Без ограничений</div>
      <div class="preset-row">${presetBtn('inf', '∞ Бесконечный лимит', 'inf')}${presetBtn(0, '0 (отключить)', 'zero')}</div>
      <div class="preset-lbl">Десятки в день</div>
      <div class="preset-row">${[10, 20, 30, 50, 80].map(n => presetBtn(n, n === def ? `${n} (стандарт)` : String(n))).join('')}</div>
      <div class="preset-lbl">Сотни в день</div>
      <div class="preset-row">${[100, 200, 300, 500, 800].map(n => presetBtn(n, fmtNum(n))).join('')}</div>
      <div class="preset-lbl">Тысячи в день</div>
      <div class="preset-row">${[1000, 2000, 5000, 10000, 50000].map(n => presetBtn(n, fmtNum(n))).join('')}</div>
    </div>
    <label class="chk"><input type="checkbox" name="unlimited" id="lim-unlim" ${u.unlimited ? 'checked' : ''}> ∞ Бесконечный лимит (без ограничений)</label>
    <label>Своё число запросов в день (0 — отключить, до 1 000 000)<input type="number" name="daily_limit" id="lim-num" min="0" max="1000000" step="1" inputmode="numeric" value="${esc(curNum)}" placeholder="${def}" ${u.unlimited ? 'disabled' : ''}></label>
    <label>Заметка (видна только тебе)<input name="note" maxlength="200" value="${esc(u.note || '')}" placeholder="Например: друг, одноклассник…"></label>`,
  async fd => {
    const isUnlim = !!fd.get('unlimited');
    const rawNum = String(fd.get('daily_limit') ?? '').trim();
    const note = String(fd.get('note') || '').trim();
    let payload;
    if (isUnlim) payload = { action: 'admin_set_limit', target_user_id: u.id, mode: 'unlimited', note };
    else if (rawNum === '') payload = { action: 'admin_set_limit', target_user_id: u.id, mode: 'default', note };
    else {
      const n = Math.floor(Number(rawNum));
      if (!Number.isFinite(n) || n < 0 || n > 1000000) return toast('Введи число от 0 до 1 000 000');
      payload = { action: 'admin_set_limit', target_user_id: u.id, mode: 'custom', daily_limit: n, note };
    }
    const r = await aiCall(payload);
    if (!r.ok) return toast('Не удалось сохранить лимит');
    closeModal();
    toast(isUnlim ? 'Выдан бесконечный лимит ∞' : (rawNum === '' ? `Возвращён стандартный лимит (${def}/день)` : `Установлен лимит: ${fmtNum(r.effective_limit)} / день`));
    loadAdminUsers(true);
  }, 'Сохранить', `<button type="button" class="btn small" data-act="admin-limit-default" data-id="${u.id}">Стандарт (${def})</button>`);
}

function openCallModal(c = null) {
  const row = c || { kind: 'call', time: '18:00', date: ui.date || today(), days: [], active: true, title: '', message: '' };
  const once = !!row.date || !(row.days && row.days.length);
  modal(row.id ? 'Звонок ИИ' : 'Новый звонок ИИ', `
    <label>Формат<select name="kind"><option value="call" ${row.kind !== 'notify' ? 'selected' : ''}>📞 Входящий звонок с мелодией и голосом</option><option value="notify" ${row.kind === 'notify' ? 'selected' : ''}>🔔 Push-уведомление</option></select></label>
    <label>Заголовок (что на экране)<input name="title" required maxlength="100" value="${esc(row.title)}" placeholder="Пора заниматься IELTS"></label>
    <label>Что ИИ скажет голосом<textarea name="message" required rows="4" maxlength="800" placeholder="Привет! Время 18:00. Сейчас у тебя по плану IELTS Speaking — отложи телефон и начни с 2 минут.">${esc(row.message)}</textarea></label>
    <label>Время (Душанбе)<input type="time" name="time" required value="${esc(row.time)}"></label>
    <label>Повтор<select name="repeat" id="call-repeat"><option value="once" ${once ? 'selected' : ''}>Один раз</option><option value="days" ${!once ? 'selected' : ''}>По дням недели</option></select></label>
    <label id="call-date" ${once ? '' : 'hidden'}>Дата<input type="date" name="date" value="${esc(row.date || ui.date || today())}"></label>
    <div id="call-days" ${once ? 'hidden' : ''}><div class="row gap wrap">${[1, 2, 3, 4, 5, 6, 0].map(d => `<label class="chk"><input type="checkbox" name="cd${d}" ${(row.days || []).includes(d) ? 'checked' : ''}> ${DOW_SHORT[d]}</label>`).join('')}</div></div>
    <label class="chk"><input type="checkbox" name="active" ${row.active !== false ? 'checked' : ''}> Включён</label>`,
  fd => {
    const title = String(fd.get('title') || '').trim();
    const message = String(fd.get('message') || '').trim();
    const time = String(fd.get('time') || '').trim();
    if (!title || !message || !time) return toast('Заполни заголовок, речь и время');
    const next = { ...row, kind: fd.get('kind') === 'notify' ? 'notify' : 'call', title: title.slice(0, 100), message: message.slice(0, 800), time, active: !!fd.get('active'), last_sent_date: null };
    if (fd.get('repeat') === 'once') { next.date = fd.get('date') || today(); next.days = []; }
    else { next.date = null; next.days = [0, 1, 2, 3, 4, 5, 6].filter(d => fd.get('cd' + d)); if (!next.days.length) return toast('Выбери хотя бы один день'); }
    save('ai_calls', next);
    logUser(row.id ? 'call_edit' : 'call_add', `${next.kind === 'notify' ? 'Уведомление' : 'Звонок'} ИИ «${next.title}» в ${next.time} (${repeatLabel(next)})`);
    closeModal();
    toast(pushState.subscribed ? 'Звонок ИИ сохранён 📞' : 'Сохранено! Включи уведомления в Настройках, чтобы звонок пришёл при закрытом приложении');
  }, 'Сохранить', row.id ? `<button type="button" class="btn danger small" data-act="call-del" data-id="${row.id}">Удалить</button><button type="button" class="btn small" data-act="call-now" data-id="${row.id}">${icon('phoneCall', 'sm')} Проверить</button>` : '');
}

function blockForm(b = {}) {
  const dts = { weekday: 'Будни', saturday: 'Суббота', sunday: 'Воскресенье' };
  const daysPick = !b.id ? `<fieldset><legend>Для каких дней</legend><div class="row gap wrap">${Object.entries(dts).map(([k, v]) => `<label class="chk"><input type="checkbox" name="dt_${k}" ${b.day_type === k ? 'checked' : ''}> ${v}</label>`).join('')}</div></fieldset>` : '';
  if (!isIelts() && !b.kind?.startsWith('skill:')) {
    return `<label>Название<input name="title" required value="${esc(b.title)}" placeholder="Зарядка, Учёба, Чтение…"></label>
    <div class="row gap"><label class="grow">Начало<input type="time" name="start_time" required value="${esc(b.start_time || '16:00')}"></label><label class="grow">Конец<input type="time" name="end_time" required value="${esc(b.end_time || '16:30')}"></label></div>
    ${daysPick}
    <label>Направление (цвет)<select name="area">${Object.entries(AREAS).map(([k, v]) => `<option value="${k}" ${b.area === k ? 'selected' : ''}>${v.name}</option>`).join('')}</select></label>
    <label>Шаги с галочками (по одному на строку)<textarea name="steps_text" rows="4" placeholder="Отжимания 3×10&#10;Приседания 3×15&#10;Растяжка 5 минут">${esc(b.steps_text)}</textarea></label>
    <input type="hidden" name="kind" value="custom">`;
  }
  return `${daysPick}<label>Название<input name="title" required value="${esc(b.title)}"></label>
    <div class="row gap"><label class="grow">Начало<input type="time" name="start_time" required value="${esc(b.start_time || '16:00')}"></label><label class="grow">Конец<input type="time" name="end_time" required value="${esc(b.end_time || '16:30')}"></label></div>
    <label>Тип блока (от него зависят шаги)<select name="kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}" ${b.kind === k ? 'selected' : ''}>${v}</option>`).join('')}${b.kind?.startsWith('skill:') ? `<option value="${b.kind}" selected>Навык</option>` : ''}</select></label>
    <label>Направление<select name="area">${Object.entries(AREAS).map(([k, v]) => `<option value="${k}" ${b.area === k ? 'selected' : ''}>${v.name}</option>`).join('')}</select></label>
    <label>Свои шаги (для типа «Своё», по одному на строку)<textarea name="steps_text" rows="3">${esc(b.steps_text)}</textarea></label>`;
}

// ---------- Действия ----------
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const a = el.dataset.act;
  if (el.tagName === 'INPUT') return; // чекбоксы — через change
  switch (a) {
    case 'auth-mode': ui.authMode = el.dataset.mode; render(); break;
    case 'pw-toggle': {
      const inp = el.closest('.pw-wrap')?.querySelector('input');
      if (!inp) break;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      el.setAttribute('aria-pressed', String(show));
      el.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
      el.title = show ? 'Скрыть пароль' : 'Показать пароль';
      el.innerHTML = icon(show ? 'eyeOff' : 'eye');
      break;
    }
    case 'toggle-block': {
      const k = el.dataset.key;
      if (el.dataset.cur) { ui.open.has(k + '|closed') ? ui.open.delete(k + '|closed') : ui.open.add(k + '|closed'); }
      else ui.open.has(k) ? ui.open.delete(k) : ui.open.add(k);
      render(); break;
    }
    case 'day-prev': ui.date = addDays(ui.date || today(), -1); render(); break;
    case 'day-next': ui.date = addDays(ui.date || today(), 1); render(); break;
    case 'day-today': ui.date = null; render(); break;
    case 'journal-toggle': ui.journalOpen = !ui.journalOpen; render(); break;
    case 'timer-start': {
      const m = Number(el.dataset.min) || 25;
      timer.start(el.dataset.area, el.dataset.label, m);
      toast(m <= 2
        ? '⚡ Всего 2 минуты — прозвенит таймер, и имеешь право всё закрыть. Просто начни!'
        : m < 25 ? 'Всего 5 минут — просто начни. Телефон в сторону 🙂' : '🍅 25 минут фокуса. Телефон — в другую комнату');
      break;
    }
    case 'timer-pause': timer.pause(); break;
    case 'timer-stop': timer.stop(); break;
    case 'env-add': {
      modal('Новый пункт среды (+20 сек трения)', `
        <p class="small muted">Сделай отвлечения неудобными (+20 сек), а нужное дело — в 1 клик.</p>
        <label>Когда готовить<select name="timing"><option value="Перед блоком">Перед блоком</option><option value="С вечера">С вечера</option><option value="Утром">Утром</option></select></label>
        <label>Что сделать со средой<input name="text" required maxlength="180" placeholder="Например: выйти из соцсетей на ноутбуке / поставить воду на стол"></label>`,
      fd => {
        const text = String(fd.get('text') || '').trim(); if (!text) return;
        const list = [...envItems(), { id: 'env-' + Date.now().toString(36), timing: String(fd.get('timing') || ''), text }];
        saveSettingsPatch({ env_items: list });
        closeModal(); toast('Пункт среды добавлен ✓');
      }, 'Добавить');
      break;
    }
    case 'env-del': {
      const list = envItems().filter(x => x.id !== el.dataset.id);
      saveSettingsPatch({ env_items: list });
      toast('Пункт удалён');
      break;
    }
    case 'ifthen-new': case 'ifthen-edit': {
      const cur = ifThenList().find(x => x.id === el.dataset.id) || { trigger: '', action: '', kind: 'focus' };
      modal(cur.id ? 'Изменить «Если — То»' : 'Новое правило «Если — То»', `
        <p class="small muted">Метод Питера Гольвитцера: прими решение заранее одной фразой, чтобы в момент лени не спорить с мозгом.</p>
        <label>ЕСЛИ (ситуация / триггер)<textarea name="trigger" required rows="2" maxlength="180" placeholder="в 16:00 мне хочется открыть Reels/YouTube">${esc(cur.trigger)}</textarea></label>
        <label>ТО (конкретное действие)<textarea name="action" required rows="2" maxlength="220" placeholder="я кладу телефон на шкаф, умываюсь холодной водой и нажимаю «Старт 2 мин»">${esc(cur.action)}</textarea></label>
        <label>Где подсказывать<select name="kind"><option value="focus" ${cur.kind !== 'call' ? 'selected' : ''}>На экране дня и в стратегии</option><option value="call" ${cur.kind === 'call' ? 'selected' : ''}>Также во время входящего звонка ИИ</option></select></label>`,
      fd => {
        const trigger = String(fd.get('trigger') || '').trim();
        const action = String(fd.get('action') || '').trim();
        if (!trigger || !action) return toast('Заполни обе части: ЕСЛИ и ТО');
        const list = ifThenList().slice();
        const item = { id: cur.id || ('it-' + Date.now().toString(36)), trigger, action, kind: fd.get('kind') === 'call' ? 'call' : 'focus' };
        const idx = list.findIndex(x => x.id === item.id);
        if (idx >= 0) list[idx] = item; else list.push(item);
        saveIfThenList(list);
        closeModal(); toast('Правило «Если — То» сохранено 🎯');
      }, 'Сохранить');
      break;
    }
    case 'ifthen-del': {
      const cur = ifThenList().find(x => x.id === el.dataset.id);
      if (cur && confirm('Удалить это правило «Если — То»?')) {
        saveIfThenList(ifThenList().filter(x => x.id !== cur.id));
        toast('Правило удалено');
      }
      break;
    }
    case 'ifthen-hit': {
      const ok = toggleIfThenDone(el.dataset.id);
      if (ok) {
        const r = el.getBoundingClientRect();
        burst(r.left + r.width / 2, r.top + r.height / 2);
        toast('«Если — То» сработало! +1 микродействие 🔥');
      }
      break;
    }
    case 'r31-dismiss': ui.r31Dismissed = true; renderAI(); break;
    case 'modal-close': closeModal(); break;
    case 'mandala-dir': ui.mandalaDir = el.dataset.d || null; render(); if (ui.mandalaDir) setTimeout(() => document.querySelector('.mdetail')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 60); break;
    case 'mandala-mark': { const cell = el.dataset.cell; const d = today(); const key = `mandala:${cell}`; const done = isDone(d, key);
      save('checks', { date: d, step_key: key, done: !done, area: 'mind', minutes: 0, mandala: cell });
      if (!done) { const r = el.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height / 2); toast('Отмечено в мандале ✨'); } break; }
    case 'mandala': {
      const cell = el.dataset.cell; const d = today(); const key = `mandala:${cell}`; const done = isDone(d, key);
      const n = mandalaCounts()[cell] || 0;
      modal(mandalaLabel(cell), `<p>Выполнено раз: <b>${n}</b></p><p class="muted small">Клетка закрашивается сильнее с каждым выполнением: 1, 3, 7, 15 раз.</p>`,
        () => { save('checks', { date: d, step_key: key, done: !done, area: 'mind', minutes: 0, mandala: cell }); closeModal(); }, done ? 'Снять отметку за сегодня' : 'Сделал сегодня ✓');
      break;
    }
    case 'mock-add': case 'mock-edit': {
      const m = store.data.mock_tests.find(x => x.id === el.dataset.id) || { date: today() };
      const f = (n, l) => `<label class="grow">${l}<input type="number" name="${n}" min="0" max="9" step="0.5" value="${esc(m[n])}" inputmode="decimal"></label>`;
      modal('Пробный тест', `<label>Дата<input type="date" name="date" required value="${esc(m.date)}"></label>
        <div class="row gap">${f('listening', 'Listening')}${f('reading', 'Reading')}</div><div class="row gap">${f('writing', 'Writing')}${f('speaking', 'Speaking')}</div>
        <label>Заметка<input name="note" value="${esc(m.note)}"></label>`,
      fd => { const row = { ...m, date: fd.get('date'), note: fd.get('note') }; ['listening', 'reading', 'writing', 'speaking'].forEach(k => { const v = fd.get(k); row[k] = v === '' ? null : Number(v); }); save('mock_tests', row); closeModal(); toast('Балл сохранён'); },
      'Сохранить', m.id ? `<button type="button" class="btn danger small" data-act="mock-del" data-id="${m.id}">Удалить</button>` : '');
      break;
    }
    case 'mock-del': { const m = store.data.mock_tests.find(x => x.id === el.dataset.id); if (m && confirm('Удалить этот тест?')) { remove('mock_tests', m); closeModal(); } break; }
    case 'uni-filter': ui.uniFilter = el.dataset.f; render(); break;
    case 'uni-new': case 'uni-edit': {
      const u = store.data.universities.find(x => x.id === el.dataset.id) || { category: 'real', docs_status: 'not_started' };
      modal(u.id ? u.name : 'Новый вуз или стипендия', uniForm(u), fd => {
        const row = { ...u }; for (const [k, v] of fd.entries()) row[k] = v === '' ? null : v;
        if (!row.name) return toast('Укажи название'); save('universities', row); closeModal();
      }, 'Сохранить', u.id ? `<button type="button" class="btn danger small" data-act="uni-del" data-id="${u.id}">Удалить</button>` : '');
      break;
    }
    case 'uni-del': { const u = store.data.universities.find(x => x.id === el.dataset.id); if (u && confirm(`Удалить «${u.name}»?`)) { remove('universities', u); closeModal(); } break; }
    case 'skill-new':
      modal('Новый навык', `<p class="small muted">План строится по методу «Как учиться чему угодно»: разбор на части → 20 часов практики → вспоминание → Фейнман → обратная связь → проверка раз в неделю.</p>
        <label>Навык<input name="name" required placeholder="рисование, публичные выступления…"></label>
        <label>Срок<select name="months"><option value="1">1 месяц</option><option value="3" selected>3 месяца</option><option value="6">6 месяцев</option></select></label>
        <label>Минут в день<select name="minutes"><option>20</option><option selected>30</option><option>45</option><option>60</option></select></label>
        <label>Части навыка (необязательно, через запятую; первые 2 — самые важные)<textarea name="parts" rows="2" placeholder="например: линия, форма, свет и тень, перспектива"></textarea></label>
        <div class="row gap"><label class="grow">Время в распорядке<input type="time" name="time" value="20:40"></label>
        <label class="grow">Дни<select name="days"><option value="weekday">Будни</option><option value="all" selected>Каждый день</option><option value="weekend">Выходные</option></select></label></div>
        <p class="muted small">Совет: в декабре главное — IELTS. Новый навык лучше начать с 11 января.</p>`,
      fd => {
        const months = Number(fd.get('months')), minutes = Number(fd.get('minutes')), name = fd.get('name').trim();
        if (!name) return;
        const start = today() < '2027-01-11' && months >= 3 ? today() : today();
        const sk = save('skills', { name, months, daily_minutes: minutes, start_date: start, plan: buildSkillPlan(name, months, minutes, fd.get('parts')), active: true });
        const time = fd.get('time'); const end = (() => { const m = toMin(time) + minutes; return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; })();
        const days = fd.get('days') === 'weekday' ? ['weekday'] : fd.get('days') === 'weekend' ? ['saturday', 'sunday'] : ['weekday', 'saturday', 'sunday'];
        days.forEach(dt => save('schedule_blocks', { day_type: dt, start_time: time, end_time: end, title: `Навык: ${name}`, kind: `skill:${sk.id}`, area: 'mind', deleted: false }));
        logUser('skill_add', `Новый навык «${name}» на ${months} мес., ${minutes} мин/день`);
        closeModal(); toast(`План для «${name}» построен и добавлен в твой день`);
      }, 'Построить план');
      break;
    case 'skill-del': {
      const s = store.data.skills.find(x => x.id === el.dataset.id);
      if (s && confirm(`Удалить навык «${s.name}» и его блоки?`)) { store.data.schedule_blocks.filter(b => b.kind === `skill:${s.id}`).forEach(b => remove('schedule_blocks', b)); remove('skills', s); logUser('skill_del', `Удалён навык «${s.name}»`); }
      break;
    }
    case 'theme': { applyTheme(el.dataset.t); if (store.user) save('profiles', { ...profile(), id: store.user.id, theme: el.dataset.t }); render(); break; }
    case 'dt-edit': ui.dayTypeEdit = el.dataset.dt; render(); break;
    case 'block-new': case 'block-edit': {
      const b = store.data.schedule_blocks.find(x => x.id === el.dataset.id) || { day_type: el.dataset.dt || ui.dayTypeEdit, kind: 'custom', area: 'other' };
      modal(b.id ? 'Блок распорядка' : 'Новый блок', blockForm(b), fd => {
        const row = { ...b, title: fd.get('title'), start_time: fd.get('start_time'), end_time: fd.get('end_time'), kind: fd.get('kind') || 'custom', area: fd.get('area'), steps_text: fd.get('steps_text') || null, deleted: false };
        if (row.end_time <= row.start_time) return toast('Конец должен быть позже начала');
        if (b.id) { save('schedule_blocks', row); logUser('block_edit', `Блок «${row.title}» ${row.start_time}–${row.end_time} (${({ weekday: 'будни', saturday: 'суббота', sunday: 'воскресенье' })[row.day_type] || ''})`); closeModal(); return; }
        const types = ['weekday', 'saturday', 'sunday'].filter(k => fd.get('dt_' + k));
        if (!types.length) return toast('Выбери хотя бы один тип дня');
        types.forEach(dt => save('schedule_blocks', { ...row, id: undefined, day_type: dt }));
        logUser('block_add', `Новый блок «${row.title}» ${row.start_time}–${row.end_time}`);
        closeModal(); toast('Блок добавлен');
      }, 'Сохранить', b.id ? `<button type="button" class="btn danger small" data-act="block-del" data-id="${b.id}">Удалить</button>` : '');
      break;
    }
    case 'rem-new': case 'rem-edit': {
      e.preventDefault();
      const r = store.data.reminders.find(x => x.id === el.dataset.id) || { time: '08:00', days: [0, 1, 2, 3, 4, 5, 6], active: true };
      const once = !!r.date;
      modal(r.id ? 'Напоминание' : 'Новое напоминание', `<label>Что напомнить<input name="title" required value="${esc(r.title)}" placeholder="Выпить воду, позвонить маме…"></label>
        <label>Время<input type="time" name="time" required value="${esc(r.time)}"></label>
        <label>Повтор<select name="repeat" id="rem-repeat"><option value="days" ${!once ? 'selected' : ''}>По дням недели</option><option value="once" ${once ? 'selected' : ''}>Один раз</option></select></label>
        <div id="rem-days" ${once ? 'hidden' : ''}><div class="row gap wrap">${[1, 2, 3, 4, 5, 6, 0].map(d => `<label class="chk"><input type="checkbox" name="d${d}" ${(r.days || []).includes(d) ? 'checked' : ''}> ${DOW_SHORT[d]}</label>`).join('')}</div></div>
        <label id="rem-date" ${once ? '' : 'hidden'}>Дата<input type="date" name="date" value="${esc(r.date || ui.date || today())}"></label>
        <label class="chk"><input type="checkbox" name="active" ${r.active !== false ? 'checked' : ''}> Включено</label>`,
      fd => {
        const row = { ...r, title: fd.get('title').trim(), time: fd.get('time'), active: !!fd.get('active'), last_sent_date: null };
        if (fd.get('repeat') === 'once') { row.date = fd.get('date'); row.days = []; }
        else { row.date = null; row.days = [0, 1, 2, 3, 4, 5, 6].filter(d => fd.get('d' + d)); if (!row.days.length) return toast('Выбери дни'); }
        if (!row.title) return;
        save('reminders', row); logUser(r.id ? 'reminder_edit' : 'reminder_add', `Напоминание «${row.title}» в ${row.time} (${repeatLabel(row)})`); closeModal(); askNotify(); toast('Напоминание сохранено');
      }, 'Сохранить', `${r.id ? `<button type="button" class="btn danger small" data-act="rem-del" data-id="${r.id}">Удалить</button><button type="button" class="btn small" data-act="rem-ics" data-id="${r.id}">${icon('calendar')} В календарь телефона</button>` : ''}`);
      break;
    }
    case 'rem-del': { const r = store.data.reminders.find(x => x.id === el.dataset.id); if (r && confirm(`Удалить «${r.title}»?`)) { remove('reminders', r); logUser('reminder_del', `Удалено напоминание «${r.title}»`); closeModal(); } break; }
    case 'rem-ics': { const r = store.data.reminders.find(x => x.id === el.dataset.id); if (r) downloadICS(r); break; }
    case 'notif-allow': askNotify(true); break;
    case 'ov-clear': { const o = overrideFor(el.dataset.date); if (o) { remove('day_overrides', o); logUser('override_clear', `${humanDate(o.date).split(',')[0]}: вернул обычный распорядок вместо ${o.mode === 'off' ? 'дня отдыха' : 'особого расписания'}`, o.date); toast('Обычный распорядок вернулся'); } break; }
    case 'go-ai': ai.pendingView = el.dataset.v || 'chat'; goTab('ai'); break;
    case 'ai-exit': exitAI(); break;
    case 'ai-chip': sendAI(el.dataset.q); break;
    case 'ai-mic': toggleMic(); break;
    case 'ai-attach': $('#ai-file')?.click(); break;
    case 'ai-unattach': { const i = ai.att.findIndex(x => x.id === el.dataset.id); if (i >= 0) { URL.revokeObjectURL(ai.att[i].url); ai.att.splice(i, 1); } renderAtt(); break; }
    case 'ai-view': ai.view = el.dataset.v; if (ai.view === 'memory') await loadMemory(); if (ai.view === 'chats') await loadChats(); renderAI(); break;
    case 'ai-new': {
      if (ai.busy && ai.pending && ai.msgs === ai.pending.msgs) {
        toast('Подожди пару секунд — помощник ещё отвечает, твой чат сохраняется ⏳');
        ai.view = 'chat'; renderAI(); break;
      }
      stopAiVoice();
      setChat(null); ai.fresh = true; ai.msgs = []; ai.view = 'chat'; renderAI(); setTimeout(() => $('#ai-q')?.focus(), 50); break;
    }
    case 'ai-open-chat': {
      const cid = el.dataset.id;
      if (ai.busy && ai.pending && cid && ai.pending.chatId === cid) {
        ai.chatId = ai.pending.chatId; ai.msgs = ai.pending.msgs; ai.view = 'chat'; renderAI(); break;
      }
      stopAiVoice();
      const targetChat = ai.chats.find(x => x.id === cid);
      const chatTid = targetChat ? chatTeacherId(targetChat) : null;
      if (!ai.busy && chatTid && aiPrefs().teacher !== chatTid) saveAiPrefs({ teacher: chatTid });
      setChat(cid); ai.view = 'chat'; ai.msgs = []; renderAI(); await loadMessages(); renderAI(); break;
    }
    case 'ai-chat-filter': {
      const f = el.dataset.f || 'all';
      ai.chatFilter = (f === 'all' || AI_TEACHERS.some(t => t.id === f)) ? f : 'all';
      lsSet('myday:ai-chat-filter', ai.chatFilter);
      renderAI();
      break;
    }
    case 'ai-chat-group': {
      ai.chatGroup = el.dataset.g === 'recent' ? 'recent' : 'teacher';
      lsSet('myday:ai-chat-group', ai.chatGroup);
      renderAI();
      break;
    }
    case 'ai-group-toggle': {
      const tid = el.dataset.id; if (!tid) break;
      ai.collapsedGroups = { ...(ai.collapsedGroups || {}), [tid]: !ai.collapsedGroups?.[tid] };
      lsSet('myday:ai-chat-collapsed', ai.collapsedGroups);
      renderAI();
      break;
    }
    case 'ai-new-for-teacher': {
      const t = AI_TEACHERS.find(x => x.id === el.dataset.id); if (!t) break;
      saveAiPrefs({ teacher: t.id });
      if (ai.busy && ai.pending) {
        ai.chatId = ai.pending.chatId; ai.msgs = ai.pending.msgs; ai.view = 'chat';
        renderAI();
        toast(`Учитель переключён на ${t.short} — текущий ответ сохраняется ⏳`);
        break;
      }
      stopAiVoice();
      setChat(null); ai.fresh = true; ai.msgs = []; ai.view = 'chat';
      renderAI();
      toast(`Новый чат · ${t.name}`);
      setTimeout(() => $('#ai-q')?.focus(), 50);
      break;
    }
    case 'ai-chat-move': {
      const c = ai.chats.find(x => x.id === el.dataset.id); if (!c) break;
      const curTid = chatTeacherId(c);
      modal('Перенести чат в папку учителя', `<p class="small muted mb6">Чат «${esc(c.title)}»</p>
        <div class="chat-move-list">${AI_TEACHERS.map(t => `<button type="button" class="chat-move-opt ${t.id === curTid ? 'on' : ''}" style="--tc:${t.color}" data-act="ai-chat-move-pick" data-chat="${c.id}" data-teacher="${t.id}">
          <span class="chat-move-ic">${icon(t.icon, 'sm')}</span>
          <span class="grow"><b>${esc(t.name)}</b><small class="muted">${esc(t.badge)}</small></span>
          ${t.id === curTid ? `<span class="chat-move-chk">${icon('check', 'sm')}</span>` : ''}
        </button>`).join('')}</div>`, null);
      break;
    }
    case 'ai-chat-move-pick': {
      const cid = el.dataset.chat, tid = el.dataset.teacher;
      const c = ai.chats.find(x => x.id === cid);
      const t = AI_TEACHERS.find(x => x.id === tid);
      if (!c || !t) break;
      const prev = chatTeacherId(c);
      c.teacher = t.id;
      closeModal();
      if (ai.collapsedGroups?.[t.id]) {
        ai.collapsedGroups = { ...(ai.collapsedGroups || {}), [t.id]: false };
        lsSet('myday:ai-chat-collapsed', ai.collapsedGroups);
      }
      renderAI();
      const { error } = await sb.from('ai_chats').update({ teacher: t.id }).eq('id', c.id);
      if (error) {
        c.teacher = prev; renderAI(); toast('Не удалось перенести чат');
      } else {
        if (ai.chatId === c.id && !ai.busy) saveAiPrefs({ teacher: t.id });
        await loadChats(); renderAI();
        toast(`Перенесено в папку «${t.short}»`);
      }
      break;
    }
    case 'ai-back-pending': {
      if (!ai.pending) { ai.view = 'chat'; renderAI(); break; }
      ai.chatId = ai.pending.chatId;
      ai.msgs = ai.pending.msgs;
      ai.view = 'chat';
      renderAI();
      break;
    }
    case 'ai-pin': { const c = ai.chats.find(x => x.id === el.dataset.id); if (!c) break; c.pinned = !c.pinned; await sb.from('ai_chats').update({ pinned: c.pinned }).eq('id', c.id); await loadChats(); renderAI(); toast(c.pinned ? 'Чат закреплён' : 'Чат откреплён'); break; }
    case 'ai-rename': { const c = ai.chats.find(x => x.id === el.dataset.id); if (!c) break; const t = prompt('Название чата', c.title); if (t && t.trim()) { await sb.from('ai_chats').update({ title: t.trim().slice(0, 80) }).eq('id', c.id); await loadChats(); renderAI(); } break; }
    case 'ai-del-chat': { const c = ai.chats.find(x => x.id === el.dataset.id); if (!c || !confirm(`Удалить чат «${c.title}»? Память помощника останется.`)) break; const fm = await sb.from('ai_messages').select('files').eq('chat_id', c.id).not('files', 'is', null); const paths = (fm.data || []).flatMap(m => (m.files || []).map(f => f.path)); if (paths.length) await sb.storage.from('ai-files').remove(paths); await sb.from('ai_chats').delete().eq('id', c.id); if (ai.chatId === c.id) { setChat(null); ai.msgs = []; } await loadChats(); renderAI(); break; }
    case 'ai-teacher-pick': {
      const t = AI_TEACHERS.find(x => x.id === el.dataset.id); if (!t) break;
      saveAiPrefs({ teacher: t.id });
      renderAI();
      toast(`Активен: ${t.name}`);
      break;
    }
    case 'ai-teacher-use': {
      const t = AI_TEACHERS.find(x => x.id === el.dataset.id); if (!t) break;
      saveAiPrefs({ teacher: t.id });
      if (ai.pending && ai.busy) { ai.chatId = ai.pending.chatId; ai.msgs = ai.pending.msgs; }
      ai.view = 'chat';
      renderAI();
      toast(`Учитель: ${t.name} (чат сохранён)`);
      setTimeout(() => $('#ai-q')?.focus(), 50);
      break;
    }
    case 'ai-teacher-start': {
      const t = AI_TEACHERS.find(x => x.id === el.dataset.id); if (!t) break;
      saveAiPrefs({ teacher: t.id });
      if (ai.busy && ai.pending) {
        ai.chatId = ai.pending.chatId; ai.msgs = ai.pending.msgs; ai.view = 'chat';
        renderAI();
        toast(`Учитель переключён на ${t.short} — текущий ответ сохраняется ⏳`);
        break;
      }
      setChat(null); ai.fresh = true; ai.msgs = []; ai.view = 'chat';
      renderAI();
      toast(`Новый урок: ${t.name}`);
      setTimeout(() => $('#ai-q')?.focus(), 50);
      break;
    }
    case 'ai-retry': {
      if (ai.busy) break;
      const idx = Number(el.dataset.idx);
      const m = ai.msgs[idx];
      if (!m?.retry) break;
      const info = m.retry;
      ai.msgs.splice(idx, 1);
      sendAI(info.text, { retry: info.savedOnServer, retryFiles: info.files, retryChatId: info.chatId, skipUserPush: true });
      break;
    }
    case 'ai-retry-last': {
      if (ai.busy) break;
      const last = ai.msgs[ai.msgs.length - 1];
      if (!last || last.role !== 'user') break;
      sendAI(last.content || '', { retry: !!ai.chatId, retryFiles: last.files || [], retryChatId: ai.chatId, skipUserPush: true });
      break;
    }
    case 'ai-recover-send': {
      const inf = getInflightBackup();
      if (!inf?.text || ai.busy) break;
      clearInflightBackup();
      if (inf.chatId && inf.chatId !== ai.chatId) { setChat(inf.chatId); ai.msgs = []; await loadMessages(); }
      const last = ai.msgs[ai.msgs.length - 1];
      const alreadyThere = !!(last && last.role === 'user' && (last.content || '').trim() === inf.text.trim());
      sendAI(inf.text, alreadyThere ? { retry: true, retryFiles: last.files || [], retryChatId: ai.chatId, skipUserPush: true } : {});
      break;
    }
    case 'ai-recover-fill': {
      const inf = getInflightBackup();
      if (!inf?.text) break;
      clearInflightBackup();
      saveDraft(inf.text);
      renderAI();
      setTimeout(() => $('#ai-q')?.focus(), 40);
      toast('Текст возвращён в поле ввода');
      break;
    }
    case 'ai-recover-drop': clearInflightBackup(); renderAI(); break;
    case 'ai-pref-strict': {
      const v = el.dataset.v;
      if (!['strict', 'balanced', 'gentle'].includes(v)) break;
      saveAiPrefs({ strictness: v });
      renderAI();
      toast(v === 'strict' ? 'Режим: Строгий и критичный' : v === 'balanced' ? 'Режим: Сбалансированный' : 'Режим: Спокойный наставник');
      break;
    }
    case 'ai-pref-web': {
      const v = el.dataset.v;
      if (!['auto', 'always', 'off'].includes(v)) break;
      saveAiPrefs({ webMode: v });
      renderAI();
      toast(v === 'always' ? 'Интернет-мозг: всегда проверять в сети' : v === 'auto' ? 'Интернет-мозг: авто-поиск' : 'Интернет-поиск выключен');
      break;
    }
    case 'ai-pref-reset': {
      saveAiPrefs({ ...DEFAULT_AI_PREFS });
      renderAI();
      toast('Настройки ИИ сброшены к рекомендуемым');
      break;
    }
    case 'ai-speak': {
      const idx = Number(el.dataset.idx);
      const m = ai.msgs[idx];
      if (!m || m.role !== 'model' || !m.content) break;
      unlockAiAudioCtx();
      if (isVoiceOnMsg(m, idx)) {
        if (aiVoice.status === 'playing') pauseAiVoice();
        else if (aiVoice.status === 'paused') resumeAiVoice();
        else stopAiVoice();
      } else {
        speakChatMsg(idx);
      }
      break;
    }
    case 'ai-voice-toggle': {
      unlockAiAudioCtx();
      if (aiVoice.status === 'playing') pauseAiVoice();
      else if (aiVoice.status === 'paused') resumeAiVoice();
      else if (aiVoice.status === 'loading') stopAiVoice();
      else replayLastAiVoice();
      break;
    }
    case 'ai-voice-stop': stopAiVoice(); break;
    case 'ai-auto-tts': {
      const next = !aiPrefs().autoSpeak;
      if (next) unlockAiAudioCtx();
      saveAiPrefs({ autoSpeak: next });
      renderAI();
      toast(next ? 'Автоозвучка ответов включена 🔊' : 'Автоозвучка ответов выключена');
      break;
    }
    case 'ai-voice-rate': {
      const rates = [0.85, 1, 1.15, 1.3, 1.5];
      const cur = aiPrefs().voiceRate;
      const val = el.dataset.v ? Number(el.dataset.v) : rates[(rates.indexOf(cur) + 1) % rates.length];
      setAiVoiceRate(val);
      break;
    }
    case 'ai-voice-lang': {
      const next = el.dataset.v || (aiPrefs().voiceLang === 'en-US' ? 'ru-RU' : 'en-US');
      saveAiPrefs({ voiceLang: next });
      renderAI();
      if (aiVoice.overlay) renderVoiceStudio();
      toast(next === 'en-US' ? 'Микрофон: English (IELTS)' : 'Микрофон: Русский');
      break;
    }
    case 'ai-voice-loop': {
      const next = !aiPrefs().voiceAutoLoop;
      saveAiPrefs({ voiceAutoLoop: next });
      if (aiVoice.overlay) renderVoiceStudio();
      toast(next ? 'Автодиалог включён — ИИ сам слушает после ответа' : 'Автодиалог выключен — нажимай микрофон вручную');
      break;
    }
    case 'ai-voice-open': {
      unlockAiAudioCtx();
      openVoiceStudio();
      break;
    }
    case 'ai-voice-collapse': closeVoiceStudio({ keepAudio: true }); break;
    case 'ai-voice-close': closeVoiceStudio({ keepAudio: false }); break;
    case 'ai-voice-mic': {
      unlockAiAudioCtx();
      if (aiVoice.listening) stopVoiceListen({ send: true });
      else if (!ai.busy) startVoiceListen();
      break;
    }
    case 'ai-voice-replay': {
      unlockAiAudioCtx();
      replayLastAiVoice();
      break;
    }
    case 'ai-voice-test': {
      unlockAiAudioCtx();
      const lang = aiPrefs().voiceLang;
      const sample = lang === 'en-US'
        ? 'Hello! I am your AI teacher. Let us practice speaking clearly and confidently today.'
        : 'Привет! Это мой голос. Я готов объяснить любую тему простым языком — просто слушай и задавай вопросы.';
      speakChatText(sample, { label: 'Проверка голоса', teacherId: aiPrefs().teacher, msgIdx: -1 });
      break;
    }
    case 'ai-voice-retry': {
      if (ai.busy) break;
      const idx = ai.msgs.findLastIndex ? ai.msgs.findLastIndex(x => x.retry) : (() => { for (let i = ai.msgs.length - 1; i >= 0; i--) if (ai.msgs[i].retry) return i; return -1; })();
      if (idx < 0) break;
      const info = ai.msgs[idx].retry;
      ai.msgs.splice(idx, 1);
      sendAI(info.text, { retry: info.savedOnServer, retryFiles: info.files, retryChatId: info.chatId, skipUserPush: true, fromVoice: true });
      break;
    }
    case 'why-edit': {
      const st = profile().settings || {};
      modal('Моё «зачем»', `<p class="small muted">Психологи советуют держать перед глазами не только цель, но и причину. В трудный момент именно «зачем» помогает не бросить.</p>
        <label>Цель и почему она важна<textarea name="why" rows="3" maxlength="300" placeholder="Сдать IELTS на 6.5, чтобы бесплатно учиться Computer Science за рубежом и помочь родителям">${esc(st.why || (isIelts() ? 'IELTS 6.5 к 10 января — чтобы бесплатно учиться Computer Science за рубежом' : ''))}</textarea></label>`,
        fd => { save('profiles', { ...profile(), id: store.user.id, settings: { ...st, why: String(fd.get('why') || '').trim().slice(0, 300) } }); closeModal(); toast('Сохранено. Помощник будет напоминать об этом 💙'); });
      break;
    }
    case 'badge': { const b = badgeList().find(x => x.id === el.dataset.id); if (!b) break;
      modal(b.title, `<div class="center">${medal(b, b.level, 'xl')}</div><p class="center"><b>${b.level ? TIERS[b.level - 1][1] : 'Ещё не открыт'}</b></p><p class="small muted center">${esc(b.hint)}: <b>${fmtV(b, b.value)}</b></p>
        <div class="tier-list">${b.tiers.map((x, i) => `<div class="tier-row ${b.level > i ? 'got' : ''}">${medal(b, b.level > i ? i + 1 : 0, 'sm')}<span class="grow">${TIERS[i][1]}</span><b>${fmtV(b, x)}</b></div>`).join('')}</div>`, null);
      break; }
    case 'rep-week': ui.repWeek = el.dataset.w; render(); break;
    case 'rep-make': if (!navigator.onLine) { toast('Для отчёта нужен интернет'); break; } loadReport(el.dataset.w, !!el.dataset.force); break;
    case 'rep-take': { const r = rep.cache[el.dataset.w]; if (!r?.next?.length) break; const sun = addDays(el.dataset.w, 6);
      const ex = store.data.journal.find(j => j.date === sun) || {}; const tasks = r.next.slice(0, 3); while (tasks.length < 3) tasks.push('');
      save('journal', { ...ex, date: sun, tomorrow: tasks }); logUser('report_tasks', `Шаги из недельного отчёта поставлены задачами на ${humanDate(addDays(sun, 1)).split(',')[0]}`, addDays(sun, 1));
      toast(`Готово! Это «3 задачи» на ${humanDate(addDays(sun, 1)).split(',')[0]} 🎯`); break; }
    case 'go-tab': goTab(el.dataset.t); break;
    case 'prog-tab': ui.progTab = el.dataset.t; render(); window.scrollTo(0, 0); break;
    case 'hist-filter': ui.histFilter = el.dataset.f; render(); break;
    case 'hist-all': (ui.histAll ||= new Set()).add(el.dataset.d); render(); break;
    case 'hist-more': ui.histDays = (ui.histDays || 14) + 14; render(); break;
    case 'hist-day': { ui.histOpen ||= new Set([today()]); const d = el.dataset.d; ui.histOpen.has(d) ? ui.histOpen.delete(d) : ui.histOpen.add(d); render(); break; }
    case 'hist-chat': setChat(el.dataset.id); ai.fresh = false; ai.pendingView = 'chat'; goTab('ai'); break;
    case 'carry-all': ui.carryAll = true; render(); break;
    case 'light-day': {
      const d = ui.tab === 'today' ? (ui.date || today()) : today(); const st = { ...(profile().settings || {}) }; const light = { ...(st.light || {}) };
      if (light[d]) delete light[d]; else light[d] = true;
      for (const k of Object.keys(light)) if (k < addDays(today(), -30)) delete light[k];
      save('profiles', { ...profile(), id: store.user.id, settings: { ...st, light } });
      logUser('light', `${humanDate(d).split(',')[0]}: ${light[d] ? 'включён режим «Тяжёлый день — минимум»' : 'выключен режим минимума'}`, d);
      toast(light[d] ? 'Минимум (1%): закрой хотя бы 1 шаг — цепочка сохранится 💙' : 'Обычный план вернулся');
      break;
    }
    case 'task-new': case 'task-edit': {
      const t = store.data.day_tasks.find(x => x.id === el.dataset.id) || { date: ui.date || today() };
      const dur = t.id ? toMin(t.end_time) - toMin(t.start_time) : 30;
      modal(t.id ? 'Дело' : 'Новое дело', `<label>Что сделать<input name="title" required maxlength="120" value="${esc(t.title)}" placeholder="Попробовать программу Notion"></label>
        <label>Пояснение (что это и зачем)<textarea name="note" rows="2" maxlength="600">${esc(t.note)}</textarea></label>
        <label>Ссылка<input name="url" type="url" inputmode="url" value="${esc(t.url)}" placeholder="https://…"></label>
        <div class="row gap"><label class="grow">Дата<input type="date" name="date" required value="${esc(t.date)}"></label>
        <label class="grow">Минут<select name="min">${[15, 30, 45, 60, 90, 120].map(m => `<option ${m === dur ? 'selected' : ''}>${m}</option>`).join('')}</select></label></div>
        <label>Время начала (пусто — само встанет в свободное время)<input type="time" name="start" value="${esc(t.start_time || '')}"></label>
        <p class="small muted">Совет: можно просто сказать помощнику: «добавь дело — попробовать эту программу, вот ссылка».</p>`,
      fd => {
        const title = String(fd.get('title') || '').trim(); if (!title) return;
        const url = String(fd.get('url') || '').trim(); if (url && !/^https?:\/\//i.test(url)) return toast('Ссылка должна начинаться с http:// или https://');
        const date = fd.get('date'); const min = Number(fd.get('min')) || 30;
        const startM = fd.get('start') ? toMin(fd.get('start')) : (t.id && t.date === date ? toMin(t.start_time) : freeSlot(date, min));
        logUser(t.id ? 'task_edit' : 'task_add', `${t.id ? 'Изменено' : 'Новое'} дело «${title}» на ${humanDate(date).split(',')[0]} в ${hm(startM)}`, date);
        save('day_tasks', { ...t, date, title, note: String(fd.get('note') || '').trim() || null, url: url || null, start_time: hm(startM), end_time: hm(Math.min(startM + min, 23 * 60 + 55)), area: t.area || 'other' });
        closeModal(); toast(`Дело поставлено на ${hm(startM)}`);
      }, 'Сохранить', t.id ? `<button type="button" class="btn danger small" data-act="task-del" data-id="${t.id}">Удалить</button>` : '');
      break;
    }
    case 'task-del': { const t = store.data.day_tasks.find(x => x.id === el.dataset.id); if (t && confirm(`Удалить дело «${t.title}»?`)) { remove('day_tasks', t); logUser('task_del', `Удалено дело «${t.title}»`, t.date); closeModal(); } break; }
    case 'letter-close': closeLetter(); break;
    case 'letter-day': openDailyLetter(today()); break;
    case 'letter-fresh': case 'letter-web': openFreshLetter(el); break;
    case 'letter-start-2m': {
      const lbl = el.dataset.label || 'Старт на 2 минуты';
      closeLetter();
      timer.start('other', lbl.slice(0, 42), 2);
      toast('Поехали! Всего 2 минуты — самое трудное уже позади 🔥');
      break;
    }
    case 'letter-blk': { const it = dayPlan(el.dataset.date).items.find(i => i.block.id === el.dataset.id); if (it) { const nextSt = it.steps.find(s => !isDone(el.dataset.date, s.key)) || it.steps[0]; queueLetter({ title: it.title, sub: `${it.block.start_time}–${it.block.end_time}`, text: blockText(el.dataset.date, it), micro_step: nextSt?.t ? `Сделай первые 2 минуты: ${nextSt.t}` : '', icon: 'timer' }); } break; }
    case 'ai-distill': {
      if (ai.busy) break; ai.busy = true; renderAI();
      const r = await aiCall({ action: 'distill' }); ai.busy = false;
      if (r.owner !== undefined) ai.status = { ...(ai.status || {}), owner: r.owner, used: r.used, limit: r.limit };
      await loadMemory(); renderAI();
      toast(r.error ? (r.error === 'limit' ? 'Лимит на сегодня исчерпан' : r.error === 'busy' ? 'Gemini сейчас занят — попробуй через минуту' : 'Не получилось, попробуй ещё раз') : (r.actions?.length ? `Запомнил фактов: ${r.actions.filter(a => a === 'запомнил').length || r.actions.length}` : (r.reply || 'Новых фактов не нашёл')));
      break;
    }
    case 'ai-del-mem': await sb.from('ai_memory').delete().eq('id', el.dataset.id); await loadMemory(); renderAI(); break;
    case 'block-del': { const b = store.data.schedule_blocks.find(x => x.id === el.dataset.id); if (b && confirm(`Удалить блок «${b.title}»?`)) { remove('schedule_blocks', b); logUser('block_del', `Удалён блок «${b.title}» ${b.start_time}–${b.end_time}`); closeModal(); } break; }
    case 'schedule-reset': if (confirm('Вернуть распорядок по умолчанию? Твои изменения в распорядке пропадут (галочки останутся).')) { resetSchedule(); logUser('schedule_reset', 'Распорядок возвращён к варианту по умолчанию'); } break;
    case 'sync-now': await flush(); await pull(); toast(store.queue.length ? 'Часть данных ждёт сети' : 'Всё синхронизировано'); break;
    case 'export': exportJSON(); break;
    case 'install': if (window.__installPrompt) window.__installPrompt.prompt(); else showInstall(); break;
    case 'install-later': lsSet('myday:install-later', Date.now()); closeModal(); break;
    case 'logout': if (confirm('Выйти из аккаунта?')) { $('#app').classList.add('leave'); setTimeout(() => sb.auth.signOut(), 160); } break;
    // ---- Пункт «Пользователи» и управление лимитами Gemini (владелец) ----
    case 'settings-users': if (!isOwner()) break; ui.settingsSub = 'users'; render(); window.scrollTo(0, 0); loadAdminUsers(true); break;
    case 'settings-back': ui.settingsSub = null; render(); window.scrollTo(0, 0); break;
    case 'admin-users-reload': loadAdminUsers(true); break;
    case 'admin-users-filter': adminUsers.filter = el.dataset.f || 'all'; render(); break;
    case 'admin-limit-modal': { const u = adminUsers.list.find(x => x.id === el.dataset.id); if (u) openLimitModal(u); break; }
    case 'admin-preset-limit': {
      const v = el.dataset.v; const chk = $('#lim-unlim'); const num = $('#lim-num');
      if (!chk || !num) break;
      if (v === 'inf') { chk.checked = true; num.disabled = true; }
      else { chk.checked = false; num.disabled = false; num.value = v; }
      document.querySelectorAll('[data-act="admin-preset-limit"]').forEach(b => b.classList.toggle('on', b.dataset.v === v));
      break;
    }
    case 'admin-limit-default': {
      const id = el.dataset.id; const note = $('#modal-form [name=note]')?.value || '';
      const r = await aiCall({ action: 'admin_set_limit', target_user_id: id, mode: 'default', note });
      if (!r.ok) { toast('Не удалось сбросить лимит'); break; }
      closeModal(); toast(`Установлен стандартный лимит (${adminUsers.defaultLimit}/день)`); loadAdminUsers(true); break;
    }
    case 'admin-quick-limit': {
      const r = await aiCall({ action: 'admin_set_limit', target_user_id: el.dataset.id, mode: el.dataset.mode || 'unlimited' });
      if (!r.ok) { toast('Не удалось обновить лимит'); break; }
      toast('Выдан бесконечный лимит ∞'); loadAdminUsers(true); break;
    }
    case 'admin-reset-usage': {
      const r = await aiCall({ action: 'admin_reset_usage', target_user_id: el.dataset.id });
      if (!r.ok) { toast('Не удалось сбросить счётчик'); break; }
      toast('Счётчик за сегодня обнулён'); loadAdminUsers(true); break;
    }
    // ---- Звонки и Web Push ----
    case 'push-enable': enablePush(); break;
    case 'push-later': lsSet('myday:push-later', Date.now()); closeModal(); break;
    case 'push-disable': disablePush(); break;
    case 'push-test': testServerPush(); break;
    case 'call-replay': {
      const m = ai.msgs[Number(el.dataset.idx)];
      if (m?.callNow) startIncomingCall({ id: 'live-' + Date.now(), kind: 'call', title: m.callNow.title, message: m.callNow.message, time: hm(nowInTZ().minutes) }, { manual: true });
      break;
    }
    case 'call-test':
      startIncomingCall({
        id: 'test', kind: 'call', title: 'ИИ-помощник', time: hm(nowInTZ().minutes),
        message: 'Привет! Это твой помощник из приложения Мой день. Звонок работает с живым голосом — когда попросишь меня позвонить, я предупрежу тебя о делах точно вовремя. Всё, на связи, удачи!',
      }, { manual: true });
      break;
    case 'call-new': openCallModal(); break;
    case 'call-edit': { const c = (store.data.ai_calls || []).find(x => x.id === el.dataset.id); if (c) openCallModal(c); break; }
    case 'call-del': { const c = (store.data.ai_calls || []).find(x => x.id === el.dataset.id); if (c && confirm(`Удалить звонок «${c.title}»?`)) { remove('ai_calls', c); logUser('call_del', `Удалён звонок ИИ «${c.title}»`); closeModal(); } break; }
    case 'call-now': {
      e.stopPropagation();
      const c = (store.data.ai_calls || []).find(x => x.id === el.dataset.id);
      if (c) { closeModal(); startIncomingCall(c, { manual: true }); }
      break;
    }
    case 'call-answer': answerCall(); break;
    case 'call-end': endCall({ smooth: true }); break;
    case 'call-repeat': replayOrUnmuteCall(); break;
    case 'call-snooze': if (callUI.active) snoozeCall(callUI.active, 5); break;
    case 'call-to-ai': {
      const msg = callUI.active ? `По звонку «${callUI.active.title}»: ` : '';
      endCall(); ai.pendingView = 'chat'; goTab('ai');
      setTimeout(() => { const q = $('#ai-q'); if (q && msg) { q.value = msg; q.focus(); } }, 220);
      break;
    }
  }
});

document.addEventListener('change', async e => {
  const el = e.target;
  if (el.dataset.pref) { const st = { ...(profile().settings || {}) }; st.letters = { ...lettersPrefs(), [el.dataset.pref]: el.checked }; save('profiles', { ...profile(), id: store.user.id, settings: st }); toast('Сохранено'); return; }
  if (el.dataset.aipref) {
    if (el.dataset.aipref === 'autoSpeak' && el.checked) unlockAiAudioCtx();
    saveAiPrefs({ [el.dataset.aipref]: el.checked });
    if (aiVoice.overlay) renderVoiceStudio();
    toast(el.checked ? 'Включено ✓' : 'Выключено');
    return;
  }
  if (el.id === 'settings-model' || el.id === 'ai-settings-model') { ai.model = el.value; lsSet('myday:ai-model', ai.model); toast(`Модель: ${modelName(ai.model)}`); return; }
  if (el.id === 'settings-call-voice') { lsSet('myday:call-voice', el.value); toast('Голос звонка обновлён — нажми «Проверить звонок»'); return; }
  if (el.id === 'ai-settings-voice' || el.id === 'vo-voice') {
    saveAiPrefs({ voiceName: el.value });
    lsSet('myday:call-voice', el.value);
    if (aiVoice.overlay) renderVoiceStudio();
    const lbl = (callVoices().find(([id]) => id === el.value)?.[1] || el.value).split('—')[0].trim();
    toast(`Голос ИИ: ${lbl}`);
    return;
  }
  if (el.id === 'vo-teacher') {
    const t = AI_TEACHERS.find(x => x.id === el.value);
    if (t) { saveAiPrefs({ teacher: t.id }); renderAI(); renderVoiceStudio(); toast(`Учитель: ${t.name}`); }
    return;
  }
  if (el.id === 'rem-repeat') { $('#rem-days').hidden = el.value === 'once'; $('#rem-date').hidden = el.value !== 'once'; return; }
  if (el.id === 'call-repeat') { $('#call-days').hidden = el.value === 'once'; $('#call-date').hidden = el.value !== 'once'; return; }
  if (el.id === 'lim-unlim') {
    const num = $('#lim-num'); if (num) num.disabled = el.checked;
    document.querySelectorAll('[data-act="admin-preset-limit"]').forEach(b => b.classList.toggle('on', el.checked ? b.dataset.v === 'inf' : (num && b.dataset.v === num.value)));
    return;
  }
  if (el.dataset.act === 'env-check') {
    const ok = toggleEnvCheck(el.dataset.id, el.dataset.date || today(), el.checked);
    if (ok) {
      navigator.vibrate?.(15);
      const box = el.parentElement?.querySelector('.box')?.getBoundingClientRect();
      if (box) burst(box.left + box.width / 2, box.top + box.height / 2);
      toast('Среда подготовлена (+20 сек трения) ✓');
    }
    return;
  }
  if (el.dataset.act === 'check') {
    const { date, key, area, min, m } = el.dataset;
    save('checks', { date, step_key: key, done: el.checked, area: area || null, minutes: Number(min) || 0, mandala: m || null });
    if (el.checked) {
      navigator.vibrate?.(15); const p = dayPlan(date);
      const box = el.parentElement?.querySelector('.box')?.getBoundingClientRect(); if (box) burst(box.left + box.width / 2, box.top + box.height / 2);
      if (p.total && p.done === p.total) { confetti(); }
      if (p.total && p.done === p.total) queueLetter({ title: 'День закрыт полностью! 🌟', sub: humanDate(date), icon: 'star', text: 'Ты сделал всё, что запланировал. Это и есть настоящая дисциплина: не ждать настроения, а просто делать. Отдохни сегодня вечером с чистой совестью — ты это заслужил.' });
      else showCheer(area);
      // серия: особое письмо на 3, 7, 14, 21, 30 дней
      if (date === today() && dayCounts(date)) {
        const st = streakInfo().streak; const k = `myday:ms:${store.user.id}:${st}`;
        if ([3, 7, 14, 21, 30, 50, 100].includes(st) && !lsGet(k, false)) { lsSet(k, true);
          queueLetter({ title: `${st} дней подряд! 🔥`, icon: 'flame', text: `Ты держишь ритм уже ${st} ${st < 5 ? 'дня' : 'дней'} подряд. Это уже не случайность — это привычка, и она делает тебя другим человеком. Мозг привыкает к успеху: каждый такой день делает следующий легче. Гордись собой — и продолжай.` }); }
      }
    }
  }
  if (el.id === 'import-file' && el.files[0]) {
    try { const n = await importJSON(el.files[0]); toast(`Импортировано записей: ${n}`); } catch (err) { toast('Не удалось прочитать файл: ' + err.message); }
    el.value = '';
  }
});

document.addEventListener('input', e => {
  const el = e.target;
  if (el.id === 'admin-users-q') {
    adminUsers.q = el.value;
    const box = $('#admin-users-list'); if (box) box.innerHTML = renderAdminUsersList();
    return;
  }
  if (el.id === 'lim-num') {
    const v = el.value.trim();
    document.querySelectorAll('[data-act="admin-preset-limit"]').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  }
});

document.addEventListener('submit', e => {
  const f = e.target; e.preventDefault();
  const fd = new FormData(f);
  if (f.id === 'auth-form') return onAuthSubmit(f);
  if (f.id === 'modal-form') return modalSubmit?.(fd);
  if (f.id === 'ai-form') { const t = fd.get('q'); if (!String(t || '').trim() && !ai.att.length) return; if (aiPrefs().autoSpeak) unlockAiAudioCtx(); f.reset(); return sendAI(t); }
  if (f.id === 'vo-text-form') { const t = String(fd.get('vq') || '').trim(); if (!t || ai.busy) return; unlockAiAudioCtx(); f.reset(); return sendAI(t, { fromVoice: true }); }
  if (f.id === 'ai-rules-form') { saveAiPrefs({ customRules: String(fd.get('customRules') || '').trim().slice(0, 600) }); toast('Правила для учителя сохранены ✓'); return; }
  if (f.id === 'mem-form') { const fact = String(fd.get('fact') || '').trim(); if (fact) { sb.from('ai_memory').insert({ user_id: store.user.id, fact: fact.slice(0, 300) }).then(async () => { await loadMemory(); renderAI(); toast('Запомнил'); }); } return; }
  if (f.id === 'journal-form') {
    save('journal', { date: f.dataset.date, went_well: fd.get('went_well'), went_bad: fd.get('went_bad'), gratitude: [0, 1, 2].map(i => fd.get('g' + i) || ''), tomorrow: [0, 1, 2].map(i => fd.get('t' + i) || '') });
    ui.journalOpen = false; toast('Дневник сохранён. Спокойной ночи 🌙');
  }
  if (f.id === 'review-form') {
    save('weekly_reviews', { week_start: f.dataset.week, days_done: Number(fd.get('days_done')), mock_score: fd.get('mock_score') ? Number(fd.get('mock_score')) : null, obstacles: fd.get('obstacles'), changes: fd.get('changes') });
    toast('Обзор недели сохранён');
  }
  if (f.id === 'profile-form') { save('profiles', { ...profile(), id: store.user.id, name: fd.get('name') }); toast('Сохранено'); }
});

document.querySelectorAll('[data-ic]').forEach(el => { el.innerHTML = icon(el.dataset.ic); });
function goTab(tab) {
  if (!tab) return;
  if (ui.tab === tab) {
    if (tab === 'ai') { ai.view = ai.pendingView || 'chat'; ai.pendingView = null; if (ai.view === 'memory') loadMemory().then(renderAI); else renderAI(); }
    else if (tab === 'settings' && ui.settingsSub) { ui.settingsSub = null; render(); window.scrollTo(0, 0); }
    else window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  if (tab === 'ai' && ui.tab && ui.tab !== 'ai') ui.prevTab = ui.tab;
  document.querySelectorAll('#nav button[data-tab]').forEach(b => { b.classList.toggle('active', b.dataset.tab === tab); b.classList.remove('active-m'); });
  const app = $('#app'); app.classList.add('leave');
  setTimeout(() => { ui.tab = tab; if (tab === 'today') ui.date = null; if (tab !== 'settings') ui.settingsSub = null; if (tab === 'settings' && ownerRole === null && navigator.onLine) checkOwnerRole(); ui.resetScroll = true; render(); app.classList.remove('leave'); }, 90);
  if (Date.now() - (store.pulledAt || 0) > 15000) setTimeout(() => pull(), 400); // свежие данные (например, изменённые помощником)
}
function exitAI() {
  closeAI();
  goTab(ui.prevTab && ui.prevTab !== 'ai' ? ui.prevTab : 'today');
}
document.querySelectorAll('#nav button[data-tab]').forEach(b => b.addEventListener('click', () => goTab(b.dataset.tab)));

// Волна (ripple) на всех кнопках
document.addEventListener('pointerdown', e => {
  const btn = e.target.closest('button, .btn, .link'); if (!btn || btn.disabled || btn.closest('#nav')) return;
  const r = btn.getBoundingClientRect(); const size = Math.max(r.width, r.height) * 2.2;
  const sp = document.createElement('span'); sp.className = 'ripple';
  sp.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
  btn.appendChild(sp); setTimeout(() => sp.remove(), 600);
}, { passive: true });
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('click', e => { if (e.target.id === 'letter' && (e.target.classList.contains('s3') || e.target.classList.contains('s4'))) closeLetter(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (aiVoice.overlay) return closeVoiceStudio({ keepAudio: false });
  if (!$('#modal').hidden) return closeModal();
  if ($('#letter')) return closeLetter();
  if (ui.tab === 'ai' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || '')) exitAI();
});
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); window.__installPrompt = e; if (installShown && !$('#modal').hidden && $('.install')) { installShown = false; closeModal(); maybeInstall(); } });

// ---------- ИИ-помощник (Gemini через Edge Function) ----------
const MODEL_NAMES = {
  auto: 'Авто (самая умная свободная)', 'gemini-4-hydrogen': 'Gemini 4 Hydrogen', 'gemini-4-carbon': 'Gemini 4 Carbon', 'gemini-4-argon': 'Gemini 4 Argon',
  'gemini-3.1-pro-preview': 'Gemini 3.1 Pro', 'gemini-3.8-flash': 'Gemini 3.8 Flash', 'gemini-3.7-flash': 'Gemini 3.7 Flash', 'gemini-3.6-flash': 'Gemini 3.6 Flash',
  'gemini-3.5-flash': 'Gemini 3.5 Flash', 'gemini-2.5-pro': 'Gemini 2.5 Pro', 'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite (резерв)', 'gemini-3.1-flash-lite': 'Gemini 3.1 Flash-Lite (резерв)',
};
const modelName = m => MODEL_NAMES[m] || m;
const ai = {
  open: false, view: 'chat', msgs: [], chats: [], memory: [], status: null, busy: false, pending: null, rec: null, loaded: false, q: '',
  chatFilter: lsGet('myday:ai-chat-filter', 'all'), // 'all' | teacherId
  chatGroup: lsGet('myday:ai-chat-group', 'teacher'), // 'teacher' | 'recent'
  collapsedGroups: lsGet('myday:ai-chat-collapsed', {}),
  att: [], urls: {}, // вложения к следующему сообщению; ссылки на просмотр файлов из истории
  // при каждом новом входе в приложение — новый чат (прошлые остаются в «Чаты»); при перезагрузке страницы во время работы чат сохраняется
  chatId: (() => { try { return sessionStorage.getItem('myday:ai-chat') || null; } catch { return null; } })(), model: lsGet('myday:ai-model', 'auto'),
};
const saveDraft = v => lsSet('myday:ai-draft', String(v || '').slice(0, 4000));
const loadDraft = () => String(lsGet('myday:ai-draft', '') || '');
const clearDraft = () => { try { localStorage.removeItem('myday:ai-draft'); } catch { /* */ } };
function saveInflightBackup(data) {
  if (!data?.text) return;
  lsSet('myday:ai-inflight', { text: String(data.text).slice(0, 4000), chatId: data.chatId || null, ts: Date.now() });
}
function getInflightBackup() {
  const x = lsGet('myday:ai-inflight', null);
  if (!x || !x.text || (Date.now() - (Number(x.ts) || 0)) > 86400000) return null;
  return x;
}
const clearInflightBackup = () => { try { localStorage.removeItem('myday:ai-inflight'); } catch { /* */ } };
let aiReqSeq = 0;
const AI_CHIPS = ['Позвони мне в 19:00 и предупреди о делах', 'Сегодня не могу заниматься', 'Что мне делать сейчас?', 'У меня появилась работа с 14:00 до 18:00 — перестрой день', 'Как прошла моя неделя?', 'Запомни: я работаю по субботам'];
async function aiCall(body) {
  const { data } = await sb.auth.getSession();
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 90000);
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/ai`, { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${data.session?.access_token}` }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok && !j.error) j.error = res.status === 401 ? 'auth' : res.status === 546 || res.status === 504 ? 'busy' : 'server';
    if (res.ok && !j.error && body.message && typeof j.reply !== 'string') j.error = 'server';
    return { ok: res.ok, status: res.status, ...j };
  } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'busy' : 'net' }; }
  finally { clearTimeout(timer); }
}
// Каждый шаг дня получает короткий номер (s1, s2…), чтобы ИИ мог отмечать выполненное
let aiSteps = {};
// Markdown ответа ИИ: заголовки, списки, цитаты, жирный/курсив, код, ссылки (всё экранировано)
function mdInline(t) {
  return t.replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<i>$2</i>').replace(/(^|\W)_([^_\s][^_]*?)_(?!\w)/g, '$1<i>$2</i>')
    .replace(/\$\\(?:rightarrow|to)\$/g, '→').replace(/\$\\leftarrow\$/g, '←')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
}
function mdRender(src) {
  const lines = esc(String(src || '')).split('\n'); const out = []; let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of lines) {
    const l = raw.replace(/\s+$/, '');
    let m;
    if (!l.trim()) { close(); continue; }
    if ((m = /^\s*(#{1,4})\s+(.*)$/.exec(l))) { close(); out.push(`<h${Math.min(6, m[1].length + 2)} class="md-h">${mdInline(m[2])}</h${Math.min(6, m[1].length + 2)}>`); continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) { close(); out.push('<hr>'); continue; }
    if ((m = /^\s*&gt;\s?(.*)$/.exec(l))) { close(); out.push(`<blockquote>${mdInline(m[1])}</blockquote>`); continue; }
    if ((m = /^(\s*)[-*•]\s+(.*)$/.exec(l))) {
      if (list === 'ol' && m[1].length >= 2) { out.push(`<li class="sub bul">${mdInline(m[2])}</li>`); continue; } // подпункт внутри нумерованного списка
      if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push(`<li class="${m[1].length >= 2 ? 'sub' : ''}">${mdInline(m[2])}</li>`); continue;
    }
    if ((m = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(l))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push(`<li value="${m[2]}" class="${m[1].length >= 2 ? 'sub' : ''}">${mdInline(m[3])}</li>`); continue; }
    if (list && /^\s{2,}\S/.test(l)) { out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, `<br>${mdInline(l.trim())}</li>`); continue; }
    close(); out.push(`<p>${mdInline(l)}</p>`);
  }
  close(); return out.join('');
}

function aiContext() {
  const t = today(); const out = []; aiSteps = {}; let n = 0;
  const ref = (d, x) => { const id = 's' + (++n); aiSteps[id] = { date: d, key: x.key, area: x.area || null, min: Number(x.min) || 0, m: x.m || null, t: String(x.t || '').slice(0, 80) }; return `${id}${isDone(d, x.key) ? '✓' : '☐'}`; };
  for (const d of [t, addDays(t, 1)]) {
    const p = dayPlan(d); const ov = overrideFor(d);
    out.push(`${d === t ? 'СЕГОДНЯ' : 'ЗАВТРА'} ${d} ${humanDate(d)}${ov ? (ov.mode === 'off' ? ' — день отдыха' : ' — особое расписание') : ''}:`);
    if (p.top.length) out.push('  Главные задачи: ' + p.top.map(x => `[${ref(d, x)}] ${x.t}`).join('; '));
    if (p.carried.length) out.push('  Перенесено с прошлых дней: ' + p.carried.map(x => `[${ref(d, x)}] ${x.t.slice(0, 80)}`).join('; '));
    p.rems.forEach(r => out.push(`  Напоминание [${ref(d, r)}] ${r.t} (id ${r.rem.id})`));
    callsFor(d).forEach(c => out.push(`  ${c.kind === 'notify' ? 'Уведомление' : 'Звонок'} ИИ ${c.time}: «${c.title}» — ${c.message.slice(0, 120)} (id ${c.id})`));
    p.items.forEach(i => { const done = i.steps.filter(x => isDone(d, x.key)).length; out.push(`  ${i.block.start_time}–${i.block.end_time} ${i.title}${i.block.task ? ` [дело id ${i.block.task.id}]` : ` [блок id ${i.block.id}]`} (${done}/${i.steps.length})${i.steps.length ? ': ' + i.steps.slice(0, 12).map(x => `[${ref(d, x)}] ${x.t.slice(0, 90)}`).join('; ') : ''}`); });
    out.push(`  Выполнено: ${Math.round(p.ratio * 100)}%`);
  }
  const r31 = rule31Info();
  const env = envItems();
  const ed = envDoneMap(t);
  const envDone = env.filter(x => ed[x.id]).length;
  const rules = ifThenList();
  out.push(`ПСИХОЛОГИЯ ВЫХОДА ИЗ КОМФОРТА СЕГОДНЯ:`);
  out.push(`  Правило 3:1: микродействий ${r31.actions}, сообщений ИИ ${r31.talks} (${r31.needFirst ? 'ещё не было ни одного микродействия сегодня!' : r31.status})`);
  out.push(`  Подготовка среды (20 сек): ${envDone}/${env.length}`);
  if (rules.length) out.push('  Программы «Если — То»: ' + rules.slice(0, 6).map(r => `ЕСЛИ ${r.trigger} → ТО ${r.action}`).join(' | '));
  return out.join('\n');
}
function chatTeacherId(c) {
  return c && AI_TEACHERS.some(t => t.id === c.teacher) ? c.teacher : 'brain';
}
async function loadChats() {
  let r = await sb.from('ai_chats').select('id,title,pinned,teacher,updated_at').order('pinned', { ascending: false }).order('updated_at', { ascending: false }).limit(200);
  if (r.error) r = await sb.from('ai_chats').select('id,title,pinned,updated_at').order('pinned', { ascending: false }).order('updated_at', { ascending: false }).limit(200);
  if (!r.error) ai.chats = (r.data || []).map(c => ({ ...c, teacher: chatTeacherId(c) }));
  if (ai.chatId && !ai.chats.some(c => c.id === ai.chatId)) setChat(null);
}
async function loadMessages() {
  if (!ai.chatId) { ai.msgs = []; return; }
  let r = await sb.from('ai_messages').select('role,content,model,teacher,actions,failed,sources,files,created_at').eq('chat_id', ai.chatId).order('created_at', { ascending: true }).limit(200);
  if (r.error) r = await sb.from('ai_messages').select('role,content,model,actions,failed,sources,files,created_at').eq('chat_id', ai.chatId).order('created_at', { ascending: true }).limit(200);
  ai.msgs = r.error ? [] : r.data || [];
  await signFiles(ai.msgs.flatMap(m => m.files || []));
}
async function loadMemory() {
  const r = await sb.from('ai_memory').select('id,fact,created_at').order('created_at', { ascending: false });
  ai.memory = r.error ? [] : r.data || [];
}
try { localStorage.removeItem('myday:ai-chat'); } catch { /* старый ключ */ }
function setChat(id) { if (id !== ai.chatId) ai.anchor = null; ai.chatId = id; try { id ? sessionStorage.setItem('myday:ai-chat', id) : sessionStorage.removeItem('myday:ai-chat'); } catch { /* */ } }
async function openAI(view) {
  ai.open = true; ai.view = view || ai.pendingView || 'chat'; ai.pendingView = null; renderAI();
  if (navigator.onLine && store.user) {
    const [st] = await Promise.all([aiCall({ action: 'status' }), loadChats()]);
    if (st && st.ok) { ai.status = st; if (st.owner) ownerRole = 'owner'; }
    // старые разговоры не открываем сами: каждый вход — новый чат, прошлые — во вкладке «Мои чаты»
    await Promise.all([ai.chatId ? loadMessages() : Promise.resolve(), loadMemory()]);
    ai.loaded = true; if (ai.open) renderAI();
  }
}
function closeAI() {
  ai.open = false;
  if (ai.rec) { try { ai.rec.stop(); } catch { /* */ } }
  if (aiVoice.overlay) closeVoiceStudio({ keepAudio: false });
  else stopAiVoice();
}
function aiLimitText() {
  const s = ai.status; if (!s) return '';
  const who = store.user?.email ? ` · ${store.user.email}` : '';
  if (s.owner || s.unlimited || s.limit === null) return '∞ без лимита' + who;
  if (s.limit === 0) return 'доступ ограничен владельцем' + who;
  if (s.limit != null) return `осталось ${fmtNum(Math.max(0, s.limit - (s.used || 0)))} из ${fmtNum(s.limit)} сегодня${who}`;
  return '';
}
const shortDate = iso => { const d = new Date(iso); const t = today(); const ds = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dushanbe' }).format(d);
  return ds === t ? new Intl.DateTimeFormat('ru', { timeZone: 'Asia/Dushanbe', hour: '2-digit', minute: '2-digit' }).format(d) : humanDate(ds).split(',')[0]; };

const VOICE_RATES = [0.85, 1, 1.15, 1.3, 1.5];
function aiPrefs() {
  const local = lsGet('myday:ai-prefs', {});
  const remote = profile().settings?.ai_prefs || {};
  const m = { ...DEFAULT_AI_PREFS, ...local, ...remote };
  if (!AI_TEACHERS.some(t => t.id === m.teacher)) m.teacher = 'brain';
  if (!['strict', 'balanced', 'gentle'].includes(m.strictness)) m.strictness = 'strict';
  if (!['auto', 'always', 'off'].includes(m.webMode)) m.webMode = 'auto';
  m.simpleExplain = m.simpleExplain !== false;
  m.quizAfter = m.quizAfter !== false;
  m.customRules = typeof m.customRules === 'string' ? m.customRules.slice(0, 600) : '';
  m.autoSpeak = !!m.autoSpeak;
  m.voiceAutoLoop = m.voiceAutoLoop !== false;
  const r = Number(m.voiceRate);
  m.voiceRate = VOICE_RATES.includes(r) ? r : 1;
  m.voiceLang = m.voiceLang === 'en-US' ? 'en-US' : 'ru-RU';
  m.voiceName = typeof m.voiceName === 'string' ? m.voiceName : '';
  return m;
}
function saveAiPrefs(patch) {
  const next = { ...aiPrefs(), ...patch };
  lsSet('myday:ai-prefs', next);
  saveSettingsPatch({ ai_prefs: next });
  return next;
}
function activeAiVoiceName() {
  const p = aiPrefs();
  const valid = callVoices().map(([id]) => id);
  if (p.voiceName && valid.includes(p.voiceName)) return p.voiceName;
  return getCallVoice();
}
function activeTeacher(id) {
  const tid = id || aiPrefs().teacher;
  return AI_TEACHERS.find(t => t.id === tid) || AI_TEACHERS[0];
}
function aiModeBadges(p) {
  const strictLbl = p.strictness === 'strict' ? 'Строгий' : p.strictness === 'balanced' ? 'Баланс' : 'Мягкий';
  const webLbl = p.webMode === 'always' ? 'Интернет: Всегда' : p.webMode === 'auto' ? 'Интернет: Авто' : 'Без интернета';
  return [
    strictLbl,
    p.simpleExplain ? 'Просто как ребёнку' : null,
    webLbl,
    p.autoSpeak ? 'Автоозвучка' : null,
    p.quizAfter ? 'С проверкой' : null,
  ].filter(Boolean);
}

function renderAiPlayerBar() {
  if (aiVoice.status === 'idle') return '';
  const t = activeTeacher(aiVoice.teacherId || aiPrefs().teacher);
  const total = Math.max(1, aiVoice.chunks.length);
  const cur = Math.min(total, aiVoice.chunkIdx + 1);
  const pct = aiVoice.status === 'loading' ? 12 : Math.round((cur / total) * 100);
  const stTxt = aiVoice.status === 'loading'
    ? 'Готовлю студийный голос…'
    : aiVoice.status === 'paused'
      ? `Пауза · часть ${cur} из ${total}`
      : (aiVoice.chunks[aiVoice.chunkIdx] || '').slice(0, 76);
  const rate = aiPrefs().voiceRate;
  return `<div class="ai-player ${aiVoice.status}" style="--tc:${t.color}">
    <div class="ai-player-ic">
      ${aiVoice.status === 'playing'
        ? '<span class="vo-eq on" aria-hidden="true"><i></i><i></i><i></i><i></i></span>'
        : icon(aiVoice.status === 'paused' ? 'pause' : 'volume', 'sm')}
    </div>
    <div class="ai-player-meta grow">
      <b>${esc(aiVoice.label || `Говорит ${t.short}`)}</b>
      <span class="ai-player-sub">${esc(stTxt)}${(aiVoice.chunks[aiVoice.chunkIdx] || '').length > 76 && aiVoice.status === 'playing' ? '…' : ''}</span>
    </div>
    <div class="ai-player-ctrls">
      <button type="button" class="ai-rate-btn" data-act="ai-voice-rate" title="Скорость речи">${rate}×</button>
      <button type="button" class="icon-btn sm ai-p-btn" data-act="ai-voice-toggle" aria-label="${aiVoice.status === 'playing' ? 'Пауза' : 'Продолжить'}" title="${aiVoice.status === 'playing' ? 'Пауза' : 'Продолжить'}">${icon(aiVoice.status === 'playing' ? 'pause' : 'play', 'sm')}</button>
      <button type="button" class="icon-btn sm ai-p-btn" data-act="ai-voice-open" aria-label="Открыть голосовой режим" title="Открыть на весь экран">${icon('waveform', 'sm')}</button>
      <button type="button" class="icon-btn sm ai-p-btn" data-act="ai-voice-stop" aria-label="Остановить" title="Остановить">${icon('x', 'sm')}</button>
    </div>
    <div class="ai-player-prog"><i style="width:${pct}%"></i></div>
  </div>`;
}

function renderAiMsgFoot(m, idx) {
  const canSpeak = m.role === 'model' && !m.error && !!(m.content && m.content.trim());
  const onThis = canSpeak && isVoiceOnMsg(m, idx);
  const st = onThis ? aiVoice.status : 'idle';
  const speakBtn = canSpeak ? `<button type="button" class="msg-speak ${st}" data-act="ai-speak" data-idx="${idx}" aria-label="${st === 'playing' ? 'Пауза' : st === 'paused' ? 'Продолжить' : 'Прослушать ответ'}">${st === 'playing'
    ? `<span class="vo-eq sm on" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span>Пауза</span>`
    : st === 'loading'
      ? `<span class="vo-spin" aria-hidden="true"></span><span>Готовлю голос…</span>`
      : st === 'paused'
        ? `${icon('play', 'sm')}<span>Продолжить</span>`
        : `${icon('volume', 'sm')}<span>Слушать</span>`}</button>${onThis && st !== 'idle' ? `<button type="button" class="msg-speak-stop" data-act="ai-voice-stop" aria-label="Остановить" title="Остановить">${icon('stop', 'sm')}</button>` : ''}` : '';
  const modelMeta = m.role === 'model' && (m.model || m.teacher) ? `<div class="msg-model">${esc([m.teacher ? activeTeacher(m.teacher).name : '', m.model ? modelName(m.model) : ''].filter(Boolean).join(' · '))}</div>` : '';
  if (!speakBtn && !modelMeta) return '';
  return `<div class="msg-foot"><div class="msg-foot-l">${speakBtn}</div>${modelMeta}</div>`;
}

function renderAI(opt = {}) {
  const el = $('#ai'); if (!el || el.hidden) return;
  const prevList = opt.keepScroll ? $('#ai-list') : null;
  const prevScroll = prevList ? prevList.scrollTop : null;
  const md = mdRender;
  const prefs = aiPrefs();
  const teacher = activeTeacher(prefs.teacher);
  const chat = ai.chats.find(c => c.id === ai.chatId);
  const models = ['auto', ...((ai.status?.models) || Object.keys(MODEL_NAMES).filter(k => k !== 'auto'))];
  const limTxt = aiLimitText();
  const subTitle = ai.view === 'chat'
    ? `${teacher.name}${limTxt ? ' · ' + limTxt : ''}`
    : (limTxt || 'Gemini');
  const isViewingPending = !!(ai.busy && ai.pending && ai.msgs === ai.pending.msgs);
  const showBusyBar = !!(ai.busy && ai.pending && (ai.view !== 'chat' || !isViewingPending));
  const busyBar = showBusyBar ? `<div class="ai-busy-bar">
      <span class="ai-busy-dots"><i></i><i></i><i></i></span>
      <span class="grow small"><b>Помощник отвечает в твоём чате…</b> Сообщение уже сохраняется.</span>
      <button type="button" class="btn small primary" data-act="ai-back-pending">Вернуться в чат</button>
    </div>` : '';
  const playerBar = renderAiPlayerBar();
  const head = `<div class="ai-head">
      <button class="btn small ai-exit-btn" data-act="ai-exit" aria-label="Выйти из помощника" title="Выйти">${icon('back', 'sm')}<span>Выйти</span></button>
      <div class="ai-av" style="--tc:${teacher.color}">${icon(teacher.icon)}</div>
      <div class="grow ai-title"><b>${esc(ai.view === 'chat' ? (chat?.title || teacher.name) : ai.view === 'settings' ? 'Настройки ИИ и учителя' : 'Помощник')}</b><div class="small muted">${esc(subTitle)}</div></div>
      <button class="btn small" data-act="ai-new" title="Новый чат">${icon('newChat')}<span class="lbl">Новый чат</span></button></div>
    <div class="ai-tabs" role="tablist">
      <button role="tab" class="${ai.view === 'chat' ? 'on' : ''}" data-act="ai-view" data-v="chat">${icon('sparkles', 'sm')} Чат</button>
      <button role="tab" class="${ai.view === 'chats' ? 'on' : ''}" data-act="ai-view" data-v="chats">${icon('chats', 'sm')} Чаты${ai.chats.length ? ` <i>${ai.chats.length}</i>` : ''}</button>
      <button role="tab" class="${ai.view === 'memory' ? 'on' : ''}" data-act="ai-view" data-v="memory">${icon('brain', 'sm')} Память${ai.memory.length ? ` <i>${ai.memory.length}</i>` : ''}</button>
      <button role="tab" class="${ai.view === 'settings' ? 'on' : ''}" data-act="ai-view" data-v="settings">${icon('sliders', 'sm')} Настройки</button>
    </div>${busyBar}`;

  if (ai.view === 'settings') {
    const hasCurMsgs = ai.msgs.length > 0;
    const curVoice = activeAiVoiceName();
    el.innerHTML = `${head}${playerBar}<div class="ai-side ai-settings">
      <div class="ai-set-intro">
        <div class="row gap">
          <span class="ai-av sm" style="--tc:${teacher.color}">${icon(teacher.icon)}</span>
          <div class="grow">
            <b>7 учителей и «Главный Мозг» программы</b>
            <div class="small muted">Переключение учителя сохраняет твой текущий чат — настройки синхронизируются на всех устройствах.</div>
          </div>
        </div>
      </div>

      <div class="t-grid">
        ${AI_TEACHERS.map(t => {
          const on = t.id === prefs.teacher;
          return `<div class="t-card ${on ? 'on' : ''}" style="--tc:${t.color}" data-act="ai-teacher-pick" data-id="${t.id}" role="button" tabindex="0">
            <div class="t-top">
              <span class="t-ic">${icon(t.icon)}</span>
              <div class="grow t-head-txt">
                <b>${esc(t.name)}</b>
                <span class="t-badge">${esc(t.badge)}</span>
              </div>
              ${on ? `<span class="t-active-pill">${icon('check', 'sm')} Выбран</span>` : ''}
            </div>
            <p class="t-desc">${esc(t.desc)}</p>
            <div class="t-tags">${t.criteria.map(c => `<span>${esc(c)}</span>`).join('')}</div>
            <div class="t-foot">
              ${ai.busy
                ? `<button type="button" class="btn small ${on ? 'primary' : ''}" data-act="ai-teacher-use" data-id="${t.id}">${icon('sparkles', 'sm')} Выбрать и вернуться в чат</button>`
                : hasCurMsgs
                  ? `<button type="button" class="btn small ghost" data-act="ai-teacher-start" data-id="${t.id}">Новый чат</button><button type="button" class="btn small ${on ? 'primary' : ''}" data-act="ai-teacher-use" data-id="${t.id}">${icon('sparkles', 'sm')} В текущем чате</button>`
                  : `<button type="button" class="btn small ${on ? 'primary' : ''}" data-act="ai-teacher-start" data-id="${t.id}">${icon('sparkles', 'sm')} Начать урок</button>`}
            </div>
          </div>`;
        }).join('')}
      </div>

      <div class="ai-set-grid">
        <div class="card ai-set-card">
          <h3 class="h-ic">${icon('shield', 'sm')} Характер и стиль обучения</h3>
          <div class="small muted mb6">Уровень строгости и критики</div>
          <div class="seg">
            ${[['strict', 'Строгий'], ['balanced', 'Баланс'], ['gentle', 'Мягкий']].map(([k, v]) => `<button type="button" class="${prefs.strictness === k ? 'on' : ''}" data-act="ai-pref-strict" data-v="${k}">${v}</button>`).join('')}
          </div>
          <p class="small muted">${prefs.strictness === 'strict'
            ? 'Без поддакивания и «ты прав»: глубокая проверка логики, фактов и ошибок. Прямо оспаривает слабые идеи и находит всё, что ты упустил.'
            : prefs.strictness === 'balanced'
              ? 'Без поддакивания: честная проверка по критериям и разбор всех ошибок в деловом тоне.'
              : 'Спокойный разбор шаг за шагом без жёсткого давления, но с точной проверкой каждой ошибки (без согласия с неверными идеями).'}</p>
          <label class="chk ai-pref-chk"><input type="checkbox" data-aipref="simpleExplain" ${prefs.simpleExplain ? 'checked' : ''}>
            <span><b>Объяснять простым языком (как ребёнку)</b><small class="muted">Сначала простая жизненная аналогия и суть без заумных слов (метод Фейнмана), потом термины и практика.</small></span>
          </label>
          <label class="chk ai-pref-chk"><input type="checkbox" data-aipref="quizAfter" ${prefs.quizAfter ? 'checked' : ''}>
            <span><b>Мини-проверка в конце каждого урока</b><small class="muted">Учитель даёт 1–2 вопроса или задачу на закрепление, чтобы тема усвоилась по-настоящему.</small></span>
          </label>
        </div>

        <div class="card ai-set-card">
          <h3 class="h-ic">${icon('globe', 'sm')} Мозг программы и интернет</h3>
          <div class="small muted mb6">Поиск данных в интернете и чтение ссылок</div>
          <div class="seg">
            ${[['auto', 'Авто'], ['always', 'Всегда искать'], ['off', 'Выкл']].map(([k, v]) => `<button type="button" class="${prefs.webMode === k ? 'on' : ''}" data-act="ai-pref-web" data-v="${k}">${v}</button>`).join('')}
          </div>
          <p class="small muted">${prefs.webMode === 'always'
            ? 'Перед каждым учебным и фактическим ответом ИИ проверяет свежие данные в интернете и прикладывает источники.'
            : prefs.webMode === 'auto'
              ? 'ИИ сам ищет в интернете, когда нужны свежие факты, материалы, правила IELTS, документация CS, исследования или требования вузов.'
              : 'Поиск в сети выключен — ИИ отвечает только по своим знаниям и данным приложения.'}</p>
          <div class="ai-knows mt10"><b>Что умеет «Главный Мозг»</b>
            <ul class="small">
              <li>Искать любую информацию в интернете и открывать присланные ссылки</li>
              <li>Объяснять любые темы простым языком — до уровня, понятного ребёнку</li>
              <li>Говорить вслух живым голосом, пока ты слушаешь, и вести голосовой диалог</li>
              <li>Читать фото, рукописи эссе, аудио Speaking, PDF, Word и код</li>
            </ul>
          </div>
        </div>
      </div>

      <div class="card ai-set-card">
        <h3 class="h-ic">${icon('headphones', 'sm')} Голос и прослушивание ИИ</h3>
        <p class="small muted">ИИ говорит живым студийным голосом (Gemini Neural TTS) на русском и английском — можно слушать ответы прямо в чате или открыть полноэкранный «Голосовой режим».</p>
        <div class="row gap wrap mt6">
          <button type="button" class="btn small primary" data-act="ai-voice-open">${icon('waveform', 'sm')} Открыть голосовой режим</button>
          <button type="button" class="btn small" data-act="ai-voice-test">${icon('volume', 'sm')} Прослушать голос</button>
        </div>
        <label class="small muted mt10" for="ai-settings-voice" style="display:block">Голос учителя</label>
        <select id="ai-settings-voice" class="mt6">${callVoices().map(([id, label]) => `<option value="${id}" ${id === curVoice ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>
        <div class="small muted mt10 mb6">Скорость речи</div>
        <div class="seg">
          ${VOICE_RATES.map(r => `<button type="button" class="${prefs.voiceRate === r ? 'on' : ''}" data-act="ai-voice-rate" data-v="${r}">${r}×</button>`).join('')}
        </div>
        <div class="small muted mt10 mb6">Язык микрофона (распознавание твоей речи)</div>
        <div class="seg">
          <button type="button" class="${prefs.voiceLang === 'ru-RU' ? 'on' : ''}" data-act="ai-voice-lang" data-v="ru-RU">Русский</button>
          <button type="button" class="${prefs.voiceLang === 'en-US' ? 'on' : ''}" data-act="ai-voice-lang" data-v="en-US">English (IELTS)</button>
        </div>
        <label class="chk ai-pref-chk mt10"><input type="checkbox" data-aipref="autoSpeak" ${prefs.autoSpeak ? 'checked' : ''}>
          <span><b>Автоматически озвучивать ответы ИИ в чате</b><small class="muted">Как только учитель ответит — он сразу начнёт говорить вслух, чтобы ты мог слушать.</small></span>
        </label>
        <label class="chk ai-pref-chk"><input type="checkbox" data-aipref="voiceAutoLoop" ${prefs.voiceAutoLoop ? 'checked' : ''}>
          <span><b>Автодиалог в голосовом режиме</b><small class="muted">Когда ИИ договорит, микрофон сам включится снова — удобно для тренировок IELTS Speaking и живых уроков.</small></span>
        </label>
      </div>

      <div class="card ai-set-card">
        <h3 class="h-ic">${icon('cpu', 'sm')} Модель и личные правила</h3>
        <label class="small muted" for="ai-settings-model">Модель Gemini</label>
        <select id="ai-settings-model" class="mt6">${models.map(m => `<option value="${m}" ${m === ai.model ? 'selected' : ''}>${esc(modelName(m))}</option>`).join('')}</select>
        <form id="ai-rules-form" class="form mt10">
          <label>Свои правила для всех учителей (необязательно)
            <textarea name="customRules" rows="3" maxlength="600" placeholder="Например: «Всегда давай таблицу ошибок и исправленную версию на Band 7.5», «Объясняй на примерах из реальной жизни»">${esc(prefs.customRules)}</textarea>
          </label>
          <div class="row gap wrap">
            <button type="submit" class="btn small primary">Сохранить правила</button>
            <button type="button" class="btn small ghost" data-act="ai-pref-reset">Сбросить настройки ИИ</button>
          </div>
        </form>
      </div>
    </div>`;
    return;
  }

  if (ai.view === 'chats') {
    const q = ai.q.trim().toLowerCase();
    const validFilter = ai.chatFilter === 'all' || AI_TEACHERS.some(t => t.id === ai.chatFilter) ? ai.chatFilter : 'all';
    const filterTeacher = validFilter === 'all' ? null : activeTeacher(validFilter);
    const groupMode = ai.chatGroup === 'recent' ? 'recent' : 'teacher';
    const counts = Object.fromEntries(AI_TEACHERS.map(t => [t.id, 0]));
    ai.chats.forEach(c => { const tid = chatTeacherId(c); counts[tid] = (counts[tid] || 0) + 1; });
    const searchFiltered = ai.chats.filter(c => {
      if (!q) return true;
      const t = activeTeacher(chatTeacherId(c));
      return c.title.toLowerCase().includes(q) || t.name.toLowerCase().includes(q) || t.short.toLowerCase().includes(q);
    });
    const list = filterTeacher ? searchFiltered.filter(c => chatTeacherId(c) === filterTeacher.id) : searchFiltered;
    const renderChatItem = (c, showTag) => {
      const ct = activeTeacher(chatTeacherId(c));
      return `<div class="chat-item ${c.id === ai.chatId ? 'cur' : ''} ${c.pinned ? 'pinned' : ''}" style="--tc:${ct.color}">
          <button class="chat-open" data-act="ai-open-chat" data-id="${c.id}">
            ${c.pinned ? icon('pin', 'sm pinned-ic') : (showTag ? `<span class="chat-t-dot">${icon(ct.icon, 'sm')}</span>` : icon('chats', 'sm'))}
            <span class="grow chat-open-txt">
              <span class="chat-open-title">${esc(c.title)}</span>
              <span class="chat-open-sub">${showTag ? `<span class="chat-t-tag">${esc(ct.short)}</span>` : ''}<span class="small muted chat-open-date">${shortDate(c.updated_at)}</span></span>
            </span>
          </button>
          <button class="icon-btn sm" data-act="ai-chat-move" data-id="${c.id}" aria-label="Перенести в папку учителя" title="Перенести к другому учителю">${icon('folder')}</button>
          <button class="icon-btn sm ${c.pinned ? 'on' : ''}" data-act="ai-pin" data-id="${c.id}" aria-label="${c.pinned ? 'Открепить' : 'Закрепить'}" title="${c.pinned ? 'Открепить' : 'Закрепить'}">${icon('pin')}</button>
          <button class="icon-btn sm" data-act="ai-rename" data-id="${c.id}" aria-label="Переименовать" title="Переименовать">${icon('edit')}</button>
          <button class="icon-btn sm" data-act="ai-del-chat" data-id="${c.id}" aria-label="Удалить" title="Удалить">${icon('trash')}</button>
        </div>`;
    };

    let bodyHtml = '';
    if (filterTeacher) {
      bodyHtml = `<div class="chat-focus-head" style="--tc:${filterTeacher.color}">
          <span class="chat-g-ic">${icon(filterTeacher.icon, 'sm')}</span>
          <div class="grow">
            <b>${esc(filterTeacher.name)}</b>
            <div class="small muted">${list.length ? `Чатов в папке: ${list.length}` : 'Пока нет чатов в этой папке'}</div>
          </div>
          <button type="button" class="btn small ghost" data-act="ai-chat-filter" data-f="all">Все учителя</button>
        </div>
        <div class="chat-list">${list.map(c => renderChatItem(c, false)).join('') || `<div class="chat-empty-box">
          <p class="muted small">${q ? `По запросу «${esc(ai.q)}» в папке «${esc(filterTeacher.short)}» ничего не найдено.` : `В папке «${esc(filterTeacher.name)}» пока пусто — начни первый урок!`}</p>
          ${!q ? `<button type="button" class="btn small primary" data-act="ai-new-for-teacher" data-id="${filterTeacher.id}">${icon('newChat', 'sm')} Начать чат · ${esc(filterTeacher.short)}</button>` : ''}
        </div>`}</div>`;
    } else if (groupMode === 'teacher') {
      const byTeacher = new Map();
      list.forEach(c => {
        const tid = chatTeacherId(c);
        if (!byTeacher.has(tid)) byTeacher.set(tid, []);
        byTeacher.get(tid).push(c);
      });
      const filled = AI_TEACHERS
        .filter(t => (byTeacher.get(t.id) || []).length > 0)
        .map(t => {
          const items = byTeacher.get(t.id);
          const latest = items.reduce((mx, x) => (!mx || String(x.updated_at || '') > mx ? String(x.updated_at || '') : mx), '');
          const hasCur = items.some(x => x.id === ai.chatId);
          return { t, items, latest, hasCur };
        })
        .sort((a, b) => String(b.latest).localeCompare(String(a.latest)));
      const emptyTeachers = !q ? AI_TEACHERS.filter(t => !counts[t.id]) : [];
      bodyHtml = filled.length
        ? `<div class="chat-groups">${filled.map(({ t, items, hasCur }) => {
            const collapsed = !q && !!ai.collapsedGroups?.[t.id];
            return `<section class="chat-group ${collapsed ? 'collapsed' : ''} ${hasCur ? 'has-cur' : ''}" style="--tc:${t.color}" data-teacher-group="${t.id}">
              <div class="chat-g-head">
                <button type="button" class="chat-g-toggle" data-act="ai-group-toggle" data-id="${t.id}" aria-expanded="${!collapsed}">
                  <span class="chat-g-ic">${icon(t.icon, 'sm')}</span>
                  <span class="chat-g-name grow"><b>${esc(t.name)}</b><span class="chat-g-cnt">${items.length}</span></span>
                  <span class="chat-g-chev">${icon(collapsed ? 'chevR' : 'chevD', 'sm')}</span>
                </button>
                <button type="button" class="icon-btn sm chat-g-add" data-act="ai-new-for-teacher" data-id="${t.id}" aria-label="Новый чат · ${esc(t.name)}" title="Новый чат · ${esc(t.name)}">${icon('plus', 'sm')}</button>
              </div>
              ${collapsed ? '' : `<div class="chat-list">${items.map(c => renderChatItem(c, false)).join('')}</div>`}
            </section>`;
          }).join('')}</div>`
        : `<p class="muted small center">${q ? 'Ничего не найдено' : 'Пока нет чатов — начни новый разговор.'}</p>`;
      if (emptyTeachers.length) {
        bodyHtml += `<div class="chat-empty-teachers">
          <div class="small muted">Другие учителя — начни первый чат:</div>
          <div class="chat-et-row">${emptyTeachers.map(t => `<button type="button" class="chat-et-pill" style="--tc:${t.color}" data-act="ai-new-for-teacher" data-id="${t.id}">${icon(t.icon, 'sm')}<span>${esc(t.short)}</span>${icon('plus', 'sm')}</button>`).join('')}</div>
        </div>`;
      }
    } else {
      bodyHtml = `<div class="chat-list">${list.map(c => renderChatItem(c, true)).join('') || `<p class="muted small center">${q ? 'Ничего не найдено' : 'Пока нет чатов — начни новый разговор.'}</p>`}</div>`;
    }

    el.innerHTML = `${head}${playerBar}<div class="ai-side">
      <div class="chat-bar">
        <label class="ai-search grow">${icon('search', 'sm')}<input id="ai-search" placeholder="Поиск по чатам или учителям" value="${esc(ai.q)}"></label>
        <div class="chat-mode-seg" role="group" aria-label="Сортировка чатов">
          <button type="button" class="${groupMode === 'teacher' ? 'on' : ''}" data-act="ai-chat-group" data-g="teacher" title="Сгруппировать по папкам учителей">${icon('folder', 'sm')}<span>Учителя</span></button>
          <button type="button" class="${groupMode === 'recent' ? 'on' : ''}" data-act="ai-chat-group" data-g="recent" title="Все чаты по дате">${icon('chats', 'sm')}<span>По дате</span></button>
        </div>
      </div>
      <div class="chat-t-strip" role="tablist" aria-label="Фильтр по учителям">
        <button type="button" role="tab" aria-selected="${validFilter === 'all'}" class="chat-t-pill ${validFilter === 'all' ? 'on' : ''}" data-act="ai-chat-filter" data-f="all"><span>Все</span><i>${ai.chats.length}</i></button>
        ${AI_TEACHERS.map(t => `<button type="button" role="tab" aria-selected="${validFilter === t.id}" class="chat-t-pill ${validFilter === t.id ? 'on' : ''} ${!counts[t.id] ? 'zero' : ''}" style="--tc:${t.color}" data-act="ai-chat-filter" data-f="${t.id}">${icon(t.icon, 'sm')}<span>${esc(t.short)}</span><i>${counts[t.id] || 0}</i></button>`).join('')}
      </div>
      ${filterTeacher
        ? `<button class="btn primary wide chat-new-cta" style="--tc:${filterTeacher.color}" data-act="ai-new-for-teacher" data-id="${filterTeacher.id}">${icon('newChat')} Новый чат · ${esc(filterTeacher.name)}</button>`
        : `<button class="btn primary wide" data-act="ai-new">${icon('newChat')} Новый чат · ${esc(teacher.short)}</button>`}
      ${bodyHtml}
    </div>`;
    const si = $('#ai-search'); si?.addEventListener('input', () => { ai.q = si.value; const pos = si.selectionStart; renderAI(); const n = $('#ai-search'); n.focus(); n.setSelectionRange(pos, pos); });
    return;
  }
  if (ai.view === 'memory') {
    el.innerHTML = `${head}${playerBar}<div class="ai-side">
      <p class="small muted">Здесь не переписка, а <b>факты о тебе</b>, которые помощник помнит во всех чатах. Переписка — во вкладке «Чаты».</p>
      <button class="btn primary wide" data-act="ai-distill" ${ai.busy ? 'disabled' : ''}>${icon('brain')} ${ai.busy ? 'Читаю твои чаты…' : 'Собрать память из чатов'}</button>
      <form id="mem-form" class="row gap"><input name="fact" placeholder="Например: «Работаю в субботу с 9 до 14»" maxlength="300" required><button class="btn primary" type="submit" aria-label="Добавить">${icon('plus')}</button></form>
      <div class="chat-list">${ai.memory.map(m => `<div class="chat-item mem"><span class="grow">${esc(m.fact)}</span><span class="small muted">${shortDate(m.created_at)}</span>
        <button class="icon-btn sm" data-act="ai-del-mem" data-id="${m.id}" aria-label="Удалить" title="Забыть">${icon('trash')}</button></div>`).join('') || '<p class="muted small center">Пока пусто. Нажми «Собрать память из моих чатов» или скажи помощнику: «Запомни, что я встаю в 6:30».</p>'}</div>
      <div class="ai-knows"><b>Что помощник видит всегда, без памяти</b>
        <ul class="small"><li>Распорядок: ${store.data.schedule_blocks.filter(b => !b.deleted).length} блоков</li><li>Напоминания: ${store.data.reminders.length}</li>
        <li>Дневник и задачи за последнюю неделю</li><li>Выполненные шаги и прогресс</li>${isIelts() ? `<li>Пробники IELTS: ${store.data.mock_tests.length}, вузы: ${store.data.universities.length}</li>` : ''}<li>План на сегодня и завтра</li></ul></div>
    </div>`;
    return;
  }
  const r31 = rule31Info();
  const tgt = currentActionTarget();
  const r31Nudge = r31.needFirst && !ui.r31Dismissed ? `<div class="ai-r31">
      <div class="ai-r31-t"><b>Правило 3:1: сначала 1 микродействие → потом чат</b><span>Чтобы мозг получал дофамин от дел, а не от планирования, сделай 1 галочку или 2 минуты.</span></div>
      <div class="ai-r31-acts">
        <button type="button" class="btn small primary" data-act="timer-start" data-min="2" data-area="${esc(tgt.area)}" data-label="${esc(tgt.label)}">${icon('bolt', 'sm')} Старт 2 мин</button>
        <button type="button" class="btn small" data-act="ai-exit">К шагам дня</button>
        <button type="button" class="icon-btn sm" data-act="r31-dismiss" aria-label="Скрыть">${icon('x', 'sm')}</button>
      </div>
    </div>` : '';
  const inflight = !ai.busy ? getInflightBackup() : null;
  const recoverBar = inflight ? `<div class="ai-recover">
      <div class="ai-r31-t">
        <b>Сохранено неотправленное сообщение (${esc(shortDate(new Date(inflight.ts).toISOString()))})</b>
        <span>«${esc(inflight.text.slice(0, 140))}${inflight.text.length > 140 ? '…' : ''}»</span>
      </div>
      <div class="ai-r31-acts">
        <button type="button" class="btn small primary" data-act="ai-recover-send">${icon('refresh', 'sm')} Отправить</button>
        <button type="button" class="btn small" data-act="ai-recover-fill">В поле</button>
        <button type="button" class="icon-btn sm" data-act="ai-recover-drop" aria-label="Скрыть">${icon('x', 'sm')}</button>
      </div>
    </div>` : '';
  const lastMsg = ai.msgs[ai.msgs.length - 1];
  const needsAnswerBar = !ai.busy && lastMsg && lastMsg.role === 'user' ? `<div class="ai-unanswered">
      <span class="small muted grow">Помощник ещё не ответил на это сообщение.</span>
      <button type="button" class="btn small primary" data-act="ai-retry-last">${icon('refresh', 'sm')} Получить ответ</button>
    </div>` : '';
  const chips = teacher.chips?.length ? teacher.chips : AI_CHIPS;
  const badges = aiModeBadges(prefs);
  el.innerHTML = `${head}
    <div class="ai-model">
      <label class="ai-t-sel" style="--tc:${teacher.color}" title="Переключить учителя (текущий чат сохранится)">
        <span class="ai-t-sel-ic">${icon(teacher.icon, 'sm')}</span>
        <select id="ai-teacher" aria-label="Учитель">${AI_TEACHERS.map(t => `<option value="${t.id}" ${t.id === teacher.id ? 'selected' : ''}>${esc(t.short)}</option>`).join('')}</select>
      </label>
      <button type="button" class="icon-btn sm ai-set-btn" data-act="ai-view" data-v="settings" aria-label="Настройки учителей и ИИ" title="Все 7 учителей и настройки ИИ">${icon('sliders', 'sm')}</button>
      <span class="ai-model-ic">${icon('cpu', 'sm')}</span>
      <select id="ai-model" aria-label="Модель">${models.map(m => `<option value="${m}" ${m === ai.model ? 'selected' : ''}>${esc(modelName(m))}</option>`).join('')}</select>
      <span class="grow"></span>
      <button type="button" class="ai-auto-tts ${prefs.autoSpeak ? 'on' : ''}" data-act="ai-auto-tts" aria-pressed="${prefs.autoSpeak}" title="${prefs.autoSpeak ? 'Автоозвучка ответов включена (нажми, чтобы выключить)' : 'Включить автоозвучку ответов ИИ'}">${icon(prefs.autoSpeak ? 'volume' : 'volumeOff', 'sm')}<span>${prefs.autoSpeak ? 'Голос вкл' : 'Голос'}</span></button>
      <span class="r31-pill ${r31.balanced ? 'ok' : (r31.needFirst ? 'warn' : '')}" title="Правило 3:1: микродействий к сообщениям ИИ сегодня">3:1 · ${r31.actions} / ${r31.talks}</span>
    </div>
    ${playerBar}
    ${recoverBar}
    ${r31Nudge}
    <div class="ai-list" id="ai-list">
      ${!ai.msgs.length ? `<div class="ai-hello">
        <div class="ai-big" style="--tc:${teacher.color}">${icon(teacher.icon)}</div>
        <b>${esc(teacher.name)}</b>
        <div class="ai-hello-badges">${badges.map(b => `<span>${esc(b)}</span>`).join('')}</div>
        <p class="muted small">${esc(teacher.hello)}</p>
        <div class="ai-hello-voice">
          <button type="button" class="btn small primary ai-voice-cta" style="--tc:${teacher.color}" data-act="ai-voice-open">${icon('waveform', 'sm')} Голосовой режим — ИИ говорит, ты слушаешь</button>
        </div>
        <div class="ai-t-strip" role="group" aria-label="Быстрый выбор учителя">
          ${AI_TEACHERS.map(t => `<button type="button" class="ai-t-chip ${t.id === teacher.id ? 'on' : ''}" style="--tc:${t.color}" data-act="ai-teacher-pick" data-id="${t.id}">${icon(t.icon, 'sm')}<span>${esc(t.short)}</span></button>`).join('')}
        </div>
      </div>` : ''}
      ${ai.msgs.map((m, idx) => `<div class="msg ${m.role} ${m.error ? 'err' : ''}${m.role === 'model' && !m.error && isVoiceOnMsg(m, idx) && aiVoice.status === 'playing' ? ' speaking' : ''}">${m.files?.length ? msgFiles(m.files) : ''}${m.content ? md(m.content) : ''}${m.actions?.length || m.failed?.length ? `<ul class="acts">${(m.actions || []).map(a => `<li>${icon('check', 'sm')} ${esc(a)}</li>`).join('')}${(m.failed || []).map(a => `<li class="fail">⚠️ ${esc(a)}</li>`).join('')}</ul>` : ''}${m.retry ? `<div class="msg-cta"><button type="button" class="btn primary small" data-act="ai-retry" data-idx="${idx}" ${ai.busy ? 'disabled' : ''}>${icon('refresh', 'sm')} Повторить отправку</button></div>` : ''}${m.needPush && !pushState.subscribed ? `<div class="msg-cta"><button class="btn primary small" data-act="push-enable" ${pushState.busy ? 'disabled' : ''}>${icon('bell', 'sm')} Разрешить звонки и уведомления</button></div>` : ''}${m.callNow ? `<div class="msg-cta"><button class="btn small" data-act="call-replay" data-idx="${idx}">${icon('phoneCall', 'sm')} Повторить звонок</button></div>` : ''}${m.sources?.length ? `<div class="msg-src"><b>Источники</b>${m.sources.map(x => { let host = ''; try { host = new URL(x.url).hostname.replace(/^www\./, ''); } catch { /* */ } return /^https?:/i.test(x.url) ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title || host)}<span>${esc(host)}</span></a>` : ''; }).join('')}</div>` : ''}${renderAiMsgFoot(m, idx)}</div>`).join('')}
      ${needsAnswerBar}
      ${isViewingPending ? '<div class="msg model typing"><i></i><i></i><i></i></div>' : ''}
    </div>
    ${ai.msgs.length < 2 && !ai.busy ? `<div class="ai-chips">${chips.map(q => `<button class="chip" data-act="ai-chip" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>` : ''}
    <div id="ai-att" class="ai-att"></div>
    <form id="ai-form" class="ai-form"><button type="button" class="icon-btn clip" data-act="ai-attach" aria-label="Прикрепить фото или файл" ${ai.busy ? 'disabled' : ''}>${icon('clip')}</button>
      <input type="file" id="ai-file" multiple hidden accept="${ATT_ACCEPT}"><textarea id="ai-q" name="q" rows="1" maxlength="4000" placeholder="${navigator.onLine ? `Спроси: ${teacher.short}…` : 'Нужен интернет'}" ${ai.busy ? 'disabled' : ''}></textarea>
      ${(window.SpeechRecognition || window.webkitSpeechRecognition) ? `<button type="button" class="icon-btn mic ${ai.rec ? 'on' : ''}" data-act="ai-mic" aria-label="Надиктовать текстом" title="Надиктовать (${prefs.voiceLang === 'en-US' ? 'EN' : 'RU'})">${icon('mic')}</button>` : ''}
      <button type="button" class="icon-btn voice-live-btn ${aiVoice.status === 'playing' || aiVoice.overlay ? 'on' : ''}" data-act="ai-voice-open" aria-label="Голосовой режим: ИИ говорит, ты слушаешь" title="Голосовой режим — ИИ говорит, ты слушаешь">${icon('waveform')}</button>
      <button class="btn primary send" type="submit" ${ai.busy ? 'disabled' : ''} aria-label="Отправить">${icon('send')}</button></form>`;
  const list = $('#ai-list');
  if (prevScroll != null) {
    list.scrollTop = prevScroll;
  } else {
    list.scrollTop = list.scrollHeight;
    // длинный новый ответ — показываем с начала, а не с конца (пока человек сам не начнёт листать)
    if (ai.anchor != null) {
      const msgs = list.querySelectorAll('.msg'); const last = msgs[ai.anchor + 1]; const target = msgs[ai.anchor];
      if (last && target && last.offsetHeight > list.clientHeight * 0.6) list.scrollTop += target.getBoundingClientRect().top - list.getBoundingClientRect().top - 8;
      const drop = () => { ai.anchor = null; }; ['wheel', 'touchstart', 'keydown'].forEach(ev => list.addEventListener(ev, drop, { once: true, passive: true }));
    }
  }
  const ta = $('#ai-q');
  if (ta) {
    const draft = loadDraft();
    if (draft) { ta.value = draft; ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; }
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#ai-form').requestSubmit(); } });
    ta.addEventListener('paste', e => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); addAttachments(fs); } });
    ta.addEventListener('input', () => { saveDraft(ta.value); ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; });
  }
  $('#ai-file')?.addEventListener('change', e => { addAttachments([...e.target.files]); e.target.value = ''; });
  renderAtt();
  $('#ai-teacher')?.addEventListener('change', e => {
    const t = AI_TEACHERS.find(x => x.id === e.target.value); if (!t) return;
    saveAiPrefs({ teacher: t.id });
    renderAI({ keepScroll: true });
    toast(`Учитель: ${t.name} (чат сохранён)`);
  });
  $('#ai-model')?.addEventListener('change', e => { ai.model = e.target.value; lsSet('myday:ai-model', ai.model); toast(`Модель: ${modelName(ai.model)}`); });
}
// ---------- Вложения в чате ИИ: фото, PDF, аудио, видео, текст, Word ----------
const ATT_ACCEPT = 'image/*,application/pdf,audio/*,video/mp4,video/quicktime,video/webm,text/plain,text/csv,text/markdown,application/json,.txt,.md,.csv,.json,.docx';
const ATT_MAX = 6, ATT_TOTAL = 14 * 1024 * 1024;
const AUDIO_MIME = { mp3: 'audio/mp3', mpeg: 'audio/mp3', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac', m4a: 'audio/aac', aiff: 'audio/aiff', aif: 'audio/aiff', webm: 'audio/webm' };
const fmtSize = n => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} КБ` : `${(n / 1048576).toFixed(1)} МБ`;
async function prepImage(file) { // уменьшаем фото до 2000 px — текст читается, а файл в разы легче
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    if (k === 1 && file.size < 1.5 * 1048576 && /jpe?g|png|webp/.test(file.type)) { bmp.close?.(); return { blob: file, mime: file.type, ext: file.type.split('/')[1].replace('jpeg', 'jpg') }; }
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.();
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.86));
    if (blob) return { blob, mime: 'image/jpeg', ext: 'jpg' };
  } catch { /* формат, который браузер не открывает (например HEIC) — отправим как есть */ }
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
  return { blob: file, mime: file.type || (ext === 'heic' ? 'image/heic' : 'image/jpeg'), ext };
}
// текст из .docx (это zip): находим word/document.xml и распаковываем встроенным DecompressionStream
async function docxText(file) {
  const buf = new Uint8Array(await file.arrayBuffer()); const dv = new DataView(buf.buffer);
  let eocd = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('не docx');
  let p = dv.getUint32(eocd + 16, true); const n = dv.getUint16(eocd + 10, true);
  for (let k = 0; k < n; k++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nl)); p += 46 + nl + el + cl;
    if (name !== 'word/document.xml') continue;
    const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true); const data = buf.subarray(start, start + csize);
    const raw = method === 0 ? data : new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    const xml = new TextDecoder().decode(raw);
    return xml.replace(/<w:tab\/>/g, '\t').replace(/<\/w:p>/g, '\n').replace(/<w:br\/>/g, '\n').replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
  }
  throw new Error('в документе нет текста');
}
async function addAttachments(list) {
  for (const file of list) {
    if (ai.att.length >= ATT_MAX) { toast(`Не больше ${ATT_MAX} файлов за раз`); break; }
    const ext = (file.name.split('.').pop() || '').toLowerCase(); const type = file.type || '';
    const a = { id: Math.random().toString(36).slice(2, 10), name: file.name || 'файл', ready: false, url: '', kind: 'file' };
    ai.att.push(a); renderAtt();
    try {
      if (type.startsWith('image/') || /^(heic|heif)$/.test(ext)) { Object.assign(a, await prepImage(file), { kind: 'image' }); }
      else if (type === 'application/pdf' || ext === 'pdf') Object.assign(a, { blob: file, mime: 'application/pdf', ext: 'pdf' });
      else if (type.startsWith('audio/') || AUDIO_MIME[ext] && !type.startsWith('video/')) Object.assign(a, { blob: file, mime: AUDIO_MIME[ext] || type, ext: ext || 'mp3', kind: 'audio' });
      else if (type.startsWith('video/')) Object.assign(a, { blob: file, mime: type === 'video/quicktime' ? 'video/quicktime' : type, ext: ext || 'mp4', kind: 'video' });
      else if (ext === 'docx') { const t = await docxText(file); Object.assign(a, { blob: new Blob([t], { type: 'text/plain' }), mime: 'text/plain', ext: 'txt' }); }
      else if (/^text\//.test(type) || /^(txt|md|csv|json)$/.test(ext)) Object.assign(a, { blob: file, mime: type === 'text/csv' || ext === 'csv' ? 'text/csv' : ext === 'json' ? 'application/json' : 'text/plain', ext: ext || 'txt' });
      else throw new Error('такой формат помощник не читает. Подойдут фото, PDF, Word (.docx), текст, аудио, видео');
      const total = ai.att.reduce((s, x) => s + (x.blob?.size || 0), 0);
      if (a.blob.size > ATT_TOTAL || total > ATT_TOTAL) throw new Error(`слишком большой (${fmtSize(a.blob.size)}). Максимум ${fmtSize(ATT_TOTAL)} за одно сообщение`);
      a.url = URL.createObjectURL(a.blob); a.ready = true;
    } catch (e) { ai.att = ai.att.filter(x => x !== a); toast(`«${a.name}»: ${e.message || 'не получилось открыть'}`); }
    renderAtt();
  }
}
function renderAtt() {
  const box = $('#ai-att'); if (!box) return;
  box.innerHTML = ai.att.map(a => `<div class="att ${a.ready ? '' : 'wait'}">${a.kind === 'image' && a.url ? `<img src="${a.url}" alt="">` : `<span class="att-ic">${icon(a.kind === 'audio' ? 'mic' : 'file')}</span><span class="att-name">${esc(a.name)}</span>`}<button type="button" class="att-x" data-act="ai-unattach" data-id="${a.id}" aria-label="Убрать">${icon('x', 'sm')}</button></div>`).join('');
  box.classList.toggle('on', ai.att.length > 0);
}
async function signFiles(files) {
  const need = files.map(f => f.path).filter(p => !ai.urls[p] && !p.startsWith('local:'));
  if (!need.length) return;
  const r = await sb.storage.from('ai-files').createSignedUrls(need, 3600);
  (r.data || []).forEach(x => { if (x.signedUrl) ai.urls[x.path] = x.signedUrl; });
}
function msgFiles(files) {
  return `<div class="msg-files">${files.map(f => { const u = ai.urls[f.path];
    if (/^image\//.test(f.mime) && u) return `<a class="mf-img" href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="${esc(f.name)}" loading="lazy"></a>`;
    if (/^audio\//.test(f.mime) && u) return `<audio class="mf-audio" controls preload="none" src="${esc(u)}"></audio>`;
    return `<${u ? `a href="${esc(u)}" target="_blank" rel="noopener"` : 'span'} class="mf-file">${icon('file', 'sm')}<span>${esc(f.name)}</span><small>${fmtSize(f.size || 0)}</small></${u ? 'a' : 'span'}>`; }).join('')}</div>`;
}
async function sendAI(text, opts = {}) {
  text = String(text || '').trim();
  const isRetry = !!opts.retry;
  const att = isRetry ? [] : ai.att.filter(a => a.ready);
  const presetFiles = Array.isArray(opts.retryFiles) ? opts.retryFiles : [];
  if ((!text && !att.length && !presetFiles.length) || ai.busy) return;
  if (!isRetry && ai.att.some(a => !a.ready)) return toast('Подожди, файл ещё готовится…');
  if (!navigator.onLine) {
    if (text) saveDraft(text);
    return toast('Для помощника нужен интернет — текст сохранён в поле');
  }
  // Если пользователь просит позвонить или спросить разрешение — сразу в момент нажатия (пока активен user gesture!)
  // вызываем системное окно браузера на разрешение уведомлений, чтобы ИИ сразу получил доступ к звонкам.
  const wantsCallOrPush = /позвон|звон|набер|вызов|разреш|уведом|напомн|разбуд|push|пуш/i.test(text) && !/(^|[^а-яё])(не\s+звон|отмен|удал|выкл|отключ)/i.test(text);
  let autoPushPromise = null;
  if (wantsCallOrPush && !pushState.subscribed && pushState.supported && !(isIOS() && !isStandalone()) && notifPerm() !== 'denied') {
    autoPushPromise = enablePush({ fromChat: true });
  }
  clearDraft();
  ai.view = 'chat'; ai.fresh = false;
  if (!isRetry) ai.att = [];
  if (!opts.skipUserPush) bumpAiTalks();
  const local = att.map(a => ({ path: 'local:' + a.id, name: a.name, mime: a.mime, size: a.blob.size }));
  att.forEach(a => { ai.urls['local:' + a.id] = a.url; });
  const targetChatId = opts.retryChatId !== undefined ? opts.retryChatId : ai.chatId;
  if (!opts.skipUserPush) {
    ai.msgs.push({ role: 'user', content: text, files: local.length ? local : (presetFiles.length ? presetFiles : undefined) });
  }
  const req = { id: ++aiReqSeq, chatId: targetChatId, msgs: ai.msgs, text, startedAt: Date.now() };
  ai.pending = req;
  ai.anchor = null;
  ai.busy = true;
  if (opts.fromVoice || aiPrefs().autoSpeak) unlockAiAudioCtx();
  saveInflightBackup({ text, chatId: req.chatId });
  renderAI();
  if (aiVoice.overlay) renderVoiceStudio();
  if (autoPushPromise) await autoPushPromise;
  // файлы — в личное хранилище (видит только владелец), сервер передаёт их Gemini
  let files = [...presetFiles];
  if (att.length) {
    const up = await Promise.all(att.map(async a => {
      const path = `${store.user.id}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.${a.ext}`;
      const r = await sb.storage.from('ai-files').upload(path, a.blob, { contentType: a.mime, upsert: false });
      if (r.error) return null; ai.urls[path] = a.url; return { path, name: a.name, mime: a.mime, size: a.blob.size };
    }));
    files = up.filter(Boolean);
    if (!files.length) {
      ai.busy = false; ai.pending = null;
      req.msgs.push({ role: 'model', content: 'Не удалось загрузить файл. Проверь интернет и попробуй ещё раз.', error: true });
      renderAI(); if (aiVoice.overlay) renderVoiceStudio(); return;
    }
    if (files.length < att.length) toast('Часть файлов не загрузилась');
    const lastU = req.msgs[req.msgs.length - 1];
    if (lastU && lastU.role === 'user') lastU.files = files;
  }
  const ctxText = aiContext();
  const prefs = aiPrefs();
  const r = await aiCall({
    message: text, files, context: ctxText, steps: aiSteps, chat_id: req.chatId,
    model: ai.model === 'auto' ? undefined : ai.model, ai_prefs: prefs, retry: isRetry,
  });
  ai.busy = false;
  if (ai.pending?.id === req.id) ai.pending = null;
  if (r.owner !== undefined) ai.status = { ...(ai.status || {}), owner: r.owner, unlimited: !!r.unlimited, used: r.used, limit: r.limit };
  const limitErr = r.limit === 0 ? 'Доступ к ИИ временно ограничен владельцем приложения.' : `На сегодня лимит запросов исчерпан (${fmtNum(r.limit)}). Завтра снова буду рад помочь 🙂`;
  const errBase = { no_key: 'ИИ ещё не подключён: владелец приложения должен добавить ключ Gemini в Supabase.', limit: limitErr, busy: 'Модели Gemini сейчас долго отвечали или перегружены.', gemini: `Gemini не смог ответить${r.detail ? ': ' + r.detail.slice(0, 160) : ''}.`, net: 'Нет связи с сервером. Проверь интернет.', auth: 'Сессия устарела — выйди и войди в аккаунт заново.', server: `Сервер помощника не смог ответить${r.status && r.status !== 200 ? ' (' + r.status + ')' : ''}.`, empty: 'Напиши, пожалуйста, вопрос.', files: `Не получилось прочитать файл${r.detail ? ': ' + r.detail.slice(0, 160) : ''}. Попробуй другой формат (фото, PDF, текст).` }[r.error] || (r.error ? `Ошибка: ${r.message || r.error}` : '');
  const err = errBase ? (r.saved_user_msg ? `${errBase} Твоё сообщение уже сохранено в чате — нажми «Повторить отправку».` : `${errBase} Нажми «Повторить отправку» — текст сохранён.`) : '';
  if (!err || r.saved_user_msg) clearInflightBackup();
  const cActs = Array.isArray(r.client_actions) ? r.client_actions : [];
  const needPushAct = cActs.find(x => x.type === 'request_push');
  const liveCall = cActs.find(x => x.type === 'call_now');
  const needPush = !err && !!needPushAct && !pushState.subscribed;
  const savedChatId = r.chat_id || req.chatId;
  if (savedChatId) req.chatId = savedChatId;
  const canRetry = !!err && !['limit', 'no_key', 'auth', 'empty'].includes(r.error);
  const replyMsg = err
    ? { role: 'model', content: err, error: true, retry: canRetry ? { text, files, chatId: savedChatId, savedOnServer: !!r.saved_user_msg } : null }
    : { role: 'model', content: r.reply || 'Готово ✅', actions: r.actions, failed: r.failed, sources: r.sources, model: r.model, teacher: r.teacher || prefs.teacher, needPush, callNow: liveCall || null };
  req.msgs.push(replyMsg);
  const replyIdx = req.msgs.length - 1;
  if (savedChatId && !ai.chats.some(c => c.id === savedChatId)) {
    ai.chats.unshift({ id: savedChatId, title: r.title || text.slice(0, 48) || '📎 Файл', pinned: false, teacher: chatTeacherId({ teacher: r.chat_teacher || prefs.teacher }), updated_at: new Date().toISOString() });
  }
  const stillHere = ai.msgs === req.msgs;
  if (stillHere) {
    if (savedChatId && savedChatId !== ai.chatId) setChat(savedChatId);
    ai.anchor = err ? null : req.msgs.length - 2; // индекс вопроса, после него — ответ
    renderAI();
  } else {
    renderAI();
    toast(err
      ? (r.saved_user_msg ? 'Твоё сообщение сохранено в «Чаты» — открой его и нажми «Получить ответ»' : 'Не удалось получить ответ — текст сохранён в чате')
      : 'Ответ готов и сохранён в «Чаты» ✨');
  }
  loadChats().then(() => {
    if (ai.open && !ai.busy && (ai.view === 'chats' || (ai.view === 'chat' && stillHere))) {
      const keep = $('#ai-q')?.value || '';
      if (keep) saveDraft(keep);
      renderAI({ keepScroll: true });
    }
  });
  if (r.changed || (r.actions || []).length) { planCache.clear(); await pull(); checkAiCalls(); toast('Помощник обновил твои данные ✨'); }
  else if (err) setTimeout(() => pull(), 1500);
  if (!err && liveCall) {
    startIncomingCall({ id: 'live-' + Date.now(), kind: 'call', title: liveCall.title, message: liveCall.message, time: hm(nowInTZ().minutes) }, { manual: true });
  } else {
    if (!err && stillHere && (aiVoice.overlay || opts.fromVoice || (aiPrefs().autoSpeak && ai.open))) {
      speakChatMsg(replyIdx, { autoLoop: aiVoice.overlay && aiPrefs().voiceAutoLoop });
    } else if (aiVoice.overlay) {
      renderVoiceStudio();
    }
    if (needPush) promptPushPermission(needPushAct.note);
  }
}
function toggleMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR) return;
  if (ai.rec) { ai.rec.stop(); return; }
  stopAiVoice();
  const rec = new SR(); rec.lang = aiPrefs().voiceLang || 'ru-RU'; rec.interimResults = true; rec.continuous = false;
  const ta = $('#ai-q'); const base = ta?.value ? ta.value + ' ' : '';
  let spoken = base;
  rec.onresult = e => {
    spoken = base + [...e.results].map(x => x[0].transcript).join('');
    saveDraft(spoken);
    const cur = $('#ai-q');
    if (cur) { cur.value = spoken; cur.style.height = 'auto'; cur.style.height = Math.min(cur.scrollHeight, 120) + 'px'; }
  };
  rec.onend = () => {
    ai.rec = null; $('.mic')?.classList.remove('on');
    const cur = $('#ai-q');
    const v = (cur ? cur.value : spoken).trim();
    if (v && cur && ai.open && ai.view === 'chat' && !ai.busy) { cur.value = ''; sendAI(v); }
    else if (v) saveDraft(v);
  };
  rec.onerror = ev => { ai.rec = null; $('.mic')?.classList.remove('on'); if (ev.error === 'not-allowed') toast('Разреши доступ к микрофону'); };
  ai.rec = rec; rec.start(); $('.mic')?.classList.add('on');
}

// ---------- Живой голос ИИ (студийный Gemini TTS + SpeechSynthesis резерв) и «Голосовой режим» ----------
const aiVoice = {
  status: 'idle', // 'idle' | 'loading' | 'playing' | 'paused'
  token: 0,
  msgIdx: -1,
  msgRef: null,
  chatId: null,
  teacherId: null,
  label: '',
  rawText: '',
  chunks: [],
  chunkIdx: 0,
  engine: null, // 'tts' | 'synth'
  autoLoop: false,
  overlay: false,
  listening: false,
  transcript: '',
  interim: '',
  lastText: '',
  lastTeacherId: null,
  audioCtx: null,
  source: null,
  analyser: null,
  rafId: null,
  loopTimer: null,
  rec: null,
  recSendOnEnd: true,
  abortCtrl: null,
  cache: new Map(), // `${voice}|${chunk}` -> ArrayBuffer
  inflight: new Map(), // `${voice}|${chunk}` -> Promise
};

function isVoiceOnMsg(m, idx) {
  if (aiVoice.status === 'idle') return false;
  if (aiVoice.msgRef && aiVoice.msgRef === m) return true;
  if (aiVoice.msgIdx === idx && aiVoice.chatId === ai.chatId && aiVoice.rawText && aiVoice.rawText === m?.content) return true;
  return false;
}

function unlockAiAudioCtx() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!aiVoice.audioCtx || aiVoice.audioCtx.state === 'closed') aiVoice.audioCtx = new AC();
    const ctx = aiVoice.audioCtx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    try {
      const b = ctx.createBuffer(1, 1, 22050);
      const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0);
    } catch { /* */ }
    return ctx;
  } catch { return null; }
}

function cleanChatSpeech(raw) {
  let s = String(raw || '');
  s = s.replace(/```[\s\S]*?```/g, '. Далее пример кода в чате. ');
  s = s.replace(/`([^`]+)`/g, '$1');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1');
  s = s.replace(/https?:\/\/\S+/g, ' ');
  s = s.replace(/^\s*[-*•]\s+/gm, '');
  s = s.replace(/^\s*#{1,6}\s+/gm, '');
  s = s.replace(/[*_~>#]+/g, ' ');
  s = s.replace(/\s*(?:→|->|=>)\s*/g, ' — ');
  s = s.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function prepareSpeechChunks(raw) {
  const clean = cleanChatSpeech(raw);
  if (!clean) return [];
  const sents = (clean.match(/(?:[^.!?\n]|\.(?=\d))+[.!?…]*/g) || [clean]).map(x => x.trim()).filter(Boolean);
  const chunks = [];
  let cur = '';
  const limitFor = n => (n === 0 ? 280 : 520);
  for (const s of sents) {
    const maxLen = limitFor(chunks.length);
    if (!cur) {
      if (s.length <= 760) cur = s;
      else {
        for (let i = 0; i < s.length; i += 520) chunks.push(s.slice(i, i + 520).trim());
      }
    } else if ((cur.length + 1 + s.length) <= maxLen) {
      cur += ' ' + s;
    } else {
      chunks.push(cur);
      if (s.length <= 760) cur = s;
      else {
        for (let i = 0; i < s.length; i += 520) chunks.push(s.slice(i, i + 520).trim());
        cur = '';
      }
    }
  }
  if (cur) chunks.push(cur);
  return chunks.filter(Boolean);
}

function pickEnVoice() {
  const synth = window.speechSynthesis; if (!synth) return null;
  const voices = synth.getVoices() || [];
  const en = voices.filter(v => /^en\b/i.test(v.lang));
  if (!en.length) return null;
  return en.find(v => /premium|enhanced|natural|google|samantha|daniel|karen|alex/i.test(v.name)) || en[0];
}

function isChunkEnglish(text) {
  const ru = (text.match(/[а-яё]/gi) || []).length;
  const en = (text.match(/[a-z]/gi) || []).length;
  return en > ru * 1.35 && en >= 12;
}

async function fetchChatTTS(chunkText, voice, signal) {
  const text = String(chunkText || '').trim().slice(0, 1000);
  if (!text || !navigator.onLine) return { ok: false };
  const key = `${voice}|${text}`;
  const cached = aiVoice.cache.get(key);
  if (cached) return { ok: true, buf: cached };
  if (aiVoice.inflight.has(key)) return aiVoice.inflight.get(key);
  const run = (async () => {
    const { data } = await sb.auth.getSession();
    if (!data.session?.access_token) return { ok: false };
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), 24000);
    try {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/tts`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${data.session.access_token}`,
        },
        body: JSON.stringify({ text, voice, mode: 'chat', lang: 'auto' }),
      });
      if (res.ok && /audio\//i.test(res.headers.get('content-type') || '')) {
        const buf = await res.arrayBuffer();
        if (buf.byteLength > 200) {
          if (aiVoice.cache.size >= 24) aiVoice.cache.delete(aiVoice.cache.keys().next().value);
          aiVoice.cache.set(key, buf);
          return { ok: true, buf };
        }
      }
      return { ok: false };
    } catch {
      return { ok: false };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      aiVoice.inflight.delete(key);
    }
  })();
  aiVoice.inflight.set(key, run);
  return run;
}

function stopAiVoiceMeter() {
  if (aiVoice.rafId) { cancelAnimationFrame(aiVoice.rafId); aiVoice.rafId = null; }
  aiVoice.analyser = null;
  const ov = $('#voice-overlay');
  if (ov) ov.style.setProperty('--vlvl', '0');
  const pl = $('.ai-player');
  if (pl) pl.style.setProperty('--vlvl', '0');
}

function startAiVoiceMeter(analyser) {
  stopAiVoiceMeter();
  aiVoice.analyser = analyser;
  const data = analyser ? new Uint8Array(analyser.fftSize) : null;
  let smooth = 0;
  let phase = 0;
  const tick = () => {
    if (aiVoice.status !== 'playing') { stopAiVoiceMeter(); return; }
    let lvl = 0;
    if (aiVoice.analyser && data) {
      aiVoice.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) { const n = (data[i] - 128) / 128; sum += n * n; }
      lvl = Math.min(1, Math.sqrt(sum / data.length) * 4.0);
    } else {
      phase += 0.14;
      lvl = 0.28 + Math.abs(Math.sin(phase) * Math.cos(phase * 0.43)) * 0.55;
    }
    smooth = smooth * 0.68 + lvl * 0.32;
    const v = smooth.toFixed(3);
    const ov = $('#voice-overlay');
    if (ov && !ov.hidden) ov.style.setProperty('--vlvl', v);
    const pl = $('.ai-player');
    if (pl) pl.style.setProperty('--vlvl', v);
    aiVoice.rafId = requestAnimationFrame(tick);
  };
  aiVoice.rafId = requestAnimationFrame(tick);
}

function syncVoiceUI() {
  if (ai.open) renderAI({ keepScroll: true });
  if (aiVoice.overlay) renderVoiceStudio();
}

function stopAiAudioNodes() {
  stopAiVoiceMeter();
  if (aiVoice.loopTimer) { clearTimeout(aiVoice.loopTimer); aiVoice.loopTimer = null; }
  if (aiVoice.abortCtrl) { try { aiVoice.abortCtrl.abort(); } catch { /* */ } aiVoice.abortCtrl = null; }
  if (aiVoice.source) {
    try { aiVoice.source.onended = null; aiVoice.source.stop(); aiVoice.source.disconnect(); } catch { /* */ }
    aiVoice.source = null;
  }
  try { window.speechSynthesis?.cancel(); } catch { /* */ }
}

function stopAiVoice(opt = {}) {
  aiVoice.token++;
  stopAiAudioNodes();
  aiVoice.status = 'idle';
  aiVoice.engine = null;
  aiVoice.msgIdx = -1;
  aiVoice.msgRef = null;
  aiVoice.chunks = [];
  aiVoice.chunkIdx = 0;
  aiVoice.autoLoop = false;
  if (!opt.silent) syncVoiceUI();
}

function pauseAiVoice() {
  if (aiVoice.status !== 'playing') return;
  stopAiVoiceMeter();
  if (aiVoice.engine === 'tts' && aiVoice.audioCtx && aiVoice.audioCtx.state === 'running') {
    aiVoice.audioCtx.suspend().catch(() => {});
  } else if (aiVoice.engine === 'synth') {
    try { window.speechSynthesis?.pause(); } catch { /* */ }
  }
  aiVoice.status = 'paused';
  syncVoiceUI();
}

function resumeAiVoice() {
  if (aiVoice.status !== 'paused') return;
  const tok = aiVoice.token;
  if (aiVoice.engine === 'tts' && aiVoice.audioCtx && aiVoice.source) {
    aiVoice.audioCtx.resume().then(() => {
      if (aiVoice.token !== tok) return;
      aiVoice.status = 'playing';
      if (aiVoice.analyser) startAiVoiceMeter(aiVoice.analyser);
      syncVoiceUI();
    }).catch(() => playAiVoiceChunk(aiVoice.chunkIdx, tok));
  } else if (aiVoice.engine === 'synth') {
    aiVoice.status = 'playing';
    try { window.speechSynthesis?.resume(); } catch { /* */ }
    startAiVoiceMeter(null);
    syncVoiceUI();
    setTimeout(() => {
      if (aiVoice.token === tok && aiVoice.status === 'playing' && !window.speechSynthesis?.speaking) {
        playAiVoiceChunk(aiVoice.chunkIdx, tok);
      }
    }, 180);
  } else {
    playAiVoiceChunk(aiVoice.chunkIdx, tok);
  }
}

function setAiVoiceRate(val) {
  const r = VOICE_RATES.includes(Number(val)) ? Number(val) : 1;
  saveAiPrefs({ voiceRate: r });
  if (aiVoice.source && aiVoice.engine === 'tts') {
    try { aiVoice.source.playbackRate.value = r; } catch { /* */ }
  }
  syncVoiceUI();
  toast(`Скорость речи: ${r}×`);
}

function finishAiVoice(token) {
  if (aiVoice.token !== token) return;
  const shouldLoop = aiVoice.autoLoop && aiVoice.overlay && !ai.busy && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  stopAiAudioNodes();
  aiVoice.status = 'idle';
  aiVoice.engine = null;
  aiVoice.msgIdx = -1;
  aiVoice.msgRef = null;
  aiVoice.autoLoop = false;
  syncVoiceUI();
  if (shouldLoop) {
    aiVoice.loopTimer = setTimeout(() => {
      if (aiVoice.overlay && aiVoice.status === 'idle' && !ai.busy && !aiVoice.listening) {
        startVoiceListen();
      }
    }, 520);
  }
}

function speakChunkFallback(chunk, idx, token) {
  const synth = window.speechSynthesis;
  if (!synth) {
    stopAiVoice();
    toast('Озвучка недоступна в этом браузере');
    return;
  }
  try { synth.cancel(); } catch { /* */ }
  const u = new SpeechSynthesisUtterance(chunk);
  const en = isChunkEnglish(chunk);
  const v = en ? pickEnVoice() : pickRuVoice();
  u.lang = v?.lang || (en ? 'en-US' : 'ru-RU');
  if (v) u.voice = v;
  u.rate = aiPrefs().voiceRate || 1;
  u.pitch = 1.0;
  let done = false;
  u.onstart = () => {
    if (aiVoice.token !== token) return;
    aiVoice.engine = 'synth';
    aiVoice.status = 'playing';
    startAiVoiceMeter(null);
    syncVoiceUI();
  };
  u.onend = () => {
    if (done || aiVoice.token !== token) return;
    done = true;
    playAiVoiceChunk(idx + 1, token);
  };
  u.onerror = e => {
    if (done || aiVoice.token !== token) return;
    if (e?.error === 'canceled' || e?.error === 'interrupted') return;
    done = true;
    playAiVoiceChunk(idx + 1, token);
  };
  aiVoice.engine = 'synth';
  aiVoice.status = 'playing';
  startAiVoiceMeter(null);
  syncVoiceUI();
  synth.speak(u);
}

async function playAiVoiceChunk(idx, token) {
  if (aiVoice.token !== token) return;
  if (idx >= aiVoice.chunks.length) { finishAiVoice(token); return; }
  stopAiAudioNodes();
  aiVoice.chunkIdx = idx;
  const chunk = aiVoice.chunks[idx];
  const voice = activeAiVoiceName();
  // Заранее подгружаем следующий фрагмент, пока играет текущий — речь идёт без пауз
  if (idx + 1 < aiVoice.chunks.length && navigator.onLine) {
    fetchChatTTS(aiVoice.chunks[idx + 1], voice);
  }
  const key = `${voice}|${chunk.slice(0, 1000)}`;
  if (!aiVoice.cache.has(key)) {
    aiVoice.status = 'loading';
    syncVoiceUI();
  }
  const ctrl = new AbortController();
  aiVoice.abortCtrl = ctrl;
  const res = await fetchChatTTS(chunk, voice, ctrl.signal);
  if (aiVoice.token !== token) return;

  const ctx = unlockAiAudioCtx();
  if (res?.ok && res.buf && ctx) {
    try {
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      const decoded = await ctx.decodeAudioData(res.buf.slice(0));
      if (aiVoice.token !== token) return;
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.playbackRate.value = aiPrefs().voiceRate || 1;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      analyser.connect(ctx.destination);
      aiVoice.source = src;
      aiVoice.engine = 'tts';
      aiVoice.status = 'playing';
      syncVoiceUI();
      startAiVoiceMeter(analyser);
      src.onended = () => {
        if (aiVoice.token !== token || aiVoice.source !== src) return;
        aiVoice.source = null;
        playAiVoiceChunk(idx + 1, token);
      };
      src.start(0);
      return;
    } catch (e) {
      console.warn('aiVoice decodeAudioData', e);
    }
  }
  if (aiVoice.token !== token) return;
  speakChunkFallback(chunk, idx, token);
}

function speakChatText(rawText, opts = {}) {
  const chunks = prepareSpeechChunks(rawText);
  if (!chunks.length) { toast('Нет текста для озвучки'); return; }
  if (aiVoice.listening) stopVoiceListen({ send: false });
  if (ai.rec) { try { ai.rec.stop(); } catch { /* */ } }
  const token = ++aiVoice.token;
  stopAiAudioNodes();
  const tid = opts.teacherId || aiPrefs().teacher;
  const t = activeTeacher(tid);
  aiVoice.msgIdx = opts.msgIdx ?? -1;
  aiVoice.msgRef = opts.msgRef || null;
  aiVoice.chatId = ai.chatId;
  aiVoice.teacherId = tid;
  aiVoice.label = opts.label || `Говорит ${t.short}`;
  aiVoice.rawText = rawText;
  aiVoice.lastText = rawText;
  aiVoice.lastTeacherId = tid;
  aiVoice.chunks = chunks;
  aiVoice.chunkIdx = 0;
  aiVoice.autoLoop = !!opts.autoLoop;
  aiVoice.status = 'loading';
  syncVoiceUI();
  playAiVoiceChunk(0, token);
}

function speakChatMsg(idx, opts = {}) {
  const m = ai.msgs[idx];
  if (!m || m.role !== 'model' || !m.content) return;
  const tid = m.teacher || aiPrefs().teacher;
  speakChatText(m.content, { msgIdx: idx, msgRef: m, teacherId: tid, autoLoop: !!opts.autoLoop });
}

function replayLastAiVoice() {
  for (let i = ai.msgs.length - 1; i >= 0; i--) {
    const m = ai.msgs[i];
    if (m.role === 'model' && !m.error && m.content?.trim()) {
      speakChatMsg(i, { autoLoop: aiVoice.overlay && aiPrefs().voiceAutoLoop });
      return;
    }
  }
  const t = activeTeacher();
  speakChatText(t.hello, { teacherId: t.id, label: `Говорит ${t.short}`, autoLoop: false });
}

function stopVoiceListen(opts = {}) {
  aiVoice.recSendOnEnd = !!opts.send;
  if (aiVoice.rec) {
    try { aiVoice.rec.stop(); } catch { /* */ }
  } else {
    aiVoice.listening = false;
    if (aiVoice.overlay) renderVoiceStudio();
  }
}

function startVoiceListen() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast('Голосовой ввод не поддерживается этим браузером — напиши вопрос ниже'); return; }
  if (aiVoice.listening) return;
  if (aiVoice.status !== 'idle') stopAiVoice({ silent: true });
  const rec = new SR();
  rec.lang = aiPrefs().voiceLang || 'ru-RU';
  rec.interimResults = true;
  rec.continuous = false;
  aiVoice.transcript = '';
  aiVoice.interim = '';
  aiVoice.recSendOnEnd = true;
  rec.onresult = e => {
    let fin = '', inter = '';
    for (let i = 0; i < e.results.length; i++) {
      if (e.results[i].isFinal) fin += e.results[i][0].transcript;
      else inter += e.results[i][0].transcript;
    }
    aiVoice.transcript = fin.trim();
    aiVoice.interim = inter.trim();
    const live = (aiVoice.transcript + (aiVoice.interim ? ' ' + aiVoice.interim : '')).trim();
    if (live) saveDraft(live);
    if (aiVoice.overlay) renderVoiceStudio();
  };
  rec.onend = () => {
    aiVoice.rec = null;
    aiVoice.listening = false;
    const text = (aiVoice.transcript + (aiVoice.interim ? ' ' + aiVoice.interim : '')).trim();
    aiVoice.transcript = '';
    aiVoice.interim = '';
    if (aiVoice.recSendOnEnd && text && !ai.busy) {
      sendAI(text, { fromVoice: true });
    } else if (aiVoice.overlay) {
      renderVoiceStudio();
    }
  };
  rec.onerror = ev => {
    aiVoice.rec = null;
    aiVoice.listening = false;
    if (ev.error === 'not-allowed') toast('Разреши доступ к микрофону в браузере');
    else if (ev.error === 'no-speech' && aiVoice.overlay) toast('Не расслышал — нажми микрофон и скажи ещё раз');
    if (aiVoice.overlay) renderVoiceStudio();
  };
  try {
    aiVoice.rec = rec;
    aiVoice.listening = true;
    rec.start();
    if (aiVoice.overlay) renderVoiceStudio();
  } catch {
    aiVoice.rec = null;
    aiVoice.listening = false;
    if (aiVoice.overlay) renderVoiceStudio();
  }
}

function openVoiceStudio() {
  const box = $('#voice-overlay');
  if (!box) return;
  aiVoice.overlay = true;
  box.classList.remove('closing');
  box.hidden = false;
  renderVoiceStudio();
}

function closeVoiceStudio(opt = {}) {
  if (aiVoice.listening) stopVoiceListen({ send: false });
  if (!opt.keepAudio) stopAiVoice({ silent: true });
  aiVoice.overlay = false;
  const box = $('#voice-overlay');
  if (box && !box.hidden) {
    box.classList.add('closing');
    setTimeout(() => { if (!aiVoice.overlay && box) { box.hidden = true; box.innerHTML = ''; box.classList.remove('closing'); } }, 220);
  }
  if (ai.open) renderAI({ keepScroll: true });
}

function renderVoiceStudio() {
  const box = $('#voice-overlay');
  if (!box || !aiVoice.overlay) return;
  const prefs = aiPrefs();
  const teacher = activeTeacher(aiVoice.status !== 'idle' && aiVoice.teacherId ? aiVoice.teacherId : prefs.teacher);
  const curVoice = activeAiVoiceName();
  const hasSR = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  const lastModel = (() => { for (let i = ai.msgs.length - 1; i >= 0; i--) if (ai.msgs[i].role === 'model') return ai.msgs[i]; return null; })();
  const liveSpoken = (aiVoice.transcript + (aiVoice.interim ? ' ' + aiVoice.interim : '')).trim();
  const mode = aiVoice.listening ? 'listening'
    : ai.busy ? 'thinking'
      : aiVoice.status === 'loading' ? 'loading'
        : aiVoice.status === 'playing' ? 'speaking'
          : aiVoice.status === 'paused' ? 'paused'
            : 'idle';
  const totalChunks = Math.max(1, aiVoice.chunks.length);
  const curChunk = Math.min(totalChunks, aiVoice.chunkIdx + 1);
  const stateTitle = mode === 'listening' ? 'Слушаю тебя…'
    : mode === 'thinking' ? `${teacher.short} думает…`
      : mode === 'loading' ? 'Готовлю голос…'
        : mode === 'speaking' ? `Говорит ${teacher.short}`
          : mode === 'paused' ? 'На паузе'
            : teacher.name;
  const stateSub = mode === 'listening' ? (prefs.voiceLang === 'en-US' ? 'English · говори свободно' : 'Русский · говори свободно')
    : mode === 'thinking' ? 'Твой вопрос уже сохранён в чате'
      : mode === 'loading' ? 'Подключаю студийный голос Gemini'
        : mode === 'speaking' ? (totalChunks > 1 ? `Фрагмент ${curChunk} из ${totalChunks}` : 'Слушай — можно перебить кнопкой микрофона')
          : mode === 'paused' ? 'Нажми ▶ чтобы продолжить прослушивание'
            : (hasSR ? 'Нажми микрофон и говори — я отвечу вслух' : 'Напиши вопрос ниже — я отвечу вслух');

  let cardHtml = '';
  if (mode === 'listening') {
    cardHtml = `<div class="vo-card-lbl">Ты говоришь</div><p class="vo-card-txt">${esc(liveSpoken || 'Говори — слова появятся здесь в реальном времени…')}</p>`;
  } else if (mode === 'thinking') {
    const q = ai.pending?.text || '';
    cardHtml = `<div class="vo-card-lbl">Твой вопрос</div><p class="vo-card-txt">${esc(q || 'Формулирую ответ…')}</p>`;
  } else if (mode === 'speaking' || mode === 'paused' || mode === 'loading') {
    const snippet = aiVoice.chunks[aiVoice.chunkIdx] || cleanChatSpeech(aiVoice.rawText);
    cardHtml = `<div class="vo-card-lbl">${esc(teacher.short)}${totalChunks > 1 ? ` · ${curChunk}/${totalChunks}` : ''}</div><p class="vo-card-txt">${esc(snippet)}</p>`;
  } else if (lastModel?.error) {
    cardHtml = `<div class="vo-card-lbl">Ошибка</div><p class="vo-card-txt">${esc(lastModel.content)}</p>${lastModel.retry ? `<div class="mt10"><button type="button" class="btn small primary" data-act="ai-voice-retry">${icon('refresh', 'sm')} Повторить отправку</button></div>` : ''}`;
  } else if (lastModel?.content) {
    const clean = cleanChatSpeech(lastModel.content);
    cardHtml = `<div class="vo-card-lbl">Последний ответ</div><p class="vo-card-txt">${esc(clean.slice(0, 320))}${clean.length > 320 ? '…' : ''}</p>`;
  } else {
    cardHtml = `<div class="vo-card-lbl">${esc(teacher.badge)}</div><p class="vo-card-txt">${esc(teacher.hello)}</p>`;
  }

  const leftIcon = mode === 'speaking' ? 'pause' : (mode === 'paused' ? 'play' : 'volume');
  const leftLabel = mode === 'speaking' ? 'Пауза' : (mode === 'paused' ? 'Слушать' : 'Послушать');
  const micLabel = mode === 'listening' ? 'Отправить' : (mode === 'speaking' || mode === 'loading' ? 'Сказать' : 'Говорить');

  box.className = `voice-overlay ${mode}`;
  box.style.setProperty('--tc', teacher.color);
  box.innerHTML = `<div class="vo-stage">
    <div class="vo-top">
      <label class="vo-t-pick" title="Выбрать учителя">
        <span class="vo-t-ic">${icon(teacher.icon, 'sm')}</span>
        <select id="vo-teacher" aria-label="Учитель">${AI_TEACHERS.map(t => `<option value="${t.id}" ${t.id === teacher.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
      </label>
      <button type="button" class="vo-min-btn" data-act="ai-voice-collapse" title="Свернуть в чат">${icon('chats', 'sm')}<span>В чат</span></button>
    </div>

    <div class="vo-center">
      <div class="vo-orb-wrap">
        <div class="vo-aura" aria-hidden="true"></div>
        <div class="vo-ring r1" aria-hidden="true"></div>
        <div class="vo-ring r2" aria-hidden="true"></div>
        <div class="vo-ring r3" aria-hidden="true"></div>
        <div class="vo-orb">
          <div class="vo-orb-in">
            ${mode === 'speaking'
              ? '<div class="vo-eq orb-eq on" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>'
              : mode === 'listening'
                ? icon('mic')
                : mode === 'thinking' || mode === 'loading'
                  ? '<div class="vo-think-dots" aria-hidden="true"><i></i><i></i><i></i></div>'
                  : icon(teacher.icon)}
          </div>
        </div>
      </div>
      <div class="vo-status">
        <div class="vo-title">${esc(stateTitle)}</div>
        <div class="vo-sub">${esc(stateSub)}</div>
      </div>
      <div class="vo-card">${cardHtml}</div>
    </div>

    <div class="vo-bottom">
      <div class="vo-pills">
        <button type="button" class="vo-pill ${prefs.voiceLang === 'en-US' ? 'on' : ''}" data-act="ai-voice-lang" title="Переключить язык распознавания речи">${prefs.voiceLang === 'en-US' ? 'EN · IELTS' : 'RU · Русский'}</button>
        <button type="button" class="vo-pill" data-act="ai-voice-rate" title="Скорость голоса">${prefs.voiceRate}×</button>
        <label class="vo-pill vo-voice-pick" title="Выбрать голос ИИ">
          ${icon('volume', 'sm')}
          <select id="vo-voice" aria-label="Голос">${callVoices().map(([id, label]) => `<option value="${id}" ${id === curVoice ? 'selected' : ''}>${esc(label.split('—')[0].trim())}</option>`).join('')}</select>
        </label>
        <button type="button" class="vo-pill ${prefs.voiceAutoLoop ? 'on' : ''}" data-act="ai-voice-loop" title="Автоматически включать микрофон после ответа ИИ">${prefs.voiceAutoLoop ? 'Автодиалог ✓' : 'Вручную'}</button>
      </div>
      ${!hasSR ? `<form id="vo-text-form" class="vo-text-form"><input name="vq" placeholder="Напиши вопрос — учитель ответит вслух…" maxlength="2000" ${ai.busy ? 'disabled' : ''}><button type="submit" class="btn primary small" ${ai.busy ? 'disabled' : ''}>${icon('send', 'sm')}</button></form>` : ''}
      <div class="vo-dock">
        <div class="vo-act-col">
          <button type="button" class="vo-btn sec" data-act="ai-voice-toggle" aria-label="${leftLabel}">${icon(leftIcon)}</button>
          <span>${leftLabel}</span>
        </div>
        <div class="vo-act-col">
          <button type="button" class="vo-btn main ${mode === 'listening' ? 'rec' : ''}" data-act="ai-voice-mic" ${ai.busy || !hasSR ? 'disabled' : ''} aria-label="${micLabel}">${icon(mode === 'listening' ? 'send' : 'mic')}</button>
          <span>${micLabel}</span>
        </div>
        <div class="vo-act-col">
          <button type="button" class="vo-btn end" data-act="ai-voice-close" aria-label="Завершить">${icon('x')}</button>
          <span>Завершить</span>
        </div>
      </div>
    </div>
  </div>`;
}

// ---------- Мотивационные письма и импульс дня ----------
const LOCAL_MORNING = [
  'Новый день — новая страница. Не нужно делать всё идеально: просто начни с первого маленького шага, а дальше пойдёт само. Я в тебя верю.',
  'Доброе утро! Сегодня ты на шаг ближе к своей цели, чем вчера. Выбери одно главное дело и сделай его первым, пока есть силы.',
  'Помни: дисциплина — это не настроение, а решение. Решение уже принято, осталось выполнить. Начни с 2 минут — и ты удивишься, как легко пойдёт.',
  'Сегодня отличный день, чтобы выйти из привычной инерции хотя бы на один шаг. Не сравнивай себя с другими — только со вчерашним собой. Вперёд!',
  'Каждый отмеченный шаг — это кирпичик в твоём будущем. Сегодня построим ещё немного. Спокойно, без спешки, по плану.',
];
const LOCAL_QUOTES = [
  { quote: 'Вам не нужно ждать вдохновения, чтобы начать. Действие почти всегда рождает мотивацию, а не наоборот.', author: 'Джеймс Клир, «Атомные привычки»', micro_step: 'Убери телефон в другую комнату и открой первую задачу ровно на 2 минуты.' },
  { quote: 'Препятствие на пути становится самим путём. То, что стоит поперёк дороги, и есть твоя тренировка.', author: 'Марк Аврелий', micro_step: 'Выбери самое неприятное маленькое дело и сделай первый микрошаг прямо сейчас.' },
  { quote: 'Не потому мы не решаемся, что трудно — а трудно потому, что мы не решаемся начать.', author: 'Сенека', micro_step: 'Поставь таймер на 2 минуты и просто начни — без цели закончить идеально.' },
  { quote: 'У тебя есть ровно 5 секунд до того, как мозг придумает правдоподобную отговорку остаться в комфорте. Отсчитай 5-4-3-2-1 и встань.', author: 'Мел Роббинс, «Правило 5 секунд»', micro_step: 'Отсчитай 5-4-3-2-1 вслух, встань со стула/кровати и сделай одно действие.' },
  { quote: 'Люди с мышлением роста воспринимают дискомфорт не как знак «это не моё», а как сигнал: мозг прямо сейчас строит новые связи.', author: 'Кэрол Дуэк, психолог Стэнфорда', micro_step: 'Сделай одно упражнение чуть сложнее обычного и запиши одну вещь, которую понял.' },
  { quote: 'Зона комфорта — прекрасное место, но там ничего не растёт. Рост начинается там, где слегка неуютно.', author: 'Джон Ассараф', micro_step: 'Выключи ленту и уведомления на 15 минут и начни текущий блок дня.' },
  { quote: 'Сопротивление — главный признак того, что дело действительно важно для твоего будущего. Чем сильнее хочется отложить, тем ценнее шаг.', author: 'Стивен Прессфилд, «Война за креатив»', micro_step: 'Открой тетрадь или задание и напиши/прочитай первые 3 строки прямо сейчас.' },
  { quote: 'Между импульсом отложить и твоим действием есть короткая пауза. Именно в этой паузе живёт твоя свобода и новая жизнь.', author: 'Виктор Франкл', micro_step: 'Сделай три глубоких вдоха и осознанно нажми старт таймера на 2 минуты.' },
  { quote: 'Я промахивался больше 9000 раз за карьеру. Я проигрывал снова и снова — и именно поэтому добился успеха.', author: 'Майкл Джордан', micro_step: 'Не бойся сделать криво — сделай черновой первый подход за 2 минуты.' },
  { quote: 'Талант без усилий — это просто потенциал. Усилия, повторенные день за днём, превращаются в навык, а потом — в результат.', author: 'Анжела Дакворт, «Твёрдость характера»', micro_step: 'Закрой один самый простой пункт из сегодняшнего списка, чтобы запустить импульс.' },
  { quote: 'Дофамин вырабатывается не от лежания на диване, а от движения к цели. Маленькое усилие само запускает энергию для следующего шага.', author: 'Эндрю Хуберман, нейробиолог', micro_step: 'Умойся прохладной водой и сразу начни первый 2-минутный отрезок.' },
  { quote: 'Если каждый день делать на 1% больше, чем вчера, через год ты станешь сильнее в 37 раз. Главное — не ноль.', author: 'Джеймс Клир', micro_step: 'Сделай сегодня минимум — один шаг на 2 минуты, чтобы цепочка не прервалась.' },
];
const LOCAL_BLOCK = {
  ielts: ['Время английского. Телефон в другую комнату, таймер на 2 минуты — а там включится эффект Зейгарник. Каждая такая сессия приближает 6.5.', 'Сейчас твой главный блок. Начни всего на 2 минуты — дальше втянешься. Ошибки — это не провал, это подсказки.'],
  sport: ['Тело ждёт движения! 30 минут — и голова станет яснее, а учёба пойдёт легче. Поехали.', 'Спорт — это зарядка для мозга. Сделай хотя бы первый подход на 2 минуты, остальное приложится.'],
  books: ['Время книги. 20 минут чтения — и ты умнее, чем был утром. Закрой книгу и запиши 3 мысли своими словами.', 'Книга — лучший способ отдохнуть с пользой. Прочитай первые 2 минуты и найди одну идею для себя.'],
  code: ['Код ждёт тебя! Одна задача за раз. Не понимаешь — объясни себе вслух, и решение придёт.', 'Программирование — это навык упорства. Открой редактор ровно на 2 минуты прямо сейчас.'],
  uni: ['Шаг к поступлению. Сегодня — одно маленькое действие по вузам, без стресса. Будущее строится постепенно.'],
  mind: ['Небольшая пауза для себя. Сделай этот блок спокойно — это тоже часть роста.', 'Ты держишь ритм — это и есть сила. Отметь этот блок, и день станет ещё лучше.'],
  rest: ['Время восстановиться. Отдых — часть плана, а не слабость. Наберись сил.'],
  other: ['Новый блок дня начался. Сделай первый шаг на 2 минуты — и всё получится.'],
};
const LOCAL_CHEERS = ['Отлично! Так держать 💪', 'Ещё один шаг ближе к цели!', 'Супер, ты молодец!', 'Вот это дисциплина 🔥', 'Шаг за шагом — и всё получится', 'Красота! Продолжай в том же духе', 'Сделано! Горжусь тобой', 'Мозг сказал спасибо 🧠', 'Маленькая победа — большой путь', 'Так и становятся сильнее', 'Ещё галочка — ещё чуть-чуть до мечты', 'Ты сильнее, чем думаешь'];
const hashStr = t => [...String(t)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
const lettersPrefs = () => ({ morning: true, blocks: true, steps: true, ...(profile().settings?.letters || {}) });
const letters = { data: {}, live: {}, loading: {}, queue: [], showing: false, fetchingWeb: false, recentQuotes: [], localIdx: 0 };
const lKey = d => `myday:letters:${store.user?.id}:${d}`;
function lettersFor(date) { return letters.data[date] || lsGet(lKey(date), null); }
function hasSeenMorning(d = today()) {
  if (!store.user) return true;
  return !!lsGet(`myday:seen:${store.user.id}:${d}`, {}).morning;
}
function markSeen(k, d = today()) {
  if (!store.user) return;
  const key = `myday:seen:${store.user.id}:${d}`;
  const seen = lsGet(key, {});
  seen[k] = 1;
  lsSet(key, seen);
}
function cleanLetterSub(s) {
  const txt = String(s || '').replace(/^Из интернета\s*·\s*/i, '').trim();
  return txt ? txt.charAt(0).toUpperCase() + txt.slice(1) : '';
}
function dailyMotivation(d = today()) {
  const live = letters.live[lKey(d)];
  if (live?.quote) return { quote: live.quote, author: live.author || 'Наставник', micro_step: live.micro_step || '', hasFresh: true };
  const l = lettersFor(d);
  if (l?.quote) return { quote: l.quote, author: l.author || 'Наставник', micro_step: l.micro_step || '', hasFresh: !!l.web_at };
  const q = LOCAL_QUOTES[hashStr(d) % LOCAL_QUOTES.length];
  return { quote: q.quote, author: q.author, micro_step: q.micro_step, hasFresh: false };
}
function lettersPlanText(date) {
  const p = dayPlan(date);
  return p.items.filter(i => i.steps.length).map(i => `${i.block.id} | ${i.block.start_time}–${i.block.end_time} | ${i.title} | ${i.steps.slice(0, 3).map(x => x.t.slice(0, 70)).join('; ')}`).join('\n');
}
async function motivationCall(body) {
  const { data } = await sb.auth.getSession();
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 28000);
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/motivation`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${data.session?.access_token}` },
      body: JSON.stringify(body),
    });
    const j = await res.json().catch(() => ({}));
    return { ok: res.ok && !!j.ok, status: res.status, ...j };
  } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'timeout' : 'net' }; }
  finally { clearTimeout(t); }
}
async function ensureLetters(date = today()) {
  const cached = lettersFor(date);
  if (!store.user || (cached?.morning && cached?.quote) || letters.loading[date]) return cached;
  letters.loading[date] = true;
  try {
    const r = await sb.from('ai_letters').select('data').eq('date', date).maybeSingle();
    if (r.data?.data?.morning) {
      letters.data[date] = r.data.data; lsSet(lKey(date), r.data.data);
      if (r.data.data.quote) { if (ui.tab === 'today') scheduleRender(); return r.data.data; }
    }
    const tryKey = `myday:letters-web-try:${date}`;
    if (!navigator.onLine || Date.now() - lsGet(tryKey, 0) < 15 * 60000) return lettersFor(date);
    lsSet(tryKey, Date.now());
    const res = await motivationCall({ action: 'daily', date, plan: lettersPlanText(date) });
    if (res.ok && res.letters?.morning) {
      letters.data[date] = res.letters; lsSet(lKey(date), res.letters);
      if (ui.tab === 'today') scheduleRender();
      return res.letters;
    }
    if (!lettersFor(date)?.morning) {
      const fb = await aiCall({ action: 'letters', date, plan: lettersPlanText(date) });
      if (fb.letters?.morning) { letters.data[date] = fb.letters; lsSet(lKey(date), fb.letters); return fb.letters; }
    }
  } catch { /* письма не обязательны */ } finally { letters.loading[date] = false; }
  return lettersFor(date);
}
function morningText(date) { return lettersFor(date)?.morning || LOCAL_MORNING[hashStr(date) % LOCAL_MORNING.length]; }
function blockText(date, it) {
  const aiB = lettersFor(date)?.blocks?.[it.block.id];
  if (aiB) return aiB;
  const arr = LOCAL_BLOCK[it.area] || LOCAL_BLOCK.other;
  return arr[hashStr(date + it.block.id) % arr.length];
}
function cheerText(area) {
  const arr = lettersFor(today())?.cheers?.length ? lettersFor(today()).cheers : LOCAL_CHEERS;
  return arr[Math.floor(Math.random() * arr.length)];
}
function openDailyLetter(d = today()) {
  markSeen('morning', d);
  document.querySelectorAll('.qa-letter.fresh, .sd-mini.fresh').forEach(b => b.classList.remove('fresh'));
  const m = dailyMotivation(d);
  queueLetter({
    title: 'Письмо на сегодня', sub: humanDate(d), text: morningText(d), icon: 'sunSmall',
    quote: m.quote, author: m.author, micro_step: m.micro_step, tag: 'Настрой дня',
  });
  if (!m.hasFresh && navigator.onLine) ensureLetters(d);
}
async function openFreshLetter(btnEl) {
  if (letters.fetchingWeb) return;
  letters.fetchingWeb = true;
  if (btnEl) { btnEl.classList.add('loading'); btnEl.disabled = true; }
  const d = today();
  try {
    let item = null;
    if (navigator.onLine && store.user) {
      const res = await motivationCall({ action: 'fresh', date: d, avoid: letters.recentQuotes.slice(-6) });
      if (res.ok && res.letter?.text) {
        item = {
          title: res.letter.title || 'Импульс дня',
          sub: cleanLetterSub(res.letter.sub),
          text: res.letter.text,
          quote: res.letter.quote,
          author: res.letter.author,
          micro_step: res.letter.micro_step,
          icon: 'sparkles',
          tag: 'Импульс дня',
        };
        letters.live[lKey(d)] = item;
        if (ui.tab === 'today') scheduleRender();
      }
    }
    if (!item) {
      const q = LOCAL_QUOTES[(hashStr(d) + (++letters.localIdx)) % LOCAL_QUOTES.length];
      item = {
        title: 'Импульс на выход из комфорта',
        sub: navigator.onLine ? 'Из подборки дня' : 'Офлайн-подборка',
        text: LOCAL_MORNING[letters.localIdx % LOCAL_MORNING.length],
        quote: q.quote, author: q.author, micro_step: q.micro_step,
        icon: 'sparkles', tag: navigator.onLine ? 'Импульс дня' : 'Офлайн',
      };
      if (!navigator.onLine) toast('Нет сети — открыл письмо из сохранённой коллекции');
    }
    if (item.quote) {
      letters.recentQuotes.push(item.quote.slice(0, 70));
      if (letters.recentQuotes.length > 8) letters.recentQuotes.shift();
    }
    if ($('#letter')) {
      letters.queue.unshift(item);
      closeLetter();
    } else {
      queueLetter(item);
    }
  } finally {
    letters.fetchingWeb = false;
    if (btnEl && btnEl.isConnected) { btnEl.classList.remove('loading'); btnEl.disabled = false; }
  }
}

// Нежный живой звук при открытии письма и мини-конверта
let letterAC = null;
function playLetterSound(kind = 'open') {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    if (!letterAC) letterAC = new AC();
    if (letterAC.state === 'suspended') letterAC.resume().catch(() => {});
    if (letterAC.state !== 'running') return;
    const now = letterAC.currentTime;
    const notes = kind === 'cheer' ? [783.99, 1046.5] : [523.25, 659.25, 783.99, 1046.5];
    const step = kind === 'cheer' ? 0.065 : 0.06;
    const gainMax = kind === 'cheer' ? 0.032 : 0.04;
    notes.forEach((freq, i) => {
      const osc = letterAC.createOscillator();
      const g = letterAC.createGain();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * step);
      g.gain.setValueAtTime(0.0001, now + i * step);
      g.gain.exponentialRampToValueAtTime(gainMax, now + i * step + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * step + (kind === 'cheer' ? 0.28 : 0.55));
      osc.connect(g); g.connect(letterAC.destination);
      osc.start(now + i * step);
      osc.stop(now + i * step + (kind === 'cheer' ? 0.3 : 0.6));
    });
  } catch { /* звук не обязателен */ }
}

// Золотой салют искр при вскрытии сургучной печати
function burstLetterSparks(x, y, count = 26) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#ffe082', '#fbbf24', '#fff5cc', '#7cc4ff', '#c4b5fd', '#ffffff'];
  for (let i = 0; i < count; i++) {
    const p = document.createElement('i');
    p.className = `l-spark ${i % 3 === 0 ? 'star' : ''}`;
    const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45;
    const dist = 48 + Math.random() * 115;
    const dx = Math.cos(a) * dist;
    const dy = Math.sin(a) * dist - 22 - Math.random() * 34;
    const size = i % 3 === 0 ? 10 + Math.random() * 7 : 4 + Math.random() * 6;
    const dur = 680 + Math.random() * 440;
    p.style.cssText = `left:${x}px;top:${y}px;width:${size}px;height:${size}px;background:${colors[i % colors.length]};--dx:${dx.toFixed(1)}px;--dy:${dy.toFixed(1)}px;--rot:${Math.round(Math.random() * 360 - 180)}deg;animation-duration:${Math.round(dur)}ms;animation-delay:${Math.round(Math.random() * 70)}ms`;
    document.body.appendChild(p);
    setTimeout(() => p.remove(), dur + 120);
  }
}

// Живой 3D-конверт: прилёт, сияние, щелчок печати с искрами, разворот бумаги и пошаговое появление текста
function queueLetter(l) { letters.queue.push(l); if (!letters.showing) nextLetter(); }
function nextLetter() {
  const l = letters.queue.shift(); if (!l) { letters.showing = false; return; }
  if (!$('#modal').hidden || document.getElementById('splash')) { letters.queue.unshift(l); setTimeout(nextLetter, 1200); return; }
  letters.showing = true;
  if (l.badge) {
    const b = l.badge; const ov = document.createElement('div'); ov.className = 'letter-ov badge-ov'; ov.id = 'letter';
    ov.innerHTML = `<div class="bwin" role="dialog" aria-label="Новый значок"><div class="rays"></div>${medal(b, b.level, 'xl')}
      <div class="small muted">Новый значок!</div><h2>${esc(b.title)}</h2><div class="pill tier ${TIERS[b.level - 1][0]}">${TIERS[b.level - 1][1]}</div>
      <p class="small">${esc(b.hint)}: <b>${fmtV(b, b.value)}</b>${b.next ? ` · до следующего уровня: ${fmtV(b, b.next)}` : ' · это максимум!'}</p>
      <button class="btn primary wide" data-act="letter-close">Круто!</button></div>`;
    document.body.appendChild(ov); requestAnimationFrame(() => ov.classList.add('s1', 's2', 's3', 's4')); confetti(); playLetterSound('open'); navigator.vibrate?.([40, 60, 40]);
    return;
  }
  const name = profile().name;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const motes = reduced ? '' : `<div class="l-motes" aria-hidden="true">${Array.from({ length: 14 }, (_, i) => {
    const left = (6 + ((i * 73) % 88)).toFixed(1);
    const delay = ((i * 0.43) % 3.2).toFixed(2);
    const dur = (4.2 + (i % 4) * 1.1).toFixed(2);
    const sz = 4 + (i % 4) * 2;
    return `<i style="left:${left}%;width:${sz}px;height:${sz}px;animation-delay:-${delay}s;animation-duration:${dur}s"></i>`;
  }).join('')}</div>`;
  const quoteHtml = l.quote ? `<div class="l-quote l-stagger">
      <div class="l-qmark" aria-hidden="true">“</div>
      <blockquote>${esc(l.quote)}</blockquote>
      <div class="l-qfoot">
        <span class="l-qauthor">— ${esc(l.author || 'Наставник')}</span>
      </div>
    </div>` : '';
  const microHtml = l.micro_step ? `<div class="l-micro l-stagger">
      <div class="l-micro-t"><span>⚡ Шаг на 2 минуты</span><p>${esc(l.micro_step)}</p></div>
      <button class="btn small primary" data-act="letter-start-2m" data-label="${esc(l.micro_step)}">${icon('play', 'sm')} Старт 2 мин</button>
    </div>` : '';
  const subText = cleanLetterSub(l.sub);
  const tagText = l.tag || '';

  const ov = document.createElement('div'); ov.className = 'letter-ov'; ov.id = 'letter';
  ov._timers = [];
  ov.innerHTML = `${motes}<div class="env" role="dialog" aria-label="${esc(l.title)}">
      <div class="env-glow" aria-hidden="true"></div>
      <div class="env-back"></div>
      <div class="paper"><div class="paper-in">
        <div class="l-head l-stagger">
          <div class="l-ico">${icon(l.icon || 'sparkles')}</div>
          <div class="grow">
            ${tagText ? `<span class="l-pill">${esc(tagText)}</span>` : ''}
            <b>${esc(l.title)}</b>
            ${subText ? `<div class="small muted">${esc(subText)}</div>` : ''}
          </div>
          <button class="icon-btn sm l-x" data-act="letter-close" aria-label="Закрыть">${icon('x', 'sm')}</button>
        </div>
        <div class="l-text l-stagger">${name ? `<p class="l-hi">${esc(name)},</p>` : ''}${esc(l.text).replace(/\n/g, '<br>')}</div>
        ${quoteHtml}
        ${microHtml}
        <div class="l-sign l-stagger">— твой помощник ✨</div>
        <div class="l-actions l-stagger">
          <button class="btn" data-act="letter-fresh">${icon('sparkles', 'sm')} Другое письмо</button>
          <button class="btn primary" data-act="letter-close">Поехали!</button>
        </div>
      </div></div>
      <div class="env-front"><div class="seal" title="Нажми, чтобы открыть">${icon('sparkles')}</div></div>
      <div class="env-flap"></div>
      <div class="env-hint" aria-hidden="true">Нажми, чтобы открыть ✨</div>
    </div>`;
  document.body.appendChild(ov);

  const schedule = (fn, ms) => { const id = setTimeout(fn, ms); ov._timers.push(id); return id; };
  let opened = false;
  const openEnvelope = () => {
    if (opened || !ov.isConnected) return;
    opened = true;
    const sealEl = ov.querySelector('.seal');
    if (sealEl) {
      const r = sealEl.getBoundingClientRect();
      burstLetterSparks(r.left + r.width / 2, r.top + r.height / 2, 26);
    }
    ov.classList.add('s2');
    playLetterSound('open');
    navigator.vibrate?.([18, 35, 22]);
    schedule(() => { if (ov.isConnected) ov.classList.add('s3'); }, reduced ? 20 : 420);
    schedule(() => { if (ov.isConnected) ov.classList.add('s4'); }, reduced ? 40 : 760);
  };

  // Нажатие на сам конверт во время прилёта сразу вскрывает печать
  const envEl = ov.querySelector('.env');
  envEl?.addEventListener('click', e => {
    if (!opened && !e.target.closest('button, a')) openEnvelope();
  });

  // Мягкий 3D-наклон письма при движении курсора / пальца
  const paperEl = ov.querySelector('.paper');
  if (paperEl && !reduced && matchMedia('(hover: hover)').matches) {
    paperEl.addEventListener('pointermove', e => {
      if (!ov.classList.contains('s4')) return;
      const r = paperEl.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - 0.5;
      const py = (e.clientY - r.top) / r.height - 0.5;
      paperEl.style.setProperty('--rx', `${(-py * 4.5).toFixed(2)}deg`);
      paperEl.style.setProperty('--ry', `${(px * 5).toFixed(2)}deg`);
      paperEl.style.setProperty('--mx', `${((px + 0.5) * 100).toFixed(1)}%`);
      paperEl.style.setProperty('--my', `${((py + 0.5) * 100).toFixed(1)}%`);
    }, { passive: true });
    paperEl.addEventListener('pointerleave', () => {
      paperEl.style.setProperty('--rx', '0deg');
      paperEl.style.setProperty('--ry', '0deg');
    }, { passive: true });
  }

  requestAnimationFrame(() => ov.classList.add('s1'));
  schedule(openEnvelope, reduced ? 20 : 720);
  navigator.vibrate?.(20);
}
function closeLetter() {
  const ov = $('#letter'); if (!ov || ov._closing) return;
  ov._closing = true;
  (ov._timers || []).forEach(id => clearTimeout(id));
  ov._timers = [];
  ov.classList.add('out');
  setTimeout(() => { ov.remove(); letters.showing = false; nextLetter(); }, 280);
}

// Всплеск частиц у отмеченной галочки и конфетти за большие победы
function burst(x, y, n = 10) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#5f9bff', '#4fd1a5', '#ffd166', '#ff8ac4', '#b18cff'];
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i'); p.className = 'spark';
    const a = (Math.PI * 2 * i) / n + Math.random() * .5; const d = 26 + Math.random() * 26;
    p.style.cssText = `left:${x}px;top:${y}px;background:${colors[i % colors.length]};--dx:${Math.cos(a) * d}px;--dy:${Math.sin(a) * d}px`;
    document.body.appendChild(p); setTimeout(() => p.remove(), 700);
  }
}
function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#5f9bff', '#4fd1a5', '#ffd166', '#ff8ac4', '#b18cff', '#ffffff'];
  for (let i = 0; i < 70; i++) {
    const p = document.createElement('i'); p.className = 'confetti';
    p.style.cssText = `left:${Math.random() * 100}vw;background:${colors[i % colors.length]};--r:${Math.random() * 720 - 360}deg;--x:${Math.random() * 120 - 60}px;animation-delay:${Math.random() * .4}s;animation-duration:${1.6 + Math.random() * 1.2}s`;
    document.body.appendChild(p); setTimeout(() => p.remove(), 3400);
  }
}

// Живой мини-конверт за выполненный шаг
function showCheer(area) {
  if (!lettersPrefs().steps) return;
  document.querySelectorAll('.cheer').forEach(e => e.remove());
  const el = document.createElement('div'); el.className = 'cheer';
  el.innerHTML = `<div class="m-env"><div class="m-glow"></div><div class="m-paper">${esc(cheerText(area))}</div><div class="m-front"><span class="m-seal"></span></div><div class="m-flap"></div></div>`;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => {
    if (!el.isConnected) return;
    el.classList.add('open');
    playLetterSound('cheer');
    const r = el.getBoundingClientRect();
    burst(r.left + r.width / 2, r.top + 10, 12);
  }, 340);
  setTimeout(() => el.classList.add('out'), 3400);
  setTimeout(() => el.remove(), 3950);
}

// Утреннее письмо и письма к началу блоков
function checkLetters() {
  if (!store.user || document.visibilityState !== 'visible') return;
  const now = nowInTZ(); const d = now.date; const prefs = lettersPrefs();
  const seen = lsGet(`myday:seen:${store.user.id}:${d}`, {});
  const mark = k => { seen[k] = 1; lsSet(`myday:seen:${store.user.id}:${d}`, seen); };
  if (prefs.morning && !seen.morning && now.minutes >= 4 * 60) {
    mark('morning');
    const m = dailyMotivation(d);
    queueLetter({
      title: 'Письмо на сегодня', sub: humanDate(d), text: morningText(d), icon: 'sunSmall',
      quote: m.quote, author: m.author, micro_step: m.micro_step, tag: 'Настрой дня',
    });
  }
  if (prefs.blocks) {
    const p = dayPlan(d);
    const cur = p.items.find(i => toMin(i.block.start_time) <= now.minutes && now.minutes < toMin(i.block.end_time));
    if (cur && cur.steps.length && !seen['b:' + cur.block.id] && now.minutes - toMin(cur.block.start_time) <= 30) {
      mark('b:' + cur.block.id);
      queueLetter({ title: cur.title, sub: `${cur.block.start_time}–${cur.block.end_time}`, text: blockText(d, cur), icon: 'timer' });
    }
  }
}
setInterval(checkLetters, 30000);
setInterval(() => checkWeekly(), 10 * 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(checkLetters, 800); });

// ---------- Уведомления, Web Push и звонки ИИ ----------
async function pushCall(body) {
  const { data } = await sb.auth.getSession();
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/push`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${data.session?.access_token}` },
      body: JSON.stringify(body),
    });
    const j = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, ...j };
  } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'timeout' : 'net' }; }
  finally { clearTimeout(timer); }
}
function urlBase64ToUint8Array(base64String) {
  const pad = '='.repeat((4 - (base64String.length % 4)) % 4);
  const raw = atob((base64String + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function bufToB64u(buf) {
  const u8 = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function savePushSub(sub) {
  if (!store.user || !sub) return false;
  const p256dh = sub.getKey ? sub.getKey('p256dh') : null;
  const auth = sub.getKey ? sub.getKey('auth') : null;
  if (!p256dh || !auth) return false;
  const row = {
    user_id: store.user.id,
    endpoint: sub.endpoint,
    p256dh: bufToB64u(p256dh),
    auth: bufToB64u(auth),
    device: navigator.userAgent.slice(0, 140),
    updated_at: new Date().toISOString(),
  };
  const { error } = await sb.from('push_subscriptions').upsert(row, { onConflict: 'user_id,endpoint' });
  return !error;
}
function notifPerm() { return 'Notification' in window ? Notification.permission : 'unsupported'; }
async function getReadySW() {
  if (!('serviceWorker' in navigator)) return null;
  let reg = await navigator.serviceWorker.getRegistration();
  if (!reg) reg = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => null);
  return await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, rej) => setTimeout(() => rej(new Error('Фоновый сервис ещё загружается — обнови страницу')), 8000)),
  ]);
}
function promptPushPermission(note = '') {
  if (pushState.subscribed) return;
  const ios = isIOS() && !isStandalone();
  const perm = notifPerm();
  const noteHtml = note ? `<p class="small">${esc(note)}</p>` : '';
  if (ios) {
    modal('Звонки и уведомления на iPhone', `<div class="install">
      <div class="ai-big">${icon('phoneCall')}</div>
      <p class="small muted">На iPhone браузер Safari разрешает фоновые звонки и уведомления только для установленного приложения:</p>
      <ol class="install-steps"><li>Нажми <b>«Поделиться»</b> <span class="ios-share" aria-hidden="true">${icon('upload')}</span> внизу Safari</li><li>Выбери <b>«На экран Домой»</b> → <b>«Добавить»</b></li><li>Открой «Мой день» с главного экрана и нажми <b>«Разрешить»</b></li></ol>
      ${noteHtml}
    </div>`, () => closeModal(), 'Понятно', `<button type="button" class="btn" data-act="push-later">Позже</button>`);
    $('#modal').classList.add('center-sheet');
    return;
  }
  if (!pushState.supported) {
    modal('Уведомления в этом браузере', `<p class="small">Этот браузер не поддерживает фоновые push-уведомления. Звонки ИИ будут срабатывать, пока приложение открыто.</p><p class="small muted">Чтобы ИИ дозванивался даже при закрытом приложении, открой «Мой день» в Chrome, Edge или Safari (установленном на экран «Домой»).</p>`, () => closeModal(), 'Понятно');
    $('#modal').classList.add('center-sheet');
    return;
  }
  if (perm === 'denied') {
    modal('Разреши уведомления в браузере', `<div class="install">
      <div class="ai-big">${icon('bell')}</div>
      ${noteHtml || '<p class="small muted">Сейчас браузер заблокировал уведомления для «Мой день», поэтому ИИ не может дозвониться, когда приложение закрыто.</p>'}
      <ol class="install-steps"><li>Нажми на значок <b>замка / настроек сайта</b> рядом с адресом сайта вверху экрана</li><li>Открой <b>«Разрешения» → «Уведомления»</b> и выбери <b>«Разрешить»</b></li><li>Вернись сюда и нажми <b>«Проверить снова»</b></li></ol>
    </div>`, async () => {
      if (notifPerm() === 'denied') { toast('Сначала переключи «Уведомления» на «Разрешить» в настройках сайта'); return; }
      await enablePush({ fromModal: true });
    }, 'Проверить снова', `<button type="button" class="btn" data-act="push-later">Позже</button>`);
    $('#modal').classList.add('center-sheet');
    return;
  }
  modal('Разрешить звонки от ИИ?', `<div class="install">
    <div class="ai-big">${icon('phoneCall')}</div>
    ${noteHtml || '<p class="small muted">Чтобы ИИ-помощник мог звонить тебе в нужное время, голосом предупреждать о делах и присылать напоминания даже при закрытом приложении — разреши уведомления на этом устройстве.</p>'}
  </div>`, async () => { await enablePush({ fromModal: true }); }, '🔔 Разрешить звонки', `<button type="button" class="btn" data-act="push-later">Позже</button>`);
  $('#modal').classList.add('center-sheet');
}
let pushPromptShown = false;
function maybePromptPush(tries = 0) {
  if (pushPromptShown || !store.user || pushState.subscribed || !pushState.supported) return;
  if (isIOS() && !isStandalone()) return;
  if (notifPerm() !== 'default') return;
  const last = lsGet('myday:push-later', 0);
  if (Date.now() - last < 86400000) return;
  if (!$('#modal').hidden || callUI.active || document.getElementById('splash') || $('#letter')) {
    if (tries < 15) setTimeout(() => maybePromptPush(tries + 1), 2000);
    return;
  }
  pushPromptShown = true;
  promptPushPermission();
}
async function syncPushStatus() {
  if (!pushState.supported || !store.user) { pushState.subscribed = false; return; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && notifPerm() === 'granted') {
      pushState.subscribed = true; pushState.endpoint = sub.endpoint;
      await savePushSub(sub);
    } else if (!sub && notifPerm() === 'granted') {
      pushState.subscribed = false; pushState.endpoint = null;
      await enablePush({ silent: true });
    } else {
      pushState.subscribed = false; pushState.endpoint = null;
    }
  } catch { pushState.subscribed = false; }
  if (ui.tab === 'settings') render();
}
async function enablePush(opt = {}) {
  const silent = !!opt.silent;
  const fromChat = !!opt.fromChat;
  if (!pushState.supported) { if (!silent) promptPushPermission(); return false; }
  if (isIOS() && !isStandalone()) { if (!silent) promptPushPermission(); return false; }
  if (pushState.busy) return false;
  if (notifPerm() === 'denied') {
    if (!silent && !fromChat) promptPushPermission();
    return false;
  }
  pushState.busy = true;
  if (ui.tab === 'settings') render();
  try {
    // ВАЖНО: Notification.requestPermission() вызываем до любых await, чтобы браузер сохранил user gesture.
    const perm = notifPerm() === 'granted' ? 'granted' : await Notification.requestPermission();
    if (perm !== 'granted') {
      if (!silent && !fromChat) {
        if (perm === 'denied') promptPushPermission();
        else toast('Разрешение не выдано — нажми «Разрешить», когда будешь готов');
      }
      return false;
    }
    const vap = await pushCall({ action: 'vapid' });
    if (!vap.ok || !vap.publicKey) { if (!silent) toast('Сервер уведомлений сейчас недоступен'); return false; }
    const reg = await getReadySW();
    if (!reg) { if (!silent) toast('Не удалось запустить фоновый сервис — обнови страницу'); return false; }
    let sub = await reg.pushManager.getSubscription();
    const appKey = urlBase64ToUint8Array(vap.publicKey);
    if (sub) {
      // Если VAPID-ключ сменился — переподписываемся с новым
      const curKey = sub.options?.applicationServerKey ? bufToB64u(sub.options.applicationServerKey) : null;
      if (curKey && curKey !== vap.publicKey) { await sub.unsubscribe().catch(() => {}); sub = null; }
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
    const saved = await savePushSub(sub);
    if (!saved) { if (!silent) toast('Не удалось сохранить подписку — проверь интернет'); return false; }
    pushState.subscribed = true; pushState.endpoint = sub.endpoint;
    if (opt.fromModal || $('#modal [data-act="push-later"]')) closeModal();
    if (!silent) toast('Готово! Звонки ИИ и уведомления включены 🔔');
    return true;
  } catch (e) {
    console.warn('enablePush', e);
    if (!silent) toast('Не удалось включить уведомления: ' + String(e?.message || e).slice(0, 80));
    return false;
  } finally {
    pushState.busy = false;
    if (ui.tab === 'settings') render();
    if (ai.open && ai.view === 'chat') {
      const keep = $('#ai-q')?.value || '';
      renderAI();
      if ($('#ai-q') && keep) $('#ai-q').value = keep;
    }
  }
}
async function disablePush() {
  if (pushState.busy) return;
  pushState.busy = true; if (ui.tab === 'settings') render();
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      if (store.user) await sb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
      await sub.unsubscribe().catch(() => {});
    }
    pushState.subscribed = false; pushState.endpoint = null;
    toast('Фоновые уведомления на этом устройстве отключены');
  } catch { toast('Не удалось отключить уведомления'); }
  finally { pushState.busy = false; if (ui.tab === 'settings') render(); }
}
async function testServerPush() {
  if (pushState.busy) return;
  pushState.busy = true; if (ui.tab === 'settings') render();
  const r = await pushCall({ action: 'test', kind: 'call' });
  pushState.busy = false;
  if (r.ok && r.sent > 0) toast('Тестовый push отправлен! Проверь уведомление на телефоне 📞');
  else if (r.error === 'no_sub') { pushState.subscribed = false; toast('Подписка не найдена — включи уведомления заново'); }
  else toast('Не удалось отправить тестовый push. Попробуй переподключить уведомления.');
  if (ui.tab === 'settings') render();
}

// ---------- Экран входящего звонка ИИ (живой голос Gemini 3.8 TTS + Liquid Glass) ----------
try { window.speechSynthesis?.getVoices?.(); } catch { /* резервный прогрев голосов */ }
function callVoices() {
  return [
    ['Charon', 'Артём — спокойный, уверенный (мужской)'],
    ['Orus', 'Максим — глубокий, тёплый (мужской)'],
    ['Fenrir', 'Дмитрий — строгий, собранный (мужской)'],
    ['Puck', 'Даниил — бодрый, дружелюбный (мужской)'],
    ['Algieba', 'Алексей — мягкий, естественный (мужской)'],
    ['Aoede', 'Анна — тёплый, естественный (женский)'],
    ['Kore', 'Ева — чёткий, академический (женский)'],
    ['Zephyr', 'Алина — лёгкий, мягкий (женский)'],
  ];
}
function getCallVoice() { return lsGet('myday:call-voice', 'Charon'); }

const callUI = {
  active: null, // { token, id, kind, title, message, time, phase: 'ringing'|'talking', sec, speaking, loadingVoice, finishing, ttsBlocked }
  ringTimer: null, secTimer: null, autoEndTimer: null, autoHangupTimer: null, closeTimer: null, ttsWatch: null,
  audioCtx: null, audioSource: null, analyser: null, rafId: null,
  prefetch: null, // { key, promise, ctrl }
  pendingDecoded: null,
  audioCache: new Map(),
  lastHandled: new Map(), // дедупликация, чтобы один звонок не открылся дважды
};

function ensureCallAudioCtx() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!callUI.audioCtx || callUI.audioCtx.state === 'closed') callUI.audioCtx = new AC();
    const ctx = callUI.audioCtx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    // Тихий 1-сэмпловый импульс внутри клика «Ответить» навсегда разблокирует звук на iOS Safari и Android Chrome
    try {
      const b = ctx.createBuffer(1, 1, 22050);
      const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0);
    } catch { /* */ }
    return ctx;
  } catch { return null; }
}

function playRingBurst() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!callUI.audioCtx || callUI.audioCtx.state === 'closed') callUI.audioCtx = new AC();
    const ctx = callUI.audioCtx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const t0 = ctx.currentTime + 0.02;
    // Мягкий хрустальный перезвон в стиле Liquid Glass (тёплые обертоны без резких писков)
    const notes = [[523.25, 0, 0.14], [659.25, 0.13, 0.13], [783.99, 0.26, 0.15], [987.77, 0.39, 0.11], [659.25, 0.66, 0.13], [783.99, 0.79, 0.14], [1046.5, 0.92, 0.16]];
    for (const [freq, off, vol] of notes) {
      const o = ctx.createOscillator(); const o2 = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(freq, t0 + off);
      o2.type = 'triangle'; o2.frequency.setValueAtTime(freq * 2, t0 + off);
      const g2 = ctx.createGain(); g2.gain.setValueAtTime(0.08, t0 + off);
      g.gain.setValueAtTime(0.0008, t0 + off);
      g.gain.linearRampToValueAtTime(vol, t0 + off + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + off + 0.44);
      o.connect(g); o2.connect(g2); g2.connect(g); g.connect(ctx.destination);
      o.start(t0 + off); o2.start(t0 + off);
      o.stop(t0 + off + 0.46); o2.stop(t0 + off + 0.46);
    }
  } catch { /* автовоспроизведение может ждать касания */ }
  try { navigator.vibrate?.([320, 140, 320, 1400]); } catch { /* */ }
}

function playHangupTone() {
  try {
    const ctx = callUI.audioCtx;
    if (!ctx || ctx.state === 'closed') return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const t0 = ctx.currentTime + 0.02;
    const tones = [[480, 0, 0.11], [360, 0.13, 0.14]];
    for (const [freq, off, dur] of tones) {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(freq, t0 + off);
      g.gain.setValueAtTime(0.001, t0 + off);
      g.gain.linearRampToValueAtTime(0.11, t0 + off + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + off + dur);
      o.connect(g); g.connect(ctx.destination);
      o.start(t0 + off); o.stop(t0 + off + dur + 0.02);
    }
  } catch { /* */ }
}

function startRingtone() {
  stopRingtone();
  playRingBurst();
  callUI.ringTimer = setInterval(playRingBurst, 2700);
}
function stopRingtone() {
  if (callUI.ringTimer) { clearInterval(callUI.ringTimer); callUI.ringTimer = null; }
  try { navigator.vibrate?.(0); } catch { /* */ }
}
function cleanSpeechText(txt) {
  return String(txt || '').replace(/[*#_`~>]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function pickRuVoice() {
  const synth = window.speechSynthesis; if (!synth) return null;
  const voices = synth.getVoices() || [];
  const ru = voices.filter(v => /^ru\b/i.test(v.lang));
  if (!ru.length) return null;
  return ru.find(v => /premium|enhanced|natural|google|yandex|dmitry|pavel|milena|katya|irina|elena/i.test(v.name)) || ru[0];
}

async function fetchCallAudio(rawText, voice, signal) {
  const text = cleanSpeechText(rawText).slice(0, 900);
  if (!text || !navigator.onLine) return { ok: false };
  const key = `${voice}|${text}`;
  const cached = callUI.audioCache.get(key);
  if (cached) return { ok: true, buf: cached };
  const { data } = await sb.auth.getSession();
  if (!data.session?.access_token) return { ok: false };
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), 28000);
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/tts`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${data.session.access_token}`,
      },
      body: JSON.stringify({ text, voice }),
    });
    if (res.ok && /audio\//i.test(res.headers.get('content-type') || '')) {
      const buf = await res.arrayBuffer();
      if (buf.byteLength > 200) {
        if (callUI.audioCache.size >= 12) callUI.audioCache.delete(callUI.audioCache.keys().next().value);
        callUI.audioCache.set(key, buf);
        return { ok: true, buf };
      }
    }
    const err = await res.json().catch(() => ({}));
    console.warn('tts edge fallback', res.status, err?.detail || err?.error || '');
    return { ok: false };
  } catch (e) {
    if (e?.name !== 'AbortError') console.warn('tts fetch', e);
    return { ok: false };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function prefetchCallAudio(rawText) {
  const text = cleanSpeechText(rawText).slice(0, 900);
  const voice = getCallVoice();
  const key = `${voice}|${text}`;
  if (!text || callUI.audioCache.has(key)) return;
  if (callUI.prefetch?.key === key) return;
  try { callUI.prefetch?.ctrl?.abort(); } catch { /* */ }
  const ctrl = new AbortController();
  const promise = fetchCallAudio(text, voice, ctrl.signal);
  callUI.prefetch = { key, promise, ctrl };
}

function stopVoiceMeter() {
  if (callUI.rafId) { cancelAnimationFrame(callUI.rafId); callUI.rafId = null; }
  callUI.analyser = null;
  const box = $('#call-overlay');
  if (box) box.style.setProperty('--lvl', '0');
}
function startVoiceMeter(analyser) {
  stopVoiceMeter();
  callUI.analyser = analyser;
  const data = new Uint8Array(analyser.fftSize);
  let smooth = 0;
  const tick = () => {
    if (!callUI.analyser || !callUI.active?.speaking) { stopVoiceMeter(); return; }
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) { const n = (data[i] - 128) / 128; sum += n * n; }
    const rms = Math.min(1, Math.sqrt(sum / data.length) * 3.8);
    smooth = smooth * 0.7 + rms * 0.3;
    const box = $('#call-overlay');
    if (box) box.style.setProperty('--lvl', smooth.toFixed(3));
    callUI.rafId = requestAnimationFrame(tick);
  };
  callUI.rafId = requestAnimationFrame(tick);
}

function stopVoicePlayback() {
  stopVoiceMeter();
  if (callUI.ttsWatch) { clearTimeout(callUI.ttsWatch); callUI.ttsWatch = null; }
  if (callUI.autoHangupTimer) { clearTimeout(callUI.autoHangupTimer); callUI.autoHangupTimer = null; }
  callUI.pendingDecoded = null;
  if (callUI.audioSource) {
    try { callUI.audioSource.onended = null; callUI.audioSource.stop(); callUI.audioSource.disconnect(); } catch { /* */ }
    callUI.audioSource = null;
  }
  try { window.speechSynthesis?.cancel(); } catch { /* */ }
}

function finishCallAfterSpeech(token) {
  if (!callUI.active || callUI.active.token !== token || callUI.active.phase !== 'talking') return;
  stopVoiceMeter();
  callUI.audioSource = null;
  callUI.active.speaking = false;
  callUI.active.loadingVoice = false;
  callUI.active.finishing = true;
  renderCallOverlay();
  playHangupTone();
  callUI.autoHangupTimer = setTimeout(() => {
    if (callUI.active?.token === token) endCall({ smooth: true });
  }, 1150);
}

function playDecodedAudio(decoded, token) {
  const ctx = ensureCallAudioCtx();
  if (!ctx || !callUI.active || callUI.active.token !== token || callUI.active.phase !== 'talking') return;
  if (ctx.state === 'suspended') {
    callUI.pendingDecoded = decoded;
    callUI.active.loadingVoice = false;
    callUI.active.speaking = false;
    callUI.active.ttsBlocked = true;
    renderCallOverlay();
    return;
  }
  const src = ctx.createBufferSource();
  src.buffer = decoded;
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  src.connect(analyser);
  analyser.connect(ctx.destination);
  callUI.audioSource = src;
  callUI.pendingDecoded = null;
  callUI.active.loadingVoice = false;
  callUI.active.ttsBlocked = false;
  callUI.active.finishing = false;
  callUI.active.speaking = true;
  renderCallOverlay();
  startVoiceMeter(analyser);
  src.onended = () => finishCallAfterSpeech(token);
  src.start(0);
}

function speakFallbackTTS(rawText, token) {
  const synth = window.speechSynthesis;
  const text = cleanSpeechText(rawText);
  if (!synth || !text || !callUI.active || callUI.active.token !== token || callUI.active.phase !== 'talking') return;
  try { synth.cancel(); } catch { /* */ }
  callUI.active.loadingVoice = false;
  callUI.active.ttsBlocked = false;
  callUI.active.finishing = false;
  const chunks = (text.match(/[^.!?\n]+[.!?]?/g) || [text]).map(s => s.trim()).filter(Boolean);
  const voice = pickRuVoice();
  let idx = 0;
  let began = false;
  const next = () => {
    if (!callUI.active || callUI.active.token !== token || callUI.active.phase !== 'talking') return;
    if (idx >= chunks.length) {
      finishCallAfterSpeech(token);
      return;
    }
    const u = new SpeechSynthesisUtterance(chunks[idx++]);
    const v = voice || pickRuVoice();
    u.lang = v?.lang || 'ru-RU';
    if (v) u.voice = v;
    u.rate = 0.98; u.pitch = 1.0;
    u.onstart = () => {
      began = true;
      if (callUI.ttsWatch) { clearTimeout(callUI.ttsWatch); callUI.ttsWatch = null; }
      if (callUI.active?.token === token) { callUI.active.speaking = true; callUI.active.ttsBlocked = false; renderCallOverlay(); }
    };
    u.onend = () => next();
    u.onerror = e => {
      if (callUI.ttsWatch) { clearTimeout(callUI.ttsWatch); callUI.ttsWatch = null; }
      if (callUI.active?.token === token) {
        callUI.active.speaking = false;
        if (!began && e?.error !== 'canceled' && e?.error !== 'interrupted') callUI.active.ttsBlocked = true;
        renderCallOverlay();
      }
    };
    synth.speak(u);
    if (idx === 1) {
      callUI.ttsWatch = setTimeout(() => {
        if (!began && callUI.active?.token === token && callUI.active?.phase === 'talking') {
          callUI.active.speaking = false;
          callUI.active.ttsBlocked = true;
          renderCallOverlay();
        }
      }, 950);
    }
  };
  callUI.active.speaking = true; renderCallOverlay();
  next();
}

async function speakCallMessage(rawText) {
  if (!callUI.active || callUI.active.phase !== 'talking') return;
  const token = callUI.active.token;
  const text = cleanSpeechText(rawText);
  if (!text) return;
  stopVoicePlayback();
  const ctx = ensureCallAudioCtx();
  const voice = getCallVoice();
  const key = `${voice}|${text.slice(0, 900)}`;

  callUI.active.finishing = false;
  callUI.active.ttsBlocked = false;
  if (!callUI.audioCache.has(key)) {
    callUI.active.loadingVoice = true;
    callUI.active.speaking = false;
    renderCallOverlay();
  }

  let res;
  if (callUI.prefetch?.key === key) {
    res = await callUI.prefetch.promise;
  } else {
    res = await fetchCallAudio(text, voice);
  }
  if (!callUI.active || callUI.active.token !== token || callUI.active.phase !== 'talking') return;

  if (res?.ok && res.buf && ctx) {
    try {
      const decoded = await ctx.decodeAudioData(res.buf.slice(0));
      if (!callUI.active || callUI.active.token !== token || callUI.active.phase !== 'talking') return;
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      playDecodedAudio(decoded, token);
      return;
    } catch (e) {
      console.warn('decodeAudioData', e);
    }
  }
  // Резерв только если нет сети или сервер TTS временно недоступен
  speakFallbackTTS(text, token);
}

function replayOrUnmuteCall() {
  if (!callUI.active || callUI.active.phase !== 'talking') return;
  const token = callUI.active.token;
  const ctx = ensureCallAudioCtx();
  if (callUI.pendingDecoded && ctx) {
    const dec = callUI.pendingDecoded;
    ctx.resume().then(() => playDecodedAudio(dec, token)).catch(() => speakCallMessage(callUI.active.message));
    return;
  }
  speakCallMessage(callUI.active.message);
}

function callSubText(c) {
  if (!c) return '';
  if (c.phase === 'ringing') return c.time ? `Входящий звонок · ${c.time}` : 'Входящий звонок';
  if (c.finishing) return 'Звонок завершён';
  if (c.loadingVoice) return 'Подключение…';
  const mm = String(Math.floor((c.sec || 0) / 60)).padStart(2, '0');
  const ss = String((c.sec || 0) % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function renderCallOverlay() {
  const box = $('#call-overlay'); if (!box) return;
  const c = callUI.active;
  if (!c) { box.hidden = true; box.className = 'call-overlay'; box.style.setProperty('--lvl', '0'); box.innerHTML = ''; return; }
  const isRing = c.phase === 'ringing';
  const callRule = ifThenList().find(r => r.kind === 'call' || /звон/i.test(r.trigger || ''));
  box.hidden = false;
  box.className = `call-overlay ${c.phase}${c.speaking ? ' speaking' : ''}${c.loadingVoice ? ' connecting' : ''}${c.finishing ? ' finishing' : ''}`;
  box.innerHTML = `
    <div class="call-glass-stage">
      <div class="call-top">
        <div class="call-kicker">${isRing ? 'Входящий звонок' : 'ИИ-помощник'}</div>
        <div class="call-title">${esc(c.title || 'ИИ-помощник')}</div>
        <div class="call-sub">${esc(callSubText(c))}</div>
      </div>
      <div class="call-center">
        <div class="call-avatar-wrap">
          <span class="call-ring r1"></span><span class="call-ring r2"></span><span class="call-ring r3"></span>
          <div class="call-aura" aria-hidden="true"></div>
          <div class="call-avatar">
            <img class="call-photo" src="icons/ai-caller.jpg" alt="ИИ-помощник" width="160" height="160">
          </div>
        </div>
        ${isRing ? '' : `
          <div class="call-wave ${c.speaking ? 'on' : ''}" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span></div>
          ${c.ttsBlocked ? `<button class="call-unmute" data-act="call-repeat">${icon('volume', 'sm')} Включить голос</button>` : ''}
        `}
        ${callRule ? `<div class="call-ifthen"><span>Если — То</span><b>ЕСЛИ ${esc(callRule.trigger)} → ТО ${esc(callRule.action)}</b></div>` : ''}
      </div>
      <div class="call-dock">
        <div class="call-actions">
          ${isRing ? `
            <div class="call-act-col"><button class="call-btn end" data-act="call-end" aria-label="Сбросить">${icon('phoneOff')}</button><span>Сбросить</span></div>
            <div class="call-act-col"><button class="call-btn sec" data-act="call-snooze" aria-label="Через 5 минут">${icon('timer')}</button><span>5 мин</span></div>
            <div class="call-act-col"><button class="call-btn ans" data-act="call-answer" aria-label="Ответить">${icon('phoneCall')}</button><span>Ответить</span></div>
          ` : `
            <div class="call-act-col"><button class="call-btn sec" data-act="call-repeat" aria-label="Повторить">${icon('volume')}</button><span>Повторить</span></div>
            <div class="call-act-col"><button class="call-btn end" data-act="call-end" aria-label="Завершить">${icon('phoneOff')}</button><span>Завершить</span></div>
            <div class="call-act-col"><button class="call-btn sec" data-act="call-to-ai" aria-label="Открыть чат">${icon('chats')}</button><span>В чат</span></div>
          `}
        </div>
      </div>
    </div>`;
}

function startIncomingCall(call, opt = {}) {
  if (!call) return;
  const key = `${call.id || call.title}|${call.time || ''}`;
  const prevAt = callUI.lastHandled.get(key) || 0;
  if (!opt.manual && call.id !== 'test' && Date.now() - prevAt < 120000) return;
  callUI.lastHandled.set(key, Date.now());
  if (aiVoice.overlay) closeVoiceStudio({ keepAudio: false });
  else stopAiVoice({ silent: true });
  endCall();
  const msg = call.message || call.speech || call.body || call.title || 'Пора переходить к делам!';
  callUI.active = {
    token: Date.now() + Math.random(),
    id: call.id || 'temp',
    kind: call.kind || 'call',
    title: call.title || call.call_title || 'ИИ-помощник',
    message: msg,
    time: call.time || hm(nowInTZ().minutes),
    phase: 'ringing',
    sec: 0,
    speaking: false,
    loadingVoice: false,
    finishing: false,
    ttsBlocked: false,
  };
  // Заранее подгружаем студийный голос, пока звонит рингтон — после «Ответить» речь начнётся мгновенно
  prefetchCallAudio(msg);
  if (opt.autoAnswer) {
    answerCall();
  } else {
    renderCallOverlay();
    startRingtone();
    callUI.autoEndTimer = setTimeout(() => { if (callUI.active?.phase === 'ringing') endCall({ smooth: true }); }, 90000);
  }
}

function answerCall() {
  if (!callUI.active) return;
  stopRingtone();
  if (callUI.autoEndTimer) { clearTimeout(callUI.autoEndTimer); callUI.autoEndTimer = null; }
  ensureCallAudioCtx();
  callUI.active.phase = 'talking';
  callUI.active.sec = 0;
  renderCallOverlay();
  if (callUI.secTimer) clearInterval(callUI.secTimer);
  callUI.secTimer = setInterval(() => {
    if (!callUI.active || callUI.active.finishing) return;
    if (!callUI.active.loadingVoice) callUI.active.sec++;
    const sub = $('#call-overlay .call-sub');
    if (sub) sub.textContent = callSubText(callUI.active);
  }, 1000);
  if (store.user && /^[0-9a-f-]{36}$/i.test(String(callUI.active.id || ''))) {
    sb.from('ai_calls').update({ last_answered_at: new Date().toISOString() }).eq('id', callUI.active.id).then(() => {});
  }
  speakCallMessage(callUI.active.message);
}

function snoozeCall(call, mins = 5) {
  const c = { title: call.title, message: call.message, kind: call.kind || 'call' };
  endCall({ smooth: true });
  const now = nowInTZ();
  const nextM = now.minutes + mins;
  const date = nextM >= 1440 ? addDays(now.date, 1) : now.date;
  const time = hm(nextM % 1440);
  if (store.user && call.id !== 'test') {
    save('ai_calls', { kind: c.kind, title: c.title, message: c.message, time, date, days: [], active: true, last_sent_date: null });
    toast(`Хорошо, перезвоню через ${mins} мин (в ${time}) 📞`);
  } else {
    toast(`Тестовый звонок повторится через ${mins} мин`);
    setTimeout(() => startIncomingCall({ ...c, id: 'test', time }, { manual: true }), mins * 60000);
  }
}

function endCall(opt = {}) {
  stopRingtone();
  stopVoicePlayback();
  if (callUI.secTimer) { clearInterval(callUI.secTimer); callUI.secTimer = null; }
  if (callUI.autoEndTimer) { clearTimeout(callUI.autoEndTimer); callUI.autoEndTimer = null; }
  if (callUI.closeTimer) { clearTimeout(callUI.closeTimer); callUI.closeTimer = null; }
  if (callUI.prefetch?.ctrl) { try { callUI.prefetch.ctrl.abort(); } catch { /* */ } callUI.prefetch = null; }
  const box = $('#call-overlay');
  callUI.active = null;
  if (opt.smooth && box && !box.hidden) {
    box.classList.add('closing');
    callUI.closeTimer = setTimeout(() => { callUI.closeTimer = null; if (!callUI.active) renderCallOverlay(); }, 260);
  } else {
    renderCallOverlay();
  }
}
// Если браузер заблокировал автозапуск рингтона, первое касание экрана звонка сразу разблокирует звук
$('#call-overlay')?.addEventListener('pointerdown', () => {
  if (callUI.active?.phase === 'ringing' && callUI.audioCtx?.state === 'suspended') callUI.audioCtx.resume().catch(() => {});
}, { passive: true });

async function openCallById(id, opt = {}) {
  if (!id) return;
  if (id === 'test') {
    startIncomingCall({
      id: 'test', kind: 'call', title: 'ИИ-помощник', time: hm(nowInTZ().minutes),
      message: 'Привет! Это твой помощник из приложения Мой день. Звонки и живой голос настроены и работают отлично! Когда попросишь меня позвонить, я предупрежу тебя о делах точно вовремя. Всё, на связи!',
    }, { ...opt, manual: true });
    return;
  }
  const fired = lsGet('myday:calls-fired', {});
  fired[`${today()}|${id}`] = 1;
  lsSet('myday:calls-fired', fired);
  let c = (store.data.ai_calls || []).find(x => x.id === id);
  if (!c && store.user && navigator.onLine) {
    const r = await sb.from('ai_calls').select('*').eq('id', id).maybeSingle();
    if (r.data) c = r.data;
  }
  if (c) startIncomingCall(c, opt);
  else if (opt.fallback) startIncomingCall(opt.fallback, opt);
}

async function handleCallQueryParams() {
  const sp = new URLSearchParams(location.search);
  const callId = sp.get('call');
  const snoozeId = sp.get('snooze');
  if (!callId && !snoozeId) return;
  const autoAnswer = sp.get('answer') === '1' || sp.get('notify') === '1';
  try { history.replaceState(null, '', location.pathname + location.hash); } catch { /* */ }
  if (snoozeId) {
    let c = (store.data.ai_calls || []).find(x => x.id === snoozeId);
    if (!c && store.user && navigator.onLine) {
      const r = await sb.from('ai_calls').select('*').eq('id', snoozeId).maybeSingle();
      if (r.data) c = r.data;
    }
    if (c) snoozeCall(c, 5);
    return;
  }
  if (callId) await openCallById(callId, { autoAnswer });
}

async function askNotify(force) {
  if (!('Notification' in window)) { if (force) toast('Этот браузер не поддерживает уведомления'); return; }
  if (notifPerm() === 'default' || force) {
    if (pushState.supported) { await enablePush(); render(); return; }
    const p = await Notification.requestPermission();
    if (p !== 'granted' && force) promptPushPermission();
    render();
  }
}
async function notify(title, body) {
  beep(); toast(`⏰ ${title}`);
  try {
    if (notifPerm() !== 'granted') return;
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) reg.showNotification(title, { body, icon: 'icons/icon-192.png', badge: 'icons/favicon-64.png', tag: title + body, vibrate: [200, 100, 200] });
    else new Notification(title, { body, icon: 'icons/icon-192.png' });
  } catch { /* уведомление недоступно */ }
}
function checkReminders() {
  if (!store.user) return;
  const now = nowInTZ();
  const fired = lsGet('myday:fired', {});
  for (const r of remindersFor(now.date)) {
    const k = `${now.date}|${r.id}`; const m = toMin(r.time);
    if (!fired[k] && r.last_sent_date !== now.date && now.minutes >= m && now.minutes - m <= 15) {
      fired[k] = 1;
      save('reminders', { ...r, last_sent_date: now.date });
      notify(r.title, `Напоминание · ${r.time}`);
    }
  }
  for (const k of Object.keys(fired)) if (k.slice(0, 10) < addDays(now.date, -2)) delete fired[k];
  lsSet('myday:fired', fired);
}
function checkAiCalls() {
  if (!store.user) return;
  const now = nowInTZ();
  const fired = lsGet('myday:calls-fired', {});
  for (const c of callsFor(now.date)) {
    const k = `${now.date}|${c.id}`; const m = toMin(c.time);
    if (!fired[k] && c.last_sent_date !== now.date && now.minutes >= m && now.minutes - m <= 15) {
      fired[k] = 1;
      save('ai_calls', { ...c, last_sent_date: now.date });
      if (c.kind === 'notify') notify(c.title, c.message);
      else startIncomingCall(c);
      break;
    }
  }
  for (const k of Object.keys(fired)) if (k.slice(0, 10) < addDays(now.date, -2)) delete fired[k];
  lsSet('myday:calls-fired', fired);
}
setInterval(checkReminders, 15000);
setInterval(checkAiCalls, 5000);

async function checkOwnerRole() {
  if (!store.user) { ownerRole = null; return; }
  try {
    const r = await sb.from('app_roles').select('role').eq('user_id', store.user.id).maybeSingle();
    ownerRole = r.data?.role || null;
    if (ui.tab === 'settings') render();
  } catch { /* ignore */ }
}

function downloadICS(r) {
  const BY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const start = (r.date || today()).replace(/-/g, '') + 'T' + r.time.replace(':', '') + '00';
  const esc2 = t => String(t).replace(/([,;\\])/g, '\\$1');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Moy den//RU', 'BEGIN:VEVENT', `UID:${r.id}@my-day`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`, `DTSTART;TZID=Asia/Dushanbe:${start}`, 'DURATION:PT15M',
    `SUMMARY:${esc2(r.title)}`, ...(r.date ? [] : [`RRULE:FREQ=WEEKLY;BYDAY=${(r.days || []).map(d => BY[d]).join(',')}`]),
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc2(r.title)}`, 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `napominanie-${r.time.replace(':', '')}.ics`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Открой скачанный файл — напоминание добавится в календарь');
}

// Обновляем «Сегодня» раз в минуту (текущий блок и минуты)
let lastScroll = 0; addEventListener('scroll', () => { lastScroll = Date.now(); }, { passive: true });
setInterval(() => { if (document.visibilityState === 'visible' && store.user && ui.tab === 'today' && Date.now() - lastScroll > 4000 && !document.querySelector('#app :focus') && $('#modal').hidden) { planCache.clear(); render(); } }, 60000);
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
  if (!store.user) return;
  if (hiddenAt && Date.now() - hiddenAt > 30 * 60000 && !ai.busy) { // вернулся спустя 30+ минут — это новый вход
    setChat(null); ai.msgs = []; ai.view = 'chat'; ai.fresh = true;
    if (!ai.open) { ui.tab = 'today'; ui.date = null; render(); window.scrollTo(0, 0); } else renderAI();
  }
  pull().then(() => { checkAiCalls(); checkReminders(); });
});

// ---------- Старт ----------
// Важно: внутри onAuthStateChange нельзя ждать запросы Supabase (будет взаимная блокировка),
// поэтому обработка откладывается через setTimeout.
sb.auth.onAuthStateChange((event, session) => { setTimeout(() => onAuth(event, session), 0); });
async function onAuth(event, session) {
  if (event === 'PASSWORD_RECOVERY') {
    setTimeout(() => modal('Новый пароль', pwField('Новый пароль', 'pw', 'new-password'), async fd => {
      const { error } = await sb.auth.updateUser({ password: fd.get('pw') }); toast(error ? 'Ошибка: ' + error.message : 'Пароль изменён'); if (!error) closeModal();
    }), 300);
  }
  const user = session?.user || null;
  if (user && store.user?.id !== user.id) {
    await initUser(user);
    const th = profile().theme; if (th) applyTheme(th);
    checkOwnerRole();
    syncPushStatus().then(() => setTimeout(() => maybePromptPush(0), 2200));
    handleCallQueryParams();
    setTimeout(checkAiCalls, 1200);
    ensureLetters().finally(() => setTimeout(checkLetters, 3600));
    setTimeout(() => { checkBadges(); checkWeekly(); }, 5000);
  } else if (!user && store.user) {
    clearUser(); ownerRole = null; ui.settingsSub = null;
    pushPromptShown = false; pushState.subscribed = false; pushState.endpoint = null;
    Object.assign(adminUsers, { loaded: false, loading: false, error: '', list: [], q: '', filter: 'all' });
    Object.assign(ai, { msgs: [], chats: [], memory: [], status: null, loaded: false, fresh: false, open: false });
    endCall(); setChat(null); ui.tab = 'today';
  }
  render();
}

(async () => {
  const { data } = await sb.auth.getSession();
  if (!data.session) render();
})();

// ---------- Автообновление и приём звонков от Service Worker ----------
// Новый service worker сразу активируется (skipWaiting) — тогда перезагружаем страницу один раз,
// чтобы показать новую версию без очистки кэша. Проверяем обновления при каждом открытии/возврате.
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    const go = () => (ai.busy || callUI.active ? setTimeout(go, 500) : location.reload()); go(); // не перезапускаемся во время ответа или звонка
  });
  navigator.serviceWorker.addEventListener('message', e => {
    const m = e.data; if (!m) return;
    if (m.type === 'incoming_call' && m.data) {
      const d = m.data;
      const fallback = { id: d.call_id || 'push', kind: d.type === 'ai_notify' ? 'notify' : 'call', title: d.call_title || d.title || 'Звонок помощника', message: d.speech || d.body || d.title, time: d.time || hm(nowInTZ().minutes) };
      openCallById(d.call_id, { autoAnswer: !!m.autoAnswer, fallback });
    } else if (m.type === 'snooze_call' && m.data) {
      const d = m.data;
      snoozeCall({ id: d.call_id, title: d.call_title || d.title || 'Звонок помощника', message: d.speech || d.body || '', kind: 'call' }, 5);
    } else if (m.type === 'push_event' && m.data) {
      beep(); toast(m.data.title || 'Уведомление');
    }
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
    const check = () => reg.update().catch(() => {});
    check();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, 30 * 60000);
  }).catch(() => { /* без офлайна */ });
}
