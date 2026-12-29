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
    this.choices = new Set();
    this.exclusive = /\b(?:choose|pick|select|which|only)\s+(?:(?:only|just|exactly)\s+)?(?:one|1|a single)\b/i.test(this.title)
      || (this.options.length === 2 && this.options.some(s => /^yes\b/i.test(s)) && this.options.some(s => /^no\b/i.test(s)));
    this.table = question.table;
    this.checked = this.table && !this.options.length ? new Set() : null;
    this.skipped = false;
    this.selection = null;
    this.editMode = null;
    this.drafts = new Map();
    this.source = null;
  }

  get draft() {
    return this.drafts.get(this.source) ?? this.options[this.source] ?? "";
  }

  get editing() {
    return this.editMode !== null;
  }

  get pending() {
    return this.editing && !this.skipped ? this.draft.trim() : "";
  }

  get inlineText() {
    return this.editing ? this.draft : this.selection?.text ?? "";
  }

  get combined() {
    return this.choices.size > 1 || (this.choices.size === 1 && (!!this.selection || this.editMode === "details"));
  }

  get reply() {
    const text = this.inlineText.trim();
    const lines = [];
    if (this.checked?.size) {
      this.table.rows.forEach((cells, i) => {
        if (this.checked.has(i)) lines.push("- " + cells.join(" | "));
      });
    } else if (this.choices.size && this.editMode !== "replace") {
      this.options.forEach((option, i) => {
        if (this.choices.has(i)) lines.push(this.choices.size === 1 ? option : "- " + option);
      });
    }
    if (text) lines.push(text);
    return lines.join("\n");
  }

  get value() {
    if (this.skipped || this.pending) return "";
    return this.reply;
  }

  get status() {
    if (this.skipped) return "Skipped";
    if (this.value) return "Answered";
    return this.editing ? "Draft" : "Unanswered";
  }

  get selectedOption() {
    return !this.skipped && !this.editing && this.choices.size === 1 && !this.selection
      ? this.choices.values().next().value : null;
  }

  toggleRow(index) {
    this.skipped = false;
    if (!this.checked.delete(index)) this.checked.add(index);
  }

  toggleAll() {
    this.skipped = false;
    if (this.checked.size === this.table.rows.length) this.checked.clear();
    else this.table.rows.forEach((_, i) => this.checked.add(i));
  }

  choose(index) {
    const deselect = this.selectedOption === index;
    this.skipped = false;
    this.editMode = null;
    this.selection = null;
    this.choices.clear();
    if (!deselect) this.choices.add(index);
  }

  toggleOption(index) {
    this.skipped = false;
    if (this.editing) this.editMode = "details";
    if (this.choices.delete(index)) return;
    if (this.exclusive) this.choices.clear();
    this.choices.add(index);
  }

  writeInline(text) {
    this.selection = text ? { source: null, text } : null;
    if (text) this.drafts.set(null, text);
    else this.drafts.delete(null);
  }

  edit(source = null) {
    this.skipped = false;
    this.source = source;
    this.editMode = this.checked || this.combined ? "details" : "replace";
  }

  type(text) {
    if (this.editing) this.drafts.set(this.source, text);
  }

  cancel() {
    if (this.selection) this.type(this.selection.text);
    this.editMode = null;
  }

  confirm() {
    const text = this.pending;
    if (!text) return false;
    if (this.editMode === "replace") this.choices.clear();
    this.selection = { source: this.source, text };
    this.drafts.set(this.source, text);
    this.editMode = null;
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
      const text = row.reply;
      if (text) lines.push(row.title + "\n" + text);
    }
    if (note.trim()) lines.push(note.trim());
    return lines.join("\n\n");
  }
}
