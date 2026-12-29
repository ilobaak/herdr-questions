import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Scrollbar, ScrollHandle, Textarea, TextareaState } from "gpui-base";
import { locateQuestions } from "./anchors.js";
import { answerSpace, positions } from "./positions.js";
import { run, terminalRows, theme } from "herdr";
import { Answer, Answers } from "./answers.js";
import { panelTheme } from "./colors.js";

const placements = {
  conversation: "Answer in the conversation",
  inline: "Show expanded list below terminal",
  tray: "Show compact row below terminal",
  side: "Show panel on the right",
};
const icon = (name, size = 15) => svg("mods/questions/" + name + ".svg").size(size).flex_none();
const space = () => div().flex_1().min_w(0);

function button(t, id, label, click, { glyph, title, primary, disabled } = {}) {
  const name = title || label;
  return h_flex().id(id).accessibility_label(name).flex_none().items_center().justify_center()
    .h(primary ? 28 : 25).px(glyph ? 5 : 7).gap(4).rounded(5).text_size(12)
    .text_color(primary ? t.accent_foreground : t.accent)
    .when(primary, el => el.bg(t.accent).font_semibold())
    .when(!!title, el => el.tooltip(title))
    .when(!!glyph, el => el.child(icon(glyph)))
    .when(!!label, el => el.child(label))
    .when(!!disabled, el => primary ? el.bg(t.field.surface).text_color(t.field.muted) : el.text_color(t.muted))
    .when(!disabled, el => el.cursor_pointer().hover(s => primary ? s.opacity(0.85) : s.bg(t.hover))
      .on_click((_event, cx) => { click(cx); cx.notify(); }));
}

function scroller(id, list, scroll) {
  const content = list.id(id).absolute().inset_0().overflow_y_scroll().pr(7);
  if (scroll) content.track_scroll(scroll);
  return div().relative().flex_1().min_h(0).child(content)
    .child(Scrollbar.vertical(id).absolute().inset_0());
}

export class QuestionForm {
  constructor(questions, cx) {
    this.group = new Answers([]);
    this.focus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.trayScroll = ScrollHandle.new();
    this.anchors = [];
    this.editors = new Map();
    this.append(questions);
    this.note = InputState.new({ placeholder: "Add a note (optional)" });
    this.note.on("submit", (event, task) => {
      if (!event.shift && !event.secondary && this.screen === "answers") this.send(task);
    });
    this.sending = false;
    this.api = null;
  }

  append(questions) {
    this.screen = "answers";
    for (const question of questions) {
      const row = new Answer(question);
      const index = this.group.rows.push(row) - 1;
      const placeholder = row.options.length || row.checked ? "Write an answer or add details…" : "Type your answer…";
      const field = TextareaState.new({ placeholder, rows: 2 });
      this.editors.set(index, field);
      field.on("focus", (_event, task) => {
        this.group.current = index;
        task.notify();
      });
      field.on("blur", (_event, task) => {
        if (this.openEditor === index) this.closeInline(false);
        task.notify();
      });
      field.on("change", (_event, task) => {
        if (this.locked || row.skipped) return;
        if (row.editing) row.type(field.value());
        else if (this.api.mode === "conversation" && field.value() !== row.inlineText) row.writeInline(field.value());
        else return;
        task.notify();
      });
      field.on("submit", (event, task) => this.editorSubmit(index, event, task));
    }
  }

  suspend() {
    this.closeInline();
    this.api = null;
    this.screen = "answers";
    this.note.blur();
    for (const field of this.editors.values()) field.blur();
  }

  release() {
    this.resizeTimer?.cancel();
    this.suspend();
    this.note.release();
    this.focus.release();
    this.scroll.release();
    this.trayScroll.release();
    for (const field of this.editors.values()) field.release();
    this.editors.clear();
  }

  get locked() {
    return !this.api || this.api.busy || this.sending;
  }

