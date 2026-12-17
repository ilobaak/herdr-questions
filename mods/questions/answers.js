function utf8Length(text) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
  }
  return bytes;
}

export class Answer {
  constructor(question) {
    this.id = question.id;
    this.title = question.title;
    this.options = question.options ?? [];
    this.skipped = false;
    this.selection = null;
    this.editing = false;
    this.drafts = new Map();
    this.source = null;
  }

  get draft() {
    return this.drafts.get(this.source) ?? this.options[this.source] ?? "";
  }

  get pending() {
    return this.editing && !this.skipped ? this.draft.trim() : "";
  }

  get value() {
    return this.skipped || this.editing ? "" : this.selection?.text ?? "";
  }

  get status() {
    if (this.skipped) return "Skipped";
    if (this.editing) return "Draft";
    return this.selection ? "Answered" : "Unanswered";
  }

  get selectedOption() {
    return this.value && this.selection.kind === "choice" ? this.selection.source : null;
  }

  choose(index) {
    const deselect = this.selectedOption === index;
    this.skipped = this.editing = false;
    this.selection = deselect ? null : { kind: "choice", source: index, text: this.options[index] };
  }

  edit(source = null) {
    this.skipped = false;
    this.source = source;
    this.editing = true;
  }

  type(text) {
    if (this.editing) this.drafts.set(this.source, text);
  }

  cancel() {
    if (this.selection?.kind === "custom") this.type(this.selection.text);
    this.editing = false;
  }

  confirm() {
    const text = this.pending;
    if (!text) return false;
    this.selection = { kind: "custom", source: this.source, text };
    this.drafts.set(this.source, text);
    this.editing = false;
    return true;
  }
}

export class Answers {
  constructor(questions) {
    this.rows = questions.map(q => new Answer(q));
    this.current = 0;
  }

  totals() {
    let answered = 0, skipped = 0, drafts = 0;
    for (const row of this.rows) {
      if (row.value) answered++;
      else if (row.skipped) skipped++;
      else if (row.pending) drafts++;
    }
    const remaining = this.rows.length - answered - skipped;
    return { answered, skipped, remaining, drafts, blank: remaining - drafts };
  }

  nextOpen(from = this.current + 1) {
    for (let n = 0; n < this.rows.length; n++) {
      const index = (from + n) % this.rows.length;
      const row = this.rows[index];
      if (!row.skipped && !row.value) return index;
    }
    return -1;
  }

  page(width) {
    const total = this.rows.length;
    const columns = Math.max(1, Math.floor(width / 560));
    const start = Math.floor(this.current / columns) * columns;
    const end = Math.min(start + columns, total);
    const label = (start + 1 === end ? String(end) : (start + 1) + "–" + end) + " of " + total;
    return { start, end, columns, label, multiple: total > columns };
  }

  replyError(note) {
    note = note.trim();
    if (utf8Length(note) > 16384) return "Shorten the note to 16 KiB or less.";
    const blocks = [];
    for (const [i, row] of this.rows.entries()) {
      if (!row.value) continue;
      if (utf8Length(row.value) > 16384) return "Shorten answer " + (i + 1) + " to 16 KiB or less.";
      blocks.push((i + 1) + ". " + row.title + "\n" + row.value);
    }
    if (note) blocks.push(blocks.length ? "Note\n" + note : note);
    return utf8Length(blocks.join("\n\n")) > 65536 ? "Shorten the combined reply to 64 KiB or less." : "";
  }

  payload(note) {
    const answers = [];
    for (const row of this.rows) {
      if (row.value) answers.push({ id: row.id, text: row.value });
    }
    return { answers, note: note.trim() };
  }

  copy(note) {
    const lines = [];
    for (const row of this.rows) {
      const text = row.editing ? row.draft : row.selection?.text;
      if (text) lines.push(row.title + "\n" + text);
    }
    if (note.trim()) lines.push(note.trim());
    return lines.join("\n\n");
  }
}
