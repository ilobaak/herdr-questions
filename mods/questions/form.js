import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Scrollbar, ScrollHandle, Textarea, TextareaState } from "gpui-base";
import { theme } from "herdr";
import { Answers } from "./answers.js";
import { panelTheme } from "./colors.js";

const placements = {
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
    this.group = new Answers(questions);
    this.focus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.trayScroll = ScrollHandle.new();
    this.editors = new Map();
    this.note = InputState.new({ placeholder: "Add a note (optional)" });
    this.note.on("submit", (event, task) => {
      if (!event.shift && !event.secondary && this.screen === "answers") this.send(task);
    });
    this.screen = "answers";
    this.sending = false;
    this.api = null;
  }

  suspend() {
    this.api = null;
    this.screen = "answers";
    this.note.blur();
    for (const field of this.editors.values()) field.blur();
  }

  release() {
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
    this.focus.focus();
    if (this.api.mode === "tray") this.trayScroll.scroll_to_item(0);
    else this.scroll.scroll_to_item(index);
  }

  edit(index, source) {
    if (this.locked) return;
    const row = this.group.rows[index];
    this.group.current = index;
    row.edit(source);
    let field = this.editors.get(index);
    if (!field) {
      field = TextareaState.new({ placeholder: "Type your answer…", rows: 2 });
      this.editors.set(index, field);
      field.on("focus", () => { this.group.current = index; });
      field.on("change", (_event, task) => {
        if (this.locked || !row.editing || row.skipped) return;
        row.type(field.value());
        task.notify();
      });
      field.on("submit", (event, task) => this.editorSubmit(index, event, task));
    }
    field.set_value(row.draft);
    const end = row.draft.length;
    field.set_selected_range({ start: end, end });
    field.focus();
    if (this.api.mode !== "tray") this.scroll.scroll_to_item(index);
  }

  editorSubmit(index, event, cx) {
    const row = this.group.rows[index];
    if (!event.secondary || this.locked || !row.editing || row.skipped) return;
    // A native multiline control inserts a newline even on Ctrl+Enter.
    const field = this.editors.get(index);
    const caret = field.selected_range().end;
    const text = field.value();
    row.type(text[caret - 1] === "\n" ? text.slice(0, caret - 1) + text.slice(caret) : text);
    this.finishEdit(index, true);
    cx.notify();
  }

  finishEdit(index, confirm) {
    const row = this.group.rows[index];
    if (this.locked || !row.editing || row.skipped) return;
    if (confirm && !row.confirm()) return;
    if (!confirm) row.cancel();
    this.editors.get(index).blur();
    this.focus.focus();
  }

  send(cx, destination) {
    if (this.locked || this.api.disabled) return;
    if (this.screen === "destination" && (!destination || this.target !== destination)) return;
    if ((this.api.followup || this.group.totals().remaining) && this.screen === "answers") {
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
    for (const dock of ["side", "tray", "inline"]) {
      if (dock === mode) continue;
      header.child(button(t, "move-" + dock, "", cx => {
        this.screen = "answers";
        if (dock !== "tray") this.scroll.scroll_to_item(this.group.current);
        this.api.move(dock, cx);
      }, { glyph: dock, title: placements[dock] }).text_color(t.foreground));
    }
    return header.child(button(t, "minimize", "", cx => this.api.collapse(cx),
      { glyph: "collapse", title: "Collapse questions" }).text_color(t.muted));
  }

  option(t, row, index, text, k) {
    const selected = row.selectedOption === k;
    if (selected) t = t.choice;
    return h_flex().id("answer-" + index + "-" + k).accessibility_label((selected ? "Selected, " : "") + text)
      .flex_none().min_h(26).w_full().px(7).py(4).gap(7).items_center().rounded(5)
      .text_color(row.skipped ? t.muted : t.foreground)
      .when(selected, el => el.bg(t.surface))
      .when(!this.locked, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => {
        this.group.current = index;
        this.editors.get(index)?.blur();
        row.choose(k);
        cx.notify();
      }))
      .child(div().size(13).flex_none().border_1().border_color(selected ? t.accent : t.muted).rounded_full()
        .p(2).when(selected, el => el.child(div().size_full().rounded_full().bg(t.accent))))
      .child(div().flex_1().min_w(0).whitespace_normal().child(text))
      .when(selected, el => el.child(icon("check").text_color(t.accent)));
  }

  question(t, row, index, tray) {
    const id = "q" + index + "-";
    const meta = row.status;
    const selected = !!row.value && row.selection.kind === "custom";
    const disabled = this.locked;
    const panel = v_flex().id("question-" + index).min_w(0).gap(2).px(10).py(7).border_color(t.border)
      .when(tray, el => el.flex_1().items_start())
      .when(!tray, el => el.w_full().flex_none().border_b(1))
      .child(div().font_semibold().text_size(13.5).w_full().whitespace_normal().pb(2)
        .text_color(this.api.mode === "inline" ? t.accent : t.foreground).child((index + 1) + ". " + row.title));
    row.options.forEach((text, k) => panel.child(this.option(t, row, index, text, k)));
    const tools = h_flex().w_full().flex_none().items_center().flex_wrap().gap(2);
    if (row.skipped) {
      tools.child(div().px(6).text_color(t.muted).child(meta));
    } else if (row.editing) {
      tools.child(div().px(5).text_color(t.accent).text_size(12).child((row.source === null ? "Custom answer" : "Edit selection") + " · Draft"));
    } else if (selected) {
      tools.child(icon("check").text_color(t.accent))
        .child(div().text_size(12).text_color(t.accent).child("Custom answer selected"))
        .child(button(t, id + "revise", "Edit", () => this.edit(index, row.selection.source), { disabled }));
    } else {
      const write = row.options.length ? "Write a custom answer" : "Write an answer";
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
        .bg(t.choice.surface).text_color(t.choice.foreground).border_1().border_color(t.choice.accent).child(row.value));
    } else if (row.editing && !row.skipped) {
      panel.child(h_flex().w_full().h(50).flex_none().gap(6).items_end()
        .child(Textarea.new(this.editors.get(index)).accessibility_label("Answer to " + row.title)
          .min_w(0).flex_1().h_full().p(6).text_size(13).bg(t.field.surface).text_color(t.field.foreground)
          .rounded(5).border_1().border_color(t.field.accent))
        .child(button(t, id + "confirm", "Confirm", () => this.finishEdit(index, true),
          { title: "Confirm answer (Ctrl+Enter)", primary: true, disabled: !row.pending })));
    }
    return panel;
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
    const followup = this.api.followup && !empty;
    const title = followup ? "Send a new message in this conversation?" : pending || incomplete;
    const details = [];
    if (followup && pending) details.push(pending);
    if ((followup || pending) && blank) details.push(incomplete);
    if (empty) details.push("There is nothing to submit.");
    else if (blank || totals.skipped) details.push("Blank and skipped questions will be left out.");
    if (followup) details.push("Codex will start a new turn with your answers and any note.");
    const submit = empty ? "Close" : followup ? "Send new message" : drafts ? "Confirm and submit" : "Submit anyway";
    const dialog = v_flex().flex_none().p(12).gap(9)
      .child(div().font_semibold().text_size(15).whitespace_normal().child(title))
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
      const label = busy ? "Submitting…" : empty ? "Close" : followup ? "Review & send" : "Submit answers";
      bar.child(button(t, "submit", label,
        cx => this.send(cx), { primary: true, disabled: this.locked }));
    }
    const note = h_flex().flex_none().h(33).px(8).items_center().gap(7).rounded(5)
      .bg(t.field.surface).text_color(t.field.foreground)
      .child(icon("next", 13).text_color(t.field.muted));
    if (busy) {
      note.child(div().flex_1().truncate().child(this.note.value() || "Optional note"));
    } else {
      note.child(Input.new(this.note).accessibility_label(disabled ? "Optional note" :
        followup ? "Optional note, Enter reviews your message" : "Optional note, Enter submits your answers")
        .flex_1().min_w(0).h_full().text_size(13).text_color(t.field.foreground))
        .when(!disabled, el => el.child(div().text_color(t.field.muted).text_size(11).child("Enter")));
    }
    return v_flex().flex_none().child(bar).child(note);
  }

  render(cx, api) {
    if (this.screen === "confirm" && (api.disabled || (api.followup && !this.api?.followup))) {
      this.screen = "answers";
    }
    if (this.screen === "destination" && (api.disabled || api.followup !== this.api?.followup)) {
      this.screen = "answers";
    }
    this.api = api;
    if (api.busy || api.error) this.sending = false;
    const t = panelTheme(theme());
    const tray = api.mode === "tray";
    const page = this.group.page(api.width);
    const totals = this.group.totals();
    const panel = v_flex().id("question-form").size_full().min_h(0).overflow_hidden().text_size(13)
      .bg(t.surface).text_color(t.foreground).track_focus(this.focus)
      .on_key_down((e, task) => {
        if (e.key !== "escape") return;
        if (this.screen !== "answers") this.screen = "answers";
        else if (this.group.rows[this.group.current].editing) this.finishEdit(this.group.current, false);
        else return;
        task.stop_propagation();
        task.notify();
      })
      .child(this.header(t, page, totals));
    const error = api.error || (this.showLimits && this.group.replyError(this.note.value()));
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
