import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, focused, layout, notify, props, run, settings, theme, terminals, window, writeTextFile } from "herdr";
import { QuestionForm } from "./form.js";
import { panelTheme } from "./colors.js";

function node(root, id) {
  if (root?.id === id) return root;
  for (const child of root?.children ?? []) {
    const match = node(child, id);
    if (match) return match;
  }
}

function focusedAddress() {
  const f = focused();
  const id = f?.shown || f?.terminal;
  return /^t[a-z0-9]+$/.test(id ?? "") ? id : null;
}

// A terminal-scoped copy stays attached to its owner even when the user
// clicks a different pane. Older hosts have one view for the focused tab.
function address() {
  return props()?.questionTerminal ?? focusedAddress();
}

function dedicated(tab) {
  const argv = tab.argv || [];
  const path = appHome().replaceAll("/", "\\") + "\\mods\\questions\\launch.py";
  const wrapped = "& 'python.exe' '-B' '-E' '-P' '" + path.replaceAll("'", "''") + "'";
  return argv.includes(path) || argv.includes(wrapped);
}

function codex(tab) {
  return /^t[a-z0-9]+$/.test(tab.address) && (!tab.state || tab.state === "live") &&
    (tab.report?.app === "codex" || dedicated(tab));
}

function generation(tab) {
  return JSON.stringify([tab.created_ms, tab.pid, dedicated(tab) ? null : tab.foreground?.pid]);
}

function working(tab) {
  return tab?.status === "working" || tab?.status === "blocked";
}

function peers(id) {
  const tabs = terminals().filter(codex);
  const tab = tabs.find(t => t.address === id);
  if (!tab || dedicated(tab)) return [];
  const folder = t => (t.foreground?.cwd || t.cwd || "").replaceAll("/", "\\").toLowerCase();
  return tabs.filter(t => t.address !== id && !dedicated(t) && folder(t) === folder(tab));
}

function edited(form) {
  return form.note?.value() || form.group?.rows.some(row =>
    row.selection || row.checked?.size || row.choices?.size || row.editing || row.skipped || row.drafts.size);
}

function dock(mode, reserve = 0) {
  const side = mode === "side";
  const px = { hidden: 0, compact: 36, choose: 196, tray: 354, inline: 450, side: 408, conversation: 34 }[mode];
  if (props()?.questionTerminal) {
    run("questions.dock", mode === "conversation" ? { side, px, conversation: true, reserve } : { side, px });
    return;
  }
  const tree = layout();
  const host = node(tree, "questions-host"), panel = node(host, "questions-panel");
  if (!host || !panel || panel.content?.mod !== "questions") return;
  const type = side ? "row" : "column";
  if (host.type !== type || panel.min > 0) {
    // Profiles installed before automatic discovery have a 32 px minimum.
    panel.min = 0;
    host.type = type;
    panel.size = { px };
    run("layout.set", { layout: tree });
  } else if (panel.size?.px !== px) {
    run("layout.resize", { id: panel.id, px });
  }
}

function chip(t, id, label, fn) {
  return div().id(id).accessibility_label(label).rounded(4).px(7).py(3).cursor_pointer()
    .text_size(12).text_color(t.bar.accent).hover(s => s.bg(t.bar.hover)).flex_none()
    .on_click((_event, cx) => { fn(cx); cx.notify(); }).child(label);
}

async function bridge(...args) {
  let reply;
  try {
    const result = await exec("python.exe", ["-B", "-E", "-P", appHome() + "/mods/questions/bridge.py", ...args],
      { timeout: 16000 });
    if (!result.code) reply = JSON.parse(result.stdout);
  } catch (_) {}
  if (!reply) throw new Error("Could not run the Questions helper. Check Python and Herdr Core.");
  if (reply.error) throw new Error(reply.error);
  return reply;
}

