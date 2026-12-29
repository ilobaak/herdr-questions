const fieldSpace = 88;
const minSpace = 26;

function inView(grid, n) {
  return n != null && n >= grid.offset && n < grid.offset + grid.len;
}

function viewport(grid) {
  const end = grid.offset + grid.len;
  const marker = grid.rows?.findIndex((row, i) =>
    inView(grid, grid.first + i) && /^\s*↓\s*Back to bottom\b/i.test(row.text));
  const bottom = marker >= 0 ? grid.first + marker : end;
  const pinned = grid.first === grid.offset && /^\s*›\s/.test(grid.rows?.[0]?.text);
  const top = grid.offset + (pinned ? 1 : 0);
  return { top, bottom, pinned, scrolled: bottom < grid.total };
}

export function answerSpace(grid, anchors) {
  if (grid.inlineRows != null || grid.columns <= 5) return 0;
  const { top, bottom, scrolled } = viewport(grid);
  const room = anchors.filter(a => inView(grid, a?.last)).map(({ title, last }) => {
    const first = grid.first < grid.offset ? last : (title ?? last);
    const rows = scrolled ? bottom - 1 - last : first - top;
    return Math.floor(grid.reserve + rows * grid.ch);
  }).sort((a, b) => b - a);
  let reserve = 0;
  for (let i = 0; i < Math.min(room.length, 3); i++) {
    reserve = Math.max(reserve, Math.min(room[i], (i + 1) * fieldSpace));
  }
  return reserve >= minSpace ? reserve : 0;
}

function fitFields(grid, anchors) {
  const fields = anchors.filter(a => inView(grid, a?.last));
  if (!fields.length || grid.columns <= 5) return { fields: [] };
  if (grid.inlineRows == null) {
    const count = Math.min(fields.length, Math.floor(grid.reserve / minSpace));
    const space = count ? Math.min(fieldSpace, Math.floor(grid.reserve / count)) : 0;
    return { fields: fields.slice(0, count), space };
  }
  const { top, bottom, pinned, scrolled } = viewport(grid);
  const trimBottom = scrolled && !pinned;
  if (!trimBottom) fields.reverse();
  let count = 0, rows = 0;
  for (const anchor of fields) {
    const room = trimBottom ? bottom - 1 - anchor.last : anchor.title - top;
    const perField = Math.floor(Math.min(grid.inlineRows, room) / (count + 1));
    if (perField * grid.ch < minSpace) break;
    rows = Math.min(Math.max(1, Math.round(fieldSpace / grid.ch)), perField);
    count++;
  }
  const removed = count * rows;
  return { fields: fields.slice(0, count), space: rows * grid.ch, rows, removed,
    trim: trimBottom ? bottom - removed : top };
}

export function positions(grid, anchors) {
  const gaps = [];
  const { fields, space, rows, removed = 0, trim } = fitFields(grid, anchors);
  let shift = 0;
  const boxes = anchors.map(anchor => {
    if (!anchor) return null;
    const checks = checkboxes(grid, anchor, shift, trim, removed);
    let field = null;
    if (fields.includes(anchor)) {
      const cut = anchor.last >= trim ? removed : 0;
      const y = grid.y + (anchor.last + 1 - grid.offset - cut) * grid.ch + shift;
      const inset = 2 * grid.cw;
      field = { x: grid.x + inset, y: y + 3, w: Math.min(900, grid.columns * grid.cw - 2 * inset), h: space - 6 };
      gaps.push(rows ? { after: anchor.last, rows } : { after: anchor.last, px: space });
      shift += space;
    }
    return { field, checks };
  });
  return { gaps, boxes, trim };
}

function checkboxes(grid, anchor, shift, trim, removed) {
  const { first, offset, len, rows, cw, ch, x, y, columns } = grid;
  const at = n => rows[n - first];
  const top = n => y + (n - offset - (n >= trim ? removed : 0)) * ch + shift;
  const visible = n => n !== null && n >= offset && n < offset + len && at(n);
  const marks = anchor.options.length ? anchor.options : anchor.table;
  return marks.map(n => {
    if (n >= trim && n < trim + removed) return null;
    const line = visible(n);
    if (!line) return null;
    const marker = line.text.trimStart();
    const bullet = /^[•●◦*-]\s|^[│|]\s/.test(marker);
    const w = Math.min(15, ch - 1, 2 * cw);
    // Prefer the bullet or left indentation. Keep letter labels intact.
    let left = x + line.start * cw;
    if (bullet) left += (cw - w) / 2;
    else if (left >= w + 2) left -= w + 2;
    else left = x + (line.end + 1) * cw;
    if (left + w > x + columns * cw) return null;
    return { x: Math.max(0, left), y: top(n), w, h: ch };
  });
}