  jump(index) {
    if (index < 0 || index >= this.group.rows.length || !this.api) return;
    this.screen = "answers";
    this.group.current = index;
    if (this.api.mode === "conversation") {
      const { grid, terminal } = this.api;
      const target = this.anchors[index]?.title ?? this.findRow(index);
      if (target == null) this.move("tray");
      else {
        const lines = target - grid.offset - 2;
        if (lines) run("terminal.scroll", { terminal, lines });
      }
      return;
    }
    this.focus.focus();
    if (this.api.mode === "tray") this.trayScroll.scroll_to_item(0);
    else this.scroll.scroll_to_item(index);
  }

  // Only an explicit jump scans beyond the local viewport. If the prompt
  // has fallen out of scrollback the same answers are available in the tray.
  findRow(index) {
    const { grid, terminal } = this.api;
    if (!grid) return null;
    const question = this.group.rows[index];
    let end = grid.total;
    while (end > 0 && grid.total - end < 2048) {
      const first = Math.max(0, end - 128);
      const chunk = terminalRows(terminal, first, end - first);
      if (!chunk || chunk.total !== grid.total) return null;
      const rows = chunk.rows.map(r => ({ text: r.cells.map(c => c.text || " ").join("").trimEnd() }));
      const match = locateQuestions([question], { ...grid, first, rows })[0];
      if (match) return match.title;
      if (!first) break;
      end = first + 12;
    }
    return null;
  }

  move(mode) {
    this.closeInline();
    this.screen = "answers";
    if (mode === "side" || mode === "inline") this.scroll.scroll_to_item(this.group.current);
    if (mode === "conversation") this.syncFields();
    this.api.move(mode);
  }

  syncFields() {
    this.group.rows.forEach((row, index) => {
      const field = this.editors.get(index);
      if (field.value() !== row.inlineText) field.set_value(row.inlineText);
    });
  }

  edit(index, source) {
    if (this.locked) return;
    const row = this.group.rows[index];
    this.group.current = index;
    row.edit(source);
    const field = this.editors.get(index);
    field.set_value(row.draft);
    const end = row.draft.length;
    field.set_selected_range({ start: end, end });
    field.focus();
    if (this.api.mode !== "tray") this.scroll.scroll_to_item(index);
  }

  editorSubmit(index, event, cx) {
    const row = this.group.rows[index];
    if (!event.secondary || this.locked || row.skipped || (!row.editing && this.openEditor !== index)) return;
    // A native multiline control inserts a newline even on Ctrl+Enter.
    const field = this.editors.get(index);
    const caret = field.selected_range().end;
    const text = field.value();
    const value = text[caret - 1] === "\n" ? text.slice(0, caret - 1) + text.slice(caret) : text;
    if (row.editing) {
      row.type(value);
      this.finishEdit(index, true);
    } else {
      row.writeInline(value);
      field.set_value(value);
    }
    this.closeInline();
    cx.notify();
  }

  finishEdit(index, confirm) {
    const row = this.group.rows[index];
    if (this.locked || !row.editing || row.skipped) return;
    if (confirm && !row.confirm()) return;
    if (!confirm) row.cancel();
    this.editors.get(index).blur();
    if (this.api.mode === "conversation") this.syncFields();
    this.focus.focus();
  }

  send(cx, destination) {
    if (this.locked || this.api.disabled) return;
    if (this.screen === "destination" && (!destination || this.target !== destination)) return;
    this.closeInline();
    if (this.screen === "answers" && this.group.totals().remaining) {
      this.screen = "confirm";
      this.focus.focus();
      cx.notify();
      return;
    }
    if (this.screen === "confirm") {
      for (const row of this.group.rows) row.confirm();
    }
    this.screen = "answers";
    const payload = this.group.payload(this.note.value());
    if (!payload.answers.length && !payload.note) {
      this.api.collapse(cx);
      return;
    }
    this.showLimits = Boolean(this.group.replyError(payload.note));
    if (this.showLimits) {
      cx.notify();
      return;
    }
    if (destination) payload.destination = destination.token;
    this.sending = true;
    this.note.blur();
    this.api.submit(payload, cx);
    cx.notify();
  }

