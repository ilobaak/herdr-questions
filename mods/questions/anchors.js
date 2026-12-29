// Only locate controls for questions already verified by the session helper.
// Every returned position is a physical terminal row, including scrollback.
function plain(text) {
  return text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|`|~~/g, "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/(^|\s)(\*|__?)([^\s*_][^\n*_]*?)\2(?=\s|[.,!?;:]|$)/g, "$1$3")
    .replace(/\s+/g, " ").trim();
}

function terminalLines(rows) {
  let fence = "";
  return rows.map(({ text }) => {
    const line = text.trim();
    if (fence) {
      if (line.startsWith(fence)) fence = "";
      return null;
    }
    const marker = /^(?:•\s+)?(```+|~~~+)/.exec(line);
    if (marker) fence = marker[1];
    return fence || line.startsWith(">") ? null : plain(line);
  });
}

const heading = /^(?:(?:[?•●◦*+-]|#{1,6}|\d+[.)])\s+)+/;
const choice = /^(?:[•●◦*-]\s+)?(?:([a-z])[.)]\s+)?(.+)$/i;

function lastLine(lines, i, end, part, target, continuation) {
  while (part && target.startsWith(part)) {
    if (part === target) return i;
    if (++i >= end || !lines[i]) break;
    // Wrapping can separate two words or split a single word at the grid edge.
    const next = continuation ? continuation(lines[i]) : lines[i];
    part += (target[part.length] === " " ? " " : "") + next;
  }
  return -1;
}

function optionsAt(options, lines, from, end, first) {
  const result = options.map(() => null);
  let index = 0, lastRow = null;
  for (let i = from; i < end && index < options.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const match = choice.exec(line);
    if (!match || match[2] === line) {
      if (index) break;
      continue;
    }
    const label = match[1]?.toUpperCase();
    const k = label ? label.charCodeAt(0) - 65 : index;
    if (k < index || k >= options.length) continue;
    const last = lastLine(lines, i, end, match[2], plain(options[k]));
    if (last < 0) {
      if (index) break;
      continue;
    }
    result[k] = first + i;
    if (k === options.length - 1) lastRow = first + last;
    index = k + 1;
    i = last;
  }
  return { marks: result, last: lastRow };
}

function cellText(line) {
  return line.replace(/\\?\|/g, " ").replace(/[│ ]+/g, " ").trim();
}

function tableAt(table, lines, from, end, first) {
  const result = table.rows.map(() => null);
  const cells = [table.headers, ...table.rows].map(row => cellText(plain(row.join(" "))));
  let index = 0, lastRow = null;
  for (let i = from; i < end && index < cells.length; i++) {
    const line = lines[i];
    if (!line || /^[-|─━│┼┌┬┐├┤└┴┘: ]+$/.test(line)) continue;
    const last = lastLine(lines, i, end, cellText(line), cells[index], cellText);
    if (last < 0) {
      if (index) break;
      continue;
    }
    if (index) result[index - 1] = first + i;
    if (index === table.rows.length) lastRow = first + last;
    index++;
    i = last;
  }
  return { marks: result, last: lastRow };
}

export function locateQuestions(questions, grid) {
  const found = questions.map(() => null);
  if (!grid?.rows?.length) return found;
  const lines = terminalLines(grid.rows);
  const { first } = grid;
  let end = lines.length;
  for (let k = questions.length - 1; k >= 0; k--) {
    const question = questions[k];
    const title = plain(question.title);
    for (let i = end - 1; i >= 0; i--) {
      if (!lines[i]) continue;
      const last = lastLine(lines, i, end, lines[i].replace(heading, ""), title);
      if (last < 0) continue;
      let stop = last + 1;
      while (stop < end && !/^(?:[?›]|#{1,6}|\d+[.)])\s+/.test(lines[stop])) stop++;
      const args = [lines, last + 1, stop, first];
      const anchor = { title: first + i, last: first + last, options: [], table: [] };
      if (question.options?.length) {
        const match = optionsAt(question.options, ...args);
        anchor.options = match.marks;
        anchor.last = match.last;
      } else if (question.table) {
        const match = tableAt(question.table, ...args);
        anchor.table = match.marks;
        anchor.last = match.last;
      }
      found[k] = anchor;
      end = i;
      break;
    }
  }
  return found;
}