// Herdr exec has no stdin. Pass only a one-time filename on the command line.
async function deliver(record, payload) {
  let id = "";
  for (let n = 0; n < 4; n++) id += Math.floor(Math.random() * 4294967296).toString(16).padStart(8, "0");
  const name = "questions-" + id + ".json";
  const path = appHome() + "/data/" + name;
  const text = JSON.stringify(payload);
  await writeTextFile(path, text, null);
  try {
    if (address() !== record.terminal) throw new Error("Terminal changed. Check your draft.");
    const op = record.state === "finished" ? "followup" : "send";
    return await bridge(op, record.terminal, record.key, record.thread, record.batch, name);
  } finally {
    // The helper unlinks the file on read. Scrub it if the process could not start.
    try { await writeTextFile(path, "", text); } catch (_) {}
  }
}

export default class Questions extends View {
  init(_props, cx) {
    this.records = new Map();
    this.conversation = !!props()?.questionSpacing;
    this.mode = this.conversation ? "conversation" : "tray";
    this.width = 760;
    this.height = 36;
    if (checking()) return;
    cx.timer.every(500, task => {
      if (!window()?.visible) return;
      const terminal = address();
      const { questionTerminal: owner, questionVisible } = props() || {};
      const live = new Map(terminals().filter(t => !owner || t.address === owner).map(t => [t.address, t]));
      const now = Date.now();
      const changed = terminal !== this.active || (questionVisible && !this.visiblePane);
      this.visiblePane = questionVisible;
      if (changed || !this.arranged) {
        this.records.get(this.active)?.form?.suspend();
        this.active = terminal;
        this.arrange();
        task.notify();
      }
      for (const tab of live.values()) {
        if (!codex(tab)) continue;
        const record = this.records.get(tab.address);
        if (!record) {
          this.records.set(tab.address, { terminal: tab.address, generation: generation(tab), next: 0 });
        }
      }
      let background;
      for (const [id, record] of this.records) {
        const tab = live.get(id);
        if (record.busy) continue;
        if (!tab || (record.generation && (!codex(tab) || generation(tab) !== record.generation))) {
          if (tab && record.form && edited(record.form)) {
            if (record.expired) continue;
            record.expired = true;
            record.error = "The terminal changed. You can still edit and copy your answers.";
          } else {
            record.form?.release();
            this.records.delete(id);
          }
          if (id === terminal) {
            this.arrange();
            task.notify();
          }
          continue;
        }
        if (record.checking || record.expired) continue;
        const active = working(tab);
        const finished = record.working && !active && record.state !== "idle";
        if (active !== !!record.working || (changed && id === terminal)) record.next = now;
        record.working = active;
        if (now < record.next) continue;
        if (questionVisible === false && !active && !finished && record.state !== "waiting") continue;
        if (id !== terminal && record.state === "finished" && !active) continue;
        if (id === terminal) {
          this.poll(record, task);
        } else if (active || finished || record.state === "waiting" || record.form || record.state === "accepted") {
          // Start at most one background helper per tick, oldest deadline first.
          if (!background || record.next < background.next) background = record;
        }
      }
      if (background) this.poll(background, task);
    });
  }

  resize(r, reserve, cx) {
    const form = r.form;
    if (form.nextReserve === reserve) return;
    form.resizeTimer?.cancel();
    form.nextReserve = reserve;
    if ((form.reserve ?? 0) === reserve) return;
    form.resizeTimer = cx.timer.after(100, () => {
      form.resizeTimer = null;
      if (r.form !== form || this.records.get(r.terminal) !== r) return;
      form.reserve = reserve;
      if (this.active === r.terminal) this.arrange();
    });
  }

  arrange() {
    this.arranged = true;
    const r = this.records.get(this.active);
    if (r?.choices) dock("choose");
    else if (r?.form) dock(r.collapsed ? "compact" : this.mode, r.expired ? 0 : r.form.reserve);
    else dock("hidden");
  }

  update(r, cx) {
    if (this.active === r.terminal && this.records.get(this.active) === r) {
      this.arrange();
      cx.notify();
    }
  }