  navigate(t, page, position) {
    const { start, end, columns, label } = page;
    const n = this.group.rows.length;
    return h_flex().items_center().flex_none()
      .child(button(t, position + "-previous", "", () => this.jump(start - columns),
        { glyph: "previous", title: "Previous questions", disabled: start === 0 }))
      .child(button(t, position + "-go", label, () => {
        this.screen = this.screen === "pages" ? "answers" : "pages";
        this.focus.focus();
      }, { title: "Go to question" }).text_color(t.foreground).px(3))
      .child(button(t, position + "-next", "", () => this.jump(end),
        { glyph: "next", title: "Next questions", disabled: end === n }));
  }

  header(t, page, totals) {
    const { mode, width } = this.api;
    const { answered, skipped, remaining } = totals;
    const nav = mode === "tray" && page.multiple;
    const compact = width < (nav ? 420 : 288);
    const progress = skipped
      ? answered + " answered · " + skipped + " skipped · " + remaining + " left"
      : answered + " of " + this.group.rows.length + " answered";
    const header = h_flex().h(34).flex_none().px(6).items_center().gap(2).border_b(1).border_color(t.border);
    if (width > 560) header.child(div().px(6).font_semibold().child("Questions"));
    header.child(div().id("answer-progress").min_w(0).truncate().tooltip(progress).px(3)
      .text_size(12).text_color(remaining ? t.muted : t.done)
      .child(compact ? answered + "/" + this.group.rows.length + (skipped ? " · " + skipped + " skipped" : " answered") : progress))
      .child(space());
    if (nav) header.child(this.navigate(t, page, "header"));
    for (const dock of ["conversation", "side", "tray", "inline"]) {
      if (dock === mode || (dock === "conversation" && !this.api.conversation)) continue;
      header.child(button(t, "move-" + dock, "", () => this.move(dock),
        { glyph: dock, title: placements[dock] }).text_color(t.foreground));
    }
    return header.child(button(t, "minimize", "", cx => this.api.collapse(cx),
      { glyph: "collapse", title: "Collapse questions" }).text_color(t.muted));
  }

