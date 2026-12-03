// Изменение блоков на конкретный день без наложений.
// Если блок сдвинулся или стал длиннее — следующие блоки сдвигаются, а время забирается
// из «гибких» блоков (свободное время, отдых), которые при этом сжимаются.
export type Block = { id: string; start_time: string; end_time: string; title: string; kind?: string; area?: string; steps_text?: string | null };
export type Change = { block_id: string; start_time?: string; end_time?: string; title?: string; delete?: boolean };

const toM = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const toHM = (m: number) => { m = Math.max(0, Math.min(23 * 60 + 59, m)); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
export const isFlexible = (b: Block) => b.kind === 'free' || b.kind === 'rest' || /свобод|отдых|free/i.test(b.title);

// Находит блок дня, соответствующий block_id: по id, иначе по тому же виду/названию (для других типов дней)
export function matchBlock(blocks: Block[], id: string, ref?: Block): Block | undefined {
  return blocks.find(b => b.id === id)
    || (ref ? blocks.find(b => ref.kind && ref.kind !== 'custom' && b.kind === ref.kind) || blocks.find(b => b.title === ref.title) : undefined);
}

export function applyDayChanges(src: Block[], changes: Change[], refs: Record<string, Block>, fit = true): { blocks: Block[]; notes: string[]; missing: string[] } {
  let blocks = src.map(b => ({ ...b }));
  const notes: string[] = []; const missing: string[] = [];
  for (const c of changes) {
    const b = matchBlock(blocks, c.block_id, refs[c.block_id]);
    if (!b) { missing.push(refs[c.block_id]?.title || c.block_id); continue; }
    if (c.delete) { blocks = blocks.filter(x => x !== b); notes.push(`убран «${b.title}»`); continue; }
    const oldS = toM(b.start_time), oldE = toM(b.end_time); const len = oldE - oldS;
    let s = c.start_time ? toM(c.start_time) : oldS;
    let e = c.end_time ? toM(c.end_time) : (c.start_time ? s + len : oldE);
    if (c.end_time && !c.start_time && e <= s) e = s + 5;
    if (e <= s) e = s + len;
    b.start_time = toHM(s); b.end_time = toHM(e); if (c.title) b.title = String(c.title).slice(0, 80);
    notes.push(`«${b.title}» ${b.start_time}–${b.end_time}`);
    if (!fit) continue;
    const sorted = () => blocks.sort((x, y) => toM(x.start_time) - toM(y.start_time) || (x === b ? -1 : 1));
    sorted();
    // освободилось место перед блоком — продлеваем предыдущий отдых, чтобы не было «дыры»
    const prev = blocks.filter(x => x !== b && toM(x.end_time) <= oldS + 1 && toM(x.end_time) >= oldS - 1).find(isFlexible);
    if (prev && s > oldS && s > toM(prev.start_time)) prev.end_time = toHM(Math.min(s, toM(prev.end_time) + (s - oldS)));
    // предыдущие блоки, на которые наехали: гибкий — укорачиваем, обычный — сдвигаем раньше нельзя, оставляем как есть
    for (const x of blocks) {
      if (x === b || toM(x.start_time) >= s || toM(x.end_time) <= s) continue;
      if (isFlexible(x)) { if (toM(x.start_time) < s) { x.end_time = toHM(s); notes.push(`«${x.title}» короче: до ${x.end_time}`); } }
    }
    // следующие блоки: сдвигаем вниз, пока не упрёмся в гибкий блок, который «съест» сдвиг
    let cursor = e;
    const after = blocks.filter(x => x !== b && toM(x.start_time) >= s).sort((p, q) => toM(p.start_time) - toM(q.start_time));
    // время берём прежде всего из «Свободного времени»; отдых/еду просто сдвигаем, если свободное время есть дальше
    const isFree = (x: Block) => x.kind === 'free' || /свобод|free/i.test(x.title);
    const absorb = after.some(isFree) ? isFree : isFlexible;
    for (const x of after) {
      const xs = toM(x.start_time), xe = toM(x.end_time);
      if (xs >= cursor) break;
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