  dismiss(r) {
    if (r.busy) return;
    const handled = r.handledBatches ??= new Set();
    if (r.choices) for (const choice of r.choices) handled.add(choice.batch);
    if (r.batch) handled.add(r.batch);
    r.form?.release();
    r.form = r.choices = r.thread = null;
    r.expired = r.collapsed = false;
    r.validation = "";
    r.state = "idle";
    r.error = "";
    r.next = 0;
    this.arrange();
  }

  select(r, choice, cx) {
    if (address() !== r.terminal || this.records.get(r.terminal) !== r || !r.choices?.includes(choice)) return;
    r.choices = null;
    this.show(r, choice, cx);
    this.update(r, cx);
  }

  show(r, current, cx) {
    if (current.id) {
      r.thread = current.id;
      r.title = current.title;
    }
    r.state = current.state;
    r.form = new QuestionForm(current.questions, cx);
    r.batch = current.batch;
    r.collapsed = false;
    if (!props()?.questionVisible && r.terminal !== focusedAddress()) {
      const count = current.questions.length;
      notify({
        title: count === 1 ? "1 question ready" : count + " questions ready",
        body: "Open Codex in " + r.terminal,
        timeout: 10000,
        action: { name: "pane.focus", args: { terminal: r.terminal } },
      });
    }
  }

  discover(r, result, task) {
    r.key = result.key;
    r.state = result.state;
    const other = result.bound ? [] : peers(r.terminal);
    // Never notify for a same-folder tab that could be showing a different thread.
    const matches = result.matches.filter(c => !r.handledBatches?.has(c.batch) &&
      (!other.length || (r.terminal === focusedAddress() && (r.working || !other.some(working) || !c.active))));
    r.single = result.single && !other.length;
    // A single thread with questions can still be a different conversation
    // in the same folder. Require a match before attaching controls to terminal text.
    const uncertain = this.conversation && !result.bound && !r.single;
    r.choices = matches.length && (matches.length > 1 || uncertain) ? matches : null;
    if (!r.choices && matches.length === 1) this.show(r, matches[0], task);
  }

  extend(r, current) {
    r.form.append(current.questions.slice(r.form.group.rows.length));
    r.batch = current.batch;
    r.state = "finished";
  }

  poll(r, cx) {
    r.checking = true;
    const { thread, batch } = r;
    cx.spawn(async task => {
      try {
        const current = thread
          ? await bridge("poll", r.terminal, r.key, r.thread, r.form ? r.batch : "")
          : await bridge("discover", r.terminal);
        if (this.records.get(r.terminal) !== r || r.busy || r.thread !== thread || r.batch !== batch) return;
        r.error = "";
        if (!r.thread) {
          this.discover(r, current, task);
        } else if (!r.handledBatches?.has(current.batch)) {
          r.ambiguous = current.ambiguous;
          r.state = current.state;
          if (r.form && current.extends && current.extends === r.batch) {
            this.extend(r, current);
          } else if (r.form && r.batch !== current.batch) {
            if (!edited(r.form)) {
              this.dismiss(r);
            } else {
              r.expired = true;
              r.error = "The conversation changed. You can still edit and copy your answers.";
            }
          } else if (!r.form && (current.state === "pending" || current.state === "finished")) {
            this.show(r, current, task);
          }
        }
      } catch (err) {
        if (!r.busy && r.thread === thread) r.error = err.message;
      } finally {
        r.checking = false;
        if (thread === r.thread || r.form) {
          r.next = Date.now() + (r.error ? 9000 : r.form ? 3800 : r.state === "idle" && !r.working ? 14000 : 2200);
        }
        if (this.records.get(r.terminal) === r) this.update(r, task);
      }
    });
  }