  option(t, row, index, text, k) {
    const inline = row.combined;
    const checkbox = inline && !row.exclusive;
    const selected = !row.skipped && row.choices.has(k);
    if (selected) t = t.choice;
    const mark = div().size(14).flex_none().border_1().border_color(selected ? t.accent : t.muted);
    if (checkbox) mark.rounded(3).when(selected, el => el.child(icon("check", 12).text_color(t.accent)));
    else mark.rounded_full().p(2).when(selected, el => el.child(div().size_full().rounded_full().bg(t.accent)));
    return h_flex().id("answer-" + index + "-" + k).accessibility_label((selected ? "Selected, " : "") + text)
      .flex_none().min_h(26).w_full().px(7).py(4).gap(7).items_center().rounded(5)
      .text_color(row.skipped ? t.muted : t.foreground)
      .when(selected, el => el.bg(t.surface))
      .when(!this.locked, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => {
        this.group.current = index;
        this.editors.get(index)?.blur();
        if (inline) row.toggleOption(k);
        else row.choose(k);
        cx.notify();
      }))
      .child(mark)
      .child(div().flex_1().min_w(0).whitespace_normal().child(text))
      .when(selected && !checkbox, el => el.child(icon("check").text_color(t.accent)));
  }

  table(t, row, index) {
    const { headers, rows } = row.table;
    const table = v_flex().w_full().flex_none().rounded(5).border_1().border_color(t.border);
    const line = (cells, k) => {
      const header = k === -1;
      const selected = !row.skipped && row.checked?.has(k);
      const colors = header ? t.bar : selected ? t.choice : t;
      const item = h_flex().w_full().flex_none().items_center().gap(8).px(7).py(5)
        .text_size(header ? 12 : 13).text_color(row.skipped ? colors.muted : colors.foreground)
        .bg(colors.surface).when(header, el => el.font_semibold())
        .when(k < rows.length - 1, el => el.border_b(1).border_color(t.border));
      if (row.checked) {
        const mark = div().size(14).flex_none();
        if (!header) {
          mark.rounded(3).border_1().border_color(selected ? colors.accent : colors.muted);
          if (selected) mark.child(icon("check", 12).text_color(colors.accent));
          item.id("table-" + index + "-" + k)
            .accessibility_label((selected ? "Selected, " : "") + cells.join(", "))
            .when(!this.locked && !row.skipped, el => el.cursor_pointer().hover(s => s.bg(colors.hover))
              .on_click((_event, cx) => {
                this.group.current = index;
                row.toggleRow(k);
                cx.notify();
              }));
        }
        item.child(mark);
      }
      for (const cell of cells) item.child(div().flex_1().min_w(0).whitespace_normal().child(cell));
      return item;
    };
    table.child(line(headers, -1));
    rows.forEach((cells, k) => table.child(line(cells, k)));
    return table;
  }

  question(t, row, index, tray) {
    const id = "q" + index + "-";
    const meta = row.status;
    const selected = !row.editing && !row.skipped && !!row.selection;
    const disabled = this.locked;
    const panel = v_flex().id("question-" + index).min_w(0).gap(2).px(10).py(7).border_color(t.border)
      .when(tray, el => el.flex_1().items_start())
      .when(!tray, el => el.w_full().flex_none().border_b(1))
      .child(div().font_semibold().text_size(13.5).w_full().whitespace_normal().pb(2)
        .text_color(this.api.mode === "inline" ? t.accent : t.foreground).child((index + 1) + ". " + row.title));
    if (row.table?.prompt) {
      panel.child(div().w_full().whitespace_normal().text_color(t.muted).child(row.table.prompt));
    }
    if (row.table && !row.checked) panel.child(this.table(t, row, index));
    row.options.forEach((text, k) => panel.child(this.option(t, row, index, text, k)));
    const tools = h_flex().w_full().flex_none().items_center().flex_wrap().gap(2);
    if (row.checked && !row.skipped) {
      const count = row.checked.size;
      tools.child(button(t, id + "all", count === row.table.rows.length ? "Clear all" : "Select all", () => {
        this.group.current = index;
        row.toggleAll();
      }, { disabled })).child(div().text_size(12).text_color(t.muted).child(count + " selected"));
    }
    if (row.skipped) {
      tools.child(div().px(6).text_color(t.muted).child(meta));
    } else if (row.editing) {
      tools.child(div().px(5).text_color(t.accent).text_size(12).child((row.source === null ? "Custom answer" : "Edit selection") + " · Draft"));
    } else if (selected) {
      tools.child(icon("check").text_color(t.accent))
        .child(div().text_size(12).text_color(t.accent).child("Custom answer selected"))
        .child(button(t, id + "revise", "Edit", () => this.edit(index, row.selection.source), { disabled }));
    } else {
      const write = row.checked || row.combined ? "Add details" : row.options.length ? "Write a custom answer" : "Write an answer";
      tools.child(button(t, id + "custom", row.drafts.has(null) ? "Resume custom answer" : write,
        () => this.edit(index, null), { glyph: "edit", disabled }).text_color(t.muted));
      if (row.selectedOption !== null) {
        tools.child(button(t, id + "edit", row.drafts.has(row.selectedOption) ? "Resume edit" : "Edit selection",
          () => this.edit(index, row.selectedOption), { disabled }));
      }
    }
    tools.child(space()).child(button(t, id + "skip", row.skipped ? "Undo skip" : "Skip", () => {
      this.group.current = index;
      row.skipped = !row.skipped;
      if (row.skipped) this.editors.get(index)?.blur();
      else if (row.editing) this.editors.get(index).focus();
    }, { disabled }));
    if (row.editing && !row.skipped) tools.child(button(t, id + "cancel", "", () => this.finishEdit(index, false),
      { glyph: "close", title: "Cancel edit", disabled }));
    panel.child(tools);
    if (selected) {
      panel.child(div().w_full().flex_none().whitespace_normal().px(8).py(6).rounded(5)
        .bg(t.choice.surface).text_color(t.choice.foreground).border_1().border_color(t.choice.accent).child(row.selection.text));
    } else if (row.editing && !row.skipped) {
      const field = this.editors.get(index);
      // Include the padding in the click target around the two native text rows.
      panel.child(h_flex().w_full().flex_none().gap(6).items_end()
        .child(div().id(id + "input").min_w(0).flex_1().cursor_text()
          .on_click(() => { if (!this.locked) field.focus(); })
          .child(Textarea.new(field).accessibility_label("Answer to " + row.title)
            .min_w(0).w_full().px(6).pt(6).pb(9).text_size(13).bg(t.field.surface).text_color(t.field.foreground)
            .rounded(5).border_1().border_color(t.field.accent)))
        .when(row.editing, el => el.child(button(t, id + "confirm", "Confirm", () => this.finishEdit(index, true),
          { title: "Confirm answer (Ctrl+Enter)", primary: true, disabled: !row.pending }))));
    }
    if (row.checked) panel.child(this.table(t, row, index));
    return panel;
  }

  inlineCheck(t, row, i, k, box) {
    const checked = row.checked ?? row.choices;
    const selected = !row.skipped && checked.has(k);
    const label = row.checked ? row.table.rows[k].join(", ") : row.options[k];
    const color = selected ? t.accent : t.field.muted;
    const size = Math.floor(box.w);
    return h_flex().id("check-" + i + "-" + k).absolute().left(box.x).top(box.y)
      .w(box.w).h(box.h).items_center().justify_center()
      .accessibility_label((selected ? "Selected, " : "") + label)
      .cursor_pointer().on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_click((_event, cx) => {
        if (this.locked) return;
        this.closeInline();
        this.group.current = i;
        if (row.checked) row.toggleRow(k);
        else row.toggleOption(k);
        cx.notify();
      })
      .child(h_flex().size(size).items_center().justify_center()
        .bg(selected ? t.accent : t.field.surface).border_1().border_color(color)
        .rounded(!row.checked && row.exclusive ? size / 2 : 3)
        .when(selected, e => e.child(icon("check", size - 2).text_color(t.accent_foreground))));
  }

  closeInline(blur = true) {
    if (this.openEditor == null) return;
    const field = this.editors.get(this.openEditor);
    this.openEditor = null;
    this.editorLines = null;
    field.set_rows(2);
    if (blur) field.blur();
  }

  inlineField(t, row, i, box) {
    const label = row.skipped ? "Undo skip" : row.inlineText || (row.value ? "Add details…" : "Write an answer…");
    const item = h_flex().id("write-" + i).absolute().left(box.x).top(box.y)
      .w(box.w).h(box.h).gap(6).items_center().text_size(14)
      .text_color(t.field.foreground);
    item.child(h_flex().id("answer-box-" + i).min_w(0).flex_1().h_full().items_start().rounded(5)
      .px(box.w > 70 ? 10 : 1).py(Math.min(7, (box.h - 20) / 2)).overflow_hidden()
      .bg(t.field.surface).border_1().border_color(row.value ? t.done : t.border)
      .hover(el => el.border_color(t.accent)).cursor_text().accessibility_label("Answer to " + row.title)
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_click((_event, cx) => {
        if (this.locked) return;
        this.group.current = i;
        if (row.skipped) row.skipped = false;
        else {
          this.closeInline();
          this.openEditor = i;
          this.editors.get(i).focus();
        }
        cx.notify();
      })
      .when(box.w < 70, el => el.child(icon("edit", 11).text_color(t.accent)))
      .when(box.w >= 70, el => el.child(div().flex_1().min_w(0).whitespace_normal()
        .text_color(row.inlineText ? t.field.foreground : t.field.muted)
        .child(label))));
    if (box.w > 160 && !row.skipped && !this.locked) {
      item.child(h_flex().id("skip-" + i).w(40).flex_none().justify_center().rounded(3).cursor_pointer()
        .bg(t.surface).text_color(t.muted).hover(el => el.text_color(t.accent))
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
        .on_click((_event, cx) => {
          this.closeInline();
          row.skipped = true;
          cx.notify();
        }).child("Skip"));
    }
    return item;
  }

  inlineEditor(t, row, i, box) {
    const field = this.editors.get(i);
    const lines = Math.max(1, Math.floor((box.h - 8) / 22));
    if (this.editorLines !== lines) {
      field.set_rows(lines);
      this.editorLines = lines;
    }
    return h_flex().id("typing-" + i).absolute().w(box.w).h(box.h).gap(6).items_center()
      .left(box.x).top(box.y).overflow_hidden()
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .child(h_flex().min_w(0).flex_1().h_full().items_center().px(10)
        .bg(t.field.surface).rounded(5).border_1().border_color(t.field.accent)
        .child(Textarea.new(field).accessibility_label("Answer to " + row.title)
          .min_w(0).flex_1().text_size(14).text_color(t.field.foreground)))
      .child(button(t, "done-" + i, "", () => {
        if (row.editing) this.finishEdit(i, true);
        this.closeInline();
      }, { glyph: "check", title: "Done (Ctrl+Enter)" }).w(40));
  }

  inlineBar(t, totals, visible) {
    const { width, status, disabled, busy } = this.api;
    const count = this.group.rows.length;
    const progress = totals.answered + "/" + count;
    const label = visible ? progress + (width >= 420 ? " answered" : "") : "Find questions";
    const bar = h_flex().id("inline-actions").absolute().bottom(0).left(0).right(0).h(34)
      .items_center().px(4).gap(2).bg(t.bar.surface).text_color(t.bar.foreground).border_t(1).border_color(t.border);
    bar.child(button(t, "jump-question", label, () => {
      this.closeInline();
      if (count === 1) this.jump(0);
      else this.screen = this.screen === "pages" ? "answers" : "pages";
    }, { title: status + " · Jump to question" }).text_color(t.bar.accent));
    if (width >= 600 && !busy) {
      bar.child(Input.new(this.note).accessibility_label("Add a note, Enter submits answers")
        .min_w(0).flex_1().h(26).rounded(4).px(5).text_size(12).bg(t.field.surface).text_color(t.field.foreground));
    } else bar.child(space());
    if (!busy) {
      if (width >= 530) bar.child(button(t, "move-side", "", () => this.move("side"),
        { glyph: "side", title: placements.side }));
      bar.child(button(t, "move-tray", "", () => this.move("tray"), { glyph: "tray", title: placements.tray }));
      if (width >= 460) bar.child(button(t, "move-inline", "", () => this.move("inline"),
        { glyph: "inline", title: placements.inline }));
      bar.child(button(t, "minimize", "", () => this.api.collapse(), { glyph: "collapse", title: "Collapse questions" }));
      bar.child(button(t, "discard", "", () => this.api.dismiss(), { glyph: "close", title: "Dismiss and discard answers" }));
    }
    if (disabled) {
      bar.child(button(t, "copy", "Copy drafts", cx => cx.write_to_clipboard(this.group.copy(this.note.value()))));
    } else {
      bar.child(button(t, "submit", busy ? "Sending…" : width < 480 ? "Submit" : "Submit answers",
        cx => this.send(cx), { primary: true, disabled: this.locked }));
    }
    return bar;
  }

  conversation(t, panel, totals, error) {
    const { grid, height, width } = this.api;
    const rows = this.group.rows;
    const anchors = grid ? locateQuestions(rows, grid) : [];
    this.anchors = anchors;
    const { gaps, boxes, trim } = positions(grid, anchors);
    if (grid?.inlineRows != null) run("questions.gaps", { gaps, trim });
    else if (grid) {
      if (grid.reserve) run("questions.gaps", { gaps });
      this.api.resize(answerSpace(grid, anchors));
    }
    let editor, visible = false;
    for (const [i, box] of boxes.entries()) {
      if (!box || this.screen !== "answers") continue;
      const row = rows[i];
      const { field, checks } = box;
      if (row.checked || row.options.length) checks.forEach((box, k) => {
        if (!box) return;
        visible = true;
        panel.child(this.inlineCheck(t, row, i, k, box));
      });
      if (field) {
        visible = true;
        if (i === this.openEditor) editor = this.inlineEditor(t, row, i, field);
        else panel.child(this.inlineField(t, row, i, field));
      }
    }
    if (editor) panel.child(editor);
    if (this.screen !== "answers") {
      const dialog = this.screen === "destination" ? this.destination(t)
        : this.screen === "confirm" ? this.confirmation(t, totals) : this.chooser(t);
      panel.child(v_flex().id("inline-dialog").absolute().left(0).bottom(34)
        .w(Math.min(width, 520)).h(Math.max(36, Math.min(height - 34, this.screen === "pages" ? rows.length * 33 + 16 : 176)))
        .bg(t.surface).border_1().border_color(t.border).rounded(5)
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation()).child(dialog));
    } else if (error) {
      panel.child(div().absolute().bottom(34).w_full().bg(t.surface).px(6).py(3)
        .text_color(t.blocked).whitespace_normal().child(error));
    }
    return panel.child(this.inlineBar(t, totals, visible));
  }

  chooser(t) {
    const list = v_flex().p(6).gap(2);
    this.group.rows.forEach((row, index) => {
      const colors = index === this.group.current ? t.choice : t;
      list.child(h_flex().id("go-to-" + index).flex_none().min_h(28).px(8).py(5).gap(6).items_center().rounded(5)
        .bg(colors.surface).text_color(colors.foreground)
        .cursor_pointer().hover(s => s.bg(colors.hover)).on_click((_e, cx) => { this.jump(index); cx.notify(); })
        .child(div().flex_1().min_w(0).whitespace_normal().child((index + 1) + ". " + row.title))
        .child(div().text_size(12).text_color(colors.muted).child(row.status)));
    });
    return scroller("question-chooser", list);
  }

  destination(t) {
    const target = this.target;
    const label = target.title + " · " + target.id.slice(-8);
    const dialog = v_flex().flex_none().p(12).gap(9)
      .child(div().font_semibold().text_size(15).child("Choose where to send"))
      .child(div().whitespace_normal().child("The terminal may show a different conversation. These answers belong to the original conversation below."))
      .child(div().font_semibold().whitespace_normal().tooltip(target.id).child(label))
      .child(h_flex().gap(6).flex_wrap()
        .child(button(t, "back", "Back to answers", () => { this.screen = "answers"; }))
        .child(button(t, "send-original", "Send to " + target.id.slice(-8), cx => this.send(cx, target),
          { primary: true, disabled: this.locked })));
    return scroller("question-destination", v_flex().child(dialog));
  }

  confirmation(t, totals) {
    const { blank, drafts, answered } = totals;
    const pending = drafts ? "Confirm " + drafts + (drafts === 1 ? " draft answer?" : " draft answers?") : "";
    const incomplete = blank === 1 ? "1 question remains unanswered." : blank + " questions remain unanswered.";
    const empty = !answered && !drafts && !this.note.value().trim();
    const details = [];
    if (pending && blank) details.push(incomplete);
    if (empty) details.push("There is nothing to submit.");
    else if (blank || totals.skipped) details.push("Blank and skipped questions will be left out.");
    const submit = empty ? "Close" : drafts ? "Confirm and submit" : "Submit anyway";
    const dialog = v_flex().flex_none().p(12).gap(9)
      .child(div().font_semibold().text_size(15).whitespace_normal().child(pending || incomplete))
      .child(div().text_color(t.muted).whitespace_normal().child(details.join(" ")))
      .child(h_flex().gap(6).flex_wrap()
        .child(button(t, "review", "Review questions", () => this.jump(Math.max(0, this.group.nextOpen(0)))))
        .child(button(t, "anyway", submit, cx => this.send(cx), { primary: true })));
    return scroller("question-confirmation", v_flex().child(dialog));
  }

  footer(t, page, totals) {
    const { width, mode, busy, disabled, followup } = this.api;
    const nav = mode === "tray" && page.multiple;
    const empty = !totals.remaining && !totals.answered && !this.note.value().trim();
    const bar = h_flex().flex_none().items_center().px(5).py(4).gap(3).border_t(1).border_color(t.border);
    if (nav && (!followup || width >= 420)) bar.child(this.navigate(t, page, "footer"));
    if (totals.remaining && this.group.rows.length > 1 && (!followup || width >= 280)) {
      bar.child(button(t, "next-open", width < (nav ? 405 : 300) ? "Next" : "Next unanswered",
        () => this.jump(this.group.nextOpen()), { title: "Next unanswered question" }).px(4));
    }
    bar.child(space());
    if (disabled || followup) {
      bar.child(button(t, "copy", width < 460 ? "Copy" : "Copy drafts",
        cx => cx.write_to_clipboard(this.group.copy(this.note.value())), { primary: disabled, title: "Copy drafts" }));
    }
    if (!disabled) {
      const label = busy ? "Submitting…" : empty ? "Close" : "Submit answers";
      bar.child(button(t, "submit", label,
        cx => this.send(cx), { primary: true, disabled: this.locked }));
    }
    const note = h_flex().flex_none().h(33).px(8).items_center().gap(7).rounded(5)
      .bg(t.field.surface).text_color(t.field.foreground)
      .child(icon("next", 13).text_color(t.field.muted));
    if (busy) {
      note.child(div().flex_1().truncate().child(this.note.value() || "Optional note"));
    } else {
      note.child(Input.new(this.note).accessibility_label(disabled ? "Optional note" : "Optional note, Enter submits your answers")
        .flex_1().min_w(0).h_full().text_size(13).text_color(t.field.foreground))
        .when(!disabled, el => el.child(div().text_color(t.field.muted).text_size(11).child("Enter")));
    }
    return v_flex().flex_none().child(bar).child(note);
  }

  render(cx, api) {
    if (api.disabled && (this.screen === "confirm" || this.screen === "destination")) {
      this.screen = "answers";
    }
    this.api = api;
    if (api.busy || api.error) this.sending = false;
    const t = panelTheme(theme());
    const tray = api.mode === "tray";
    const page = this.group.page(api.width);
    const totals = this.group.totals();
    const panel = v_flex().id("question-form").size_full().min_h(0).overflow_hidden().text_size(13)
      .relative().text_color(t.foreground).track_focus(this.focus)
      .on_key_down((e, task) => {
        if (e.key !== "escape") return;
        if (this.screen !== "answers") this.screen = "answers";
        else if (this.openEditor != null) this.closeInline();
        else if (this.group.rows[this.group.current].editing) this.finishEdit(this.group.current, false);
        else return;
        task.stop_propagation();
        task.notify();
      });
    const error = api.error || (this.showLimits && this.group.replyError(this.note.value()));
    if (api.mode === "conversation") return this.conversation(t, panel, totals, error);
    panel.bg(t.surface).child(this.header(t, page, totals));
    if (error) panel.child(div().text_size(12).text_color(t.blocked).px(9).py(3).whitespace_normal().child(error));
    if (this.screen === "destination") return panel.child(this.destination(t));
    if (this.screen === "confirm") return panel.child(this.confirmation(t, totals));
    if (this.screen === "pages") return panel.child(this.chooser(t));
    const list = v_flex();
    if (tray) {
      const columns = h_flex().flex_none().w_full().min_h_full().items_stretch();
      for (let i = page.start; i < page.end; i++) {
        const column = this.question(t, this.group.rows[i], i, true);
        if (i + 1 < page.end) column.border_r(1);
        columns.child(column);
      }
      list.child(columns);
    } else {
      this.group.rows.forEach((row, i) => list.child(this.question(t, row, i, false)));
    }
    return panel.child(scroller("question-list", list, tray ? this.trayScroll : this.scroll))
      .child(this.footer(t, page, totals));
  }
}
