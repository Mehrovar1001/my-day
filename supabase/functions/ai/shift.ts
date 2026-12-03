// Изменение блоков на конкретный день без наложений.
// Если блок сдвинулся или стал длиннее — следующие блоки сдвигаются, а время забирается
// из «гибких» блоков (свободное время, отдых), которые при этом сжимаются.
export type Block = { id: string; start_time: string; end_time: string; title: string; kind?: string; area?: string; steps_text?: string | null };
export type Change = { block_id: string; start_time?: string; end_time?: string; title?: string; delete?: boolean; replace?: string };

const toM = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const toHM = (m: number) => { m = Math.max(0, Math.min(23 * 60 + 59, m)); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
// школу и сон не двигаем никогда
export const isFixed = (b: Block) => b.kind === 'school' || /школ|school/i.test(b.title);
export const isFlexible = (b: Block) => b.kind === 'free' || b.kind === 'rest' || /свобод|отдых|free/i.test(b.title);

// Находит блок дня, соответствующий block_id: по id, иначе по тому же виду/названию (для других типов дней)
export function matchBlock(blocks: Block[], id: string, ref?: Block): Block | undefined {
  return blocks.find(b => b.id === id)
    || (ref ? blocks.find(b => ref.kind && ref.kind !== 'custom' && b.kind === ref.kind) || blocks.find(b => b.title === ref.title) : undefined);
}

export function applyDayChanges(src: Block[], changes: Change[], refs: Record<string, Block>, fit = true, adds: Block[] = []): { blocks: Block[]; notes: string[]; missing: string[] } {
  let blocks = src.map(b => ({ ...b }));
  const notes: string[] = []; const missing: string[] = [];
  // новые блоки вставляем как «изменение» существующего: соседние сдвигаются, время берётся из свободного
  const all: (Change & { add?: Block })[] = [...changes, ...adds.map(a => ({ block_id: a.id, start_time: a.start_time, end_time: a.end_time, add: a }))];
  for (const c of all) {
    if (c.add) { blocks.push({ ...c.add }); notes.push(`добавлен «${c.add.title}» ${c.add.start_time}–${c.add.end_time}`); }
    const b = c.add ? blocks[blocks.length - 1] : matchBlock(blocks, c.block_id, refs[c.block_id]);
    if (!b) { missing.push(refs[c.block_id]?.title || c.block_id); continue; }
    if (c.delete) { blocks = blocks.filter(x => x !== b); notes.push(`убран «${b.title}»`); continue; }
    if (c.replace) { // другое занятие на том же месте
      const was = b.title; b.id = `${b.id}-r`; b.kind = 'custom'; b.title = String(c.replace).slice(0, 80); b.steps_text = b.title; // один шаг с галочкой
      if (/ielts|speaking|writing|listening|reading|англ/i.test(b.title)) b.area = 'ielts';
      notes.push(`вместо «${was}» — «${b.title}»`);
      if (!c.start_time && !c.end_time) continue;
    }
    const oldS = toM(b.start_time), oldE = toM(b.end_time); const len = Math.max(5, oldE - oldS);
    let s = c.start_time ? toM(c.start_time) : oldS;
    let e = c.end_time ? toM(c.end_time) : (c.start_time ? s + len : oldE);
    if (c.end_time && !c.start_time && e <= s) e = s + 5;
    if (e <= s) e = s + len;
    b.start_time = toHM(s); b.end_time = toHM(e); if (c.title) b.title = String(c.title).slice(0, 80);
    if (!c.add && !c.replace) notes.push(`«${b.title}» ${b.start_time}–${b.end_time}`);
    if (!fit) continue;
    const sorted = () => blocks.sort((x, y) => toM(x.start_time) - toM(y.start_time) || (x === b ? -1 : 1));
    sorted();
    // освободилось место перед блоком — продлеваем предыдущий отдых, чтобы не было «дыры»
    const prev = blocks.filter(x => x !== b && toM(x.end_time) <= oldS + 1 && toM(x.end_time) >= oldS - 1).find(isFlexible);
    if (!c.add && prev && s > oldS && s > toM(prev.start_time)) {
      const nextStart = Math.min(...blocks.filter(x => x !== prev && x !== b && toM(x.start_time) >= toM(prev.end_time)).map(x => toM(x.start_time)), s);
      if (nextStart > toM(prev.end_time)) prev.end_time = toHM(nextStart);
    }
    // новый блок внутри другого (обычного): делим его, остаток идёт сразу после нового
    let cont: Block | null = null;
    if (c.add) {
      const host = blocks.find(x => x !== b && !isFlexible(x) && toM(x.start_time) < s && toM(x.end_time) > s);
      if (host) {
        const rest = toM(host.end_time) - s; host.end_time = toHM(s);
        cont = { ...host, id: `${host.id}-cont`, kind: 'custom', steps_text: null, title: `${host.title.replace(/ \(продолжение\)$/, '')} (продолжение)`, start_time: toHM(e), end_time: toHM(e + rest) };
        blocks.push(cont); notes.push(`«${host.title}» разделён: до ${host.end_time}, продолжение ${cont.start_time}–${cont.end_time}`);
      }
    }
    // блоки ДО нового времени, на которые наехали: гибкий укорачиваем, обычный сдвигаем раньше (время — из отдыха перед ним)
    let back = s;
    for (const x of blocks.filter(x => x !== b && x !== cont && toM(x.start_time) < s).sort((p, q) => toM(q.end_time) - toM(p.end_time))) {
      const xs = toM(x.start_time), xe = toM(x.end_time);
      if (xe <= back) break;
      if (isFixed(x)) { notes.push(`⚠ пересекается со «${x.title}» (${x.start_time}–${x.end_time}) — школу не двигаю`); break; }
      if (isFlexible(x)) {
        if (xs < back) { x.end_time = toHM(back); notes.push(`«${x.title}» короче: до ${x.end_time}`); break; }
        blocks = blocks.filter(y => y !== x); notes.push(`«${x.title}» убрано (время ушло на сдвиг)`); continue;
      }
      x.end_time = toHM(back); x.start_time = toHM(back - (xe - xs)); back = toM(x.start_time);
      notes.push(`«${x.title}» → ${x.start_time}–${x.end_time}`);
    }
    // следующие блоки: сдвигаем вниз, пока не упрёмся в гибкий блок, который «съест» сдвиг
    let cursor = cont ? toM(cont.end_time) : e;
    const after = blocks.filter(x => x !== b && x !== cont && toM(x.start_time) >= s).sort((p, q) => toM(p.start_time) - toM(q.start_time));
    // время берём прежде всего из «Свободного времени»; отдых/еду просто сдвигаем, если свободное время есть дальше
    const isFree = (x: Block) => x.kind === 'free' || /свобод|free/i.test(x.title);
    const absorb = after.some(isFree) ? isFree : isFlexible;
    for (const x of after) {
      const xs = toM(x.start_time), xe = toM(x.end_time);
      if (xs >= cursor) break;
      if (isFixed(x)) { notes.push(`⚠ пересекается со «${x.title}» (${x.start_time}–${x.end_time}) — школу не двигаю`); break; }
      if (absorb(x)) {
        if (cursor < xe) { x.start_time = toHM(cursor); notes.push(`«${x.title}» короче: с ${x.start_time}`); break; }
        blocks = blocks.filter(y => y !== x); notes.push(`«${x.title}» убрано (время ушло на сдвиг)`); continue;
      }
      x.start_time = toHM(cursor); x.end_time = toHM(cursor + (xe - xs)); cursor = toM(x.end_time);
      notes.push(`«${x.title}» → ${x.start_time}–${x.end_time}`);
    }
  }
  blocks = blocks.filter(x => toM(x.end_time) > toM(x.start_time)).sort((x, y) => toM(x.start_time) - toM(y.start_time));
  return { blocks, notes, missing };
}