  submit(r, payload, cx) {
    if (r.busy || r.expired || r.error || !r.form || r.terminal !== address() || this.records.get(r.terminal) !== r) {
      if (r.form) r.form.sending = false;
      r.error = "The terminal changed. Review this answer before trying again.";
      return;
    }
    r.validation = "";
    r.busy = true;
    cx.spawn(async task => {
      try {
        // The helper rechecks the displayed conversation against the live terminal.
        if (r.title) payload.shownTitle = r.title;
        let result = await deliver(r, payload);
        if (r.state === "pending" && result.state === "finished") {
          r.state = "finished";
          result = await deliver(r, payload);
        }
        if (result.state === "updated" && result.extends === r.batch) {
          this.extend(r, result);
          r.validation = "More questions arrived. Review them before submitting.";
          return;
        }
        if (result.state === "invalid") {
          r.validation = result.message;
          return;
        }
        if (result.state === "destination") {
          r.ambiguous = true;
          r.form.target = { ...result, id: r.thread };
          r.form.screen = "destination";
          return;
        }
        if (result.state !== "accepted") throw new Error("Check Codex before retrying.");
        (r.handledBatches ??= new Set()).add(r.batch);
        r.state = "accepted";
        r.form.release();
        r.form = r.thread = null;
        r.next = Date.now() + 2500;
      } catch (err) {
        r.expired = true;
        r.error = err.message;
      } finally {
        r.busy = false;
        if (r.form) r.form.sending = false;
        this.update(r, task);
      }
    });
  }

  render(cx) {
    const t = panelTheme(theme());
    const terminal = address();
    const r = this.records.get(terminal);
    const visible = r?.form && !r.collapsed;
    const overlay = visible && this.mode === "conversation";
    const panel = v_flex().id("questions-panel-root").size_full().min_h(0).overflow_hidden()
      .when(!overlay, el => el.bg(t.surface)).text_color(t.foreground).text_size(12)
      .on_size_change((size, task) => {
        const zoom = settings().zoom || 1;
        this.width = size.width / zoom;
        this.height = size.height / zoom;
        task.notify();
      });
    if (!r?.form && !r?.choices) return panel;
    const bar = h_flex().w_full().h(32).px(8).items_center().gap(6).flex_none().bg(t.bar.surface).text_color(t.bar.foreground);
    const status = r.choices ? "Choose a conversation to answer" :
      (r.expired ? "Drafts only" : r.state === "finished" ? "Finished" : "Codex") +
      "  ·  " + r.thread.slice(-8) + "  ·  " + r.title;
    bar.child(div().id("question-destination-label").flex_1().min_w(0).truncate().text_color(t.bar.muted)
      .tooltip(status).child(status));
    if (!r.busy) {
      if (r.form && r.collapsed) bar.child(chip(t, "reopen", "Open answers", () => {
        r.collapsed = false;
        this.arrange();
      }));
      bar.child(chip(t, "discard", "Dismiss", () => this.dismiss(r)));
    }
    if (!overlay) panel.child(bar);
    if (r?.choices) {
      const list = v_flex().id("threads").flex_1().min_h(0).overflow_y_scroll().p(5);
      for (const choice of r.choices) {
        list.child(h_flex().id(choice.id).items_center().flex_none().h(32).gap(8).rounded(4).px(8)
          .cursor_pointer().tooltip(choice.id).hover(s => s.bg(t.hover))
          .on_click((_event, task) => { this.select(r, choice, task); task.notify(); })
          .child(div().text_color(choice.active ? t.accent : t.muted).child(choice.questions.length + " to answer"))
          .child(div().flex_1().min_w(0).truncate().child(choice.title))
          .child(div().text_color(t.muted).child(choice.id.slice(-8))));
      }
      panel.child(list);
    } else if (visible) {
      const api = {
        width: this.width, height: this.height - (overlay ? 0 : 32), mode: this.mode,
        conversation: this.conversation, status, dismiss: () => this.dismiss(r),
        grid: overlay && !r.expired ? props("questionGrid") : null,
        resize: reserve => this.resize(r, reserve, cx),
        terminal,
        disabled: Boolean(r.error || r.expired), error: r.error || r.validation || "", busy: !!r.busy,
        followup: r.state === "finished" && !r.expired,
        submit: (payload, task) => this.submit(r, payload, task),
        move: mode => { this.mode = mode; this.arrange(); },
        collapse: () => { r.form.suspend(); r.collapsed = true; this.arrange(); },
      };
      panel.child(div().flex_1().min_h(0).child(r.form.render(cx, api)));
    }
    return panel;
  }
}
