import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, focused, layout, notify, run, settings, theme, terminals, window, writeTextFile } from "herdr";
import { QuestionForm } from "./form.js";
import { panelTheme } from "./colors.js";

function node(root, id) {
  if (root?.id === id) return root;
  for (const child of root?.children ?? []) {
    const match = node(child, id);
    if (match) return match;
  }
}

function address() {
  const f = focused();
  const id = f?.shown || f?.terminal;
  return /^t[a-z0-9]+$/.test(id ?? "") ? id : null;
}

function launcher() {
  return appHome() + "/mods/questions/launch.py";
}

function dedicated(id) {
  const argv = terminals().find(t => t.address === id)?.argv || [];
  const path = launcher().replaceAll("/", "\\");
  const wrapped = "& 'python.exe' '-B' '-E' '-P' '" + path.replaceAll("'", "''") + "'";
  return argv.includes(path) || argv.includes(wrapped);
}

function start() {
  const folder = focused()?.cwd;
  run("terminal.open", {
    argv: ["python.exe", "-B", "-E", "-P", launcher().replaceAll("/", "\\")],
    ...(folder ? { folder } : {}), place: "tab",
  });
}

function dock(mode) {
  const tree = layout();
  const host = node(tree, "questions-host"), panel = node(host, "questions-panel");
  if (!host || !panel || panel.content?.mod !== "questions") return;
  const side = mode === "side";
  const px = { compact: 36, choose: 196, tray: 354, inline: 450, side: 408 }[mode];
  const type = side ? "row" : "column";
  if (host.type !== type) {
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
async function deliver(record, payload, followup) {
  let id = "";
  for (let n = 0; n < 4; n++) id += Math.floor(Math.random() * 4294967296).toString(16).padStart(8, "0");
  const name = "questions-" + id + ".json";
  const path = appHome() + "/data/" + name;
  const text = JSON.stringify(payload);
  await writeTextFile(path, text, null);
  try {
    if (address() !== record.terminal) throw new Error("Terminal changed. Check your draft.");
    return await bridge(followup ? "followup" : "send", record.terminal, record.key, record.thread, record.batch, name);
  } finally {
    // The helper unlinks the file on read. Scrub it if the process could not start.
    try { await writeTextFile(path, "", text); } catch (_) {}
  }
}

export default class Questions extends View {
  init(_props, cx) {
    this.records = new Map();
    this.mode = "tray";
    this.width = 760;
    this.height = 36;
    if (checking()) return;
    cx.timer.every(500, task => {
      if (!window()?.visible) return;
      const terminal = address();
      const r = this.records.get(terminal);
      if (terminal !== this.active) {
        this.records.get(this.active)?.form?.suspend();
        this.active = terminal;
        this.arrange();
        task.notify();
      }
      if (terminal && !r?.thread && !r?.checking && !r?.choices && !r?.detached &&
          Date.now() >= (r?.next || 0) && dedicated(terminal)) {
        this.link(terminal, task, true);
      }
      const live = new Map(terminals().map(t => [t.address, t]));
      const now = Date.now();
      let background;
      for (const [id, record] of this.records) {
        const tab = live.get(id);
        if (!tab && id !== terminal && !record.busy) {
          record.form?.release();
          this.records.delete(id);
          continue;
        }
        if (!record.thread || record.busy || record.checking || record.expired) continue;
        const working = tab?.status === "working";
        if (working && !record.working) record.next = now;
        record.working = working;
        if (now < record.next) continue;
        if (id !== terminal && record.state === "finished" && !working) continue;
        if (id === terminal) {
          this.poll(record, task);
        } else if (working || record.state === "waiting" || record.form || record.state === "accepted") {
          // Start at most one background helper per tick, oldest deadline first.
          if (!background || record.next < background.next) background = record;
        }
      }
      if (background) this.poll(background, task);
    });
  }

  arrange() {
    const r = this.records.get(this.active);
    if (r?.choices) dock("choose");
    else dock(r?.form && !r.collapsed ? this.mode : "compact");
  }

  update(r, cx) {
    if (this.active === r.terminal && this.records.get(this.active) === r) {
      this.arrange();
      cx.notify();
    }
  }

  clear(r) {
    if (r?.busy || !r) return;
    r.form?.release();
    this.records.set(r.terminal, { terminal: r.terminal, detached: true });
    this.arrange();
  }

  dismiss(r) {
    r.handled = r.batch;
    r.form?.release();
    r.form = null;
    r.expired = r.docked = false;
    r.validation = "";
    r.state = "idle";
    r.error = "";
    r.next = 0;
    this.arrange();
  }

  link(terminal, cx, auto = false) {
    if (terminal !== address() || this.records.get(terminal)?.checking) return;
    const r = { terminal, checking: true, attempts: (this.records.get(terminal)?.attempts || 0) + 1 };
    this.records.set(terminal, r);
    this.active = terminal;
    cx.spawn(async task => {
      try {
        const result = await bridge("list", terminal);
        r.key = result.key;
        if (auto && result.dedicated && result.choices.length === 1) {
          r.checking = false;
          this.select(r, result.choices[0], task);
          return;
        }
        if (result.choices.length) r.choices = result.choices;
        else r.error = "No compatible session here. Check the folder and daemon.";
      } catch (err) { r.error = err.message; }
      r.checking = false;
      r.next = auto && r.attempts >= 5 ? Infinity : Date.now() + 4000;
      this.update(r, task);
    });
  }

  select(r, choice, cx) {
    if (address() !== r.terminal || this.records.get(r.terminal) !== r) return;
    r.choices = null;
    r.thread = choice.id;
    r.title = choice.title;
    this.arrange();
    this.poll(r, cx);
  }

  poll(r, cx) {
    r.checking = true;
    cx.spawn(async task => {
      try {
        const current = await bridge("poll", r.terminal, r.key, r.thread, r.form ? r.batch : "");
        if (this.records.get(r.terminal) !== r || r.busy) return;
        r.error = "";
        r.ambiguous = current.ambiguous;
        if (r.handled && r.handled === current.batch) return;
        r.state = current.state;
        if (r.form && r.batch !== current.batch) {
          r.expired = true;
          r.error = "The conversation changed. You can still edit and copy your answers.";
        } else if (!r.form && (current.state === "pending" || current.state === "finished")) {
          r.form = new QuestionForm(current.questions, task);
          r.batch = current.batch;
          r.collapsed = false;
          if (r.terminal !== address()) {
            const count = current.questions.length;
            notify({
              title: count === 1 ? "1 question ready" : count + " questions ready",
              body: "Open Codex in " + r.terminal,
              timeout: 10000,
              action: { name: "pane.focus", args: { terminal: r.terminal } },
            });
          }
        }
      } catch (err) {
        if (!r.busy) r.error = err.message;
      } finally {
        r.checking = false;
        r.next = Date.now() + (r.error ? 9000 : r.form ? 3800 : r.state === "idle" ? 14000 : 2200);
        if (this.records.get(r.terminal) === r) task.notify();
      }
      if (r.terminal === address() && r.terminal === this.active && !r.busy && !r.collapsed && r.form && !r.docked) {
        this.arrange();
        r.docked = true;
      }
    });
  }

  submit(r, payload, cx, followup) {
    if (r.busy || r.expired || r.error || !r.form || r.terminal !== address() || this.records.get(r.terminal) !== r) {
      if (r.form) r.form.sending = false;
      r.error = "The terminal changed. Review this answer before trying again.";
      return;
    }
    if (followup !== (r.state === "finished")) {
      r.form.sending = false;
      cx.notify();
      return;
    }
    r.validation = "";
    r.busy = true;
    cx.spawn(async task => {
      try {
        const result = await deliver(r, payload, followup);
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
        if (result.state === "finished") {
          r.state = "finished";
          return;
        }
        if (result.state !== "accepted") throw new Error("Check Codex before retrying.");
        r.handled = r.batch;
        r.state = "accepted";
        r.form.release();
        r.form = null;
        r.docked = false;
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
    const panel = v_flex().id("questions-panel-root").size_full().min_h(0).overflow_hidden()
      .bg(t.surface).text_color(t.foreground).text_size(12)
      .on_size_change((size, task) => {
        const zoom = settings().zoom || 1;
        this.width = size.width / zoom;
        this.height = size.height / zoom;
        task.notify();
      });
    const bar = h_flex().w_full().h(32).px(8).items_center().gap(6).flex_none().bg(t.bar.surface).text_color(t.bar.foreground);
    const status = !terminal ? "Focus a local terminal" : !r || r.detached ? "Questions" :
      r.choices ? "Choose this terminal’s Codex session" : r.error && !visible ? r.error :
      r.ambiguous && !r.expired ? (r.form ? "Confirm the linked conversation before sending" : "Check linked conversation") :
      r.form && r.state === "finished" && !r.expired ?
        (this.width >= 620 ? "Codex finished. You can still edit and send a new message." : "Codex finished") :
      r.form ? (r.expired ? "Drafts only" : r.collapsed ? "Questions waiting" : "Codex") :
      r.state === "accepted" ? "Sent to Codex" : r.state === "idle" ? "Codex idle" :
      r.state ? "Waiting for questions" : "Checking Codex…";
    const link = r?.thread ? "  ·  " + terminal + "  /  " + r.thread.slice(-8) : "";
    bar.child(div().id("questions-status").flex_1().min_w(0).truncate().text_color(t.bar.muted)
      .tooltip(status + (link ? "  " + r.title + "  " + r.thread : "")).child(status + link));
    if (r?.choices) {
      bar.child(chip(t, "cancel-link", "Cancel", () => this.clear(r)));
    } else if (r?.thread && !r.busy) {
      if (r.form && r.collapsed) bar.child(chip(t, "reopen", "Open", () => {
        r.collapsed = false;
        this.arrange();
      }));
      if (r.expired || (r.form && r.state === "finished")) {
        bar.child(chip(t, "discard", "Dismiss", () => this.dismiss(r)));
      }
      if (!r.form && r.ambiguous && !r.checking) {
        bar.child(chip(t, "switch-thread", "Switch", task => this.link(terminal, task)));
      }
      if (!r.form || !visible) bar.child(chip(t, "disconnect", "Unlink", () => this.clear(r)));
    } else if (terminal && !r?.checking && !r?.busy) {
      bar.child(chip(t, "connect", "Link Codex", task => this.link(terminal, task)));
    }
    if (terminal && !r?.choices && !r?.thread) bar.child(chip(t, "start-session", "New Codex", start));
    panel.child(bar);
    if (r?.choices) {
      const list = v_flex().id("threads").flex_1().min_h(0).overflow_y_scroll().p(5);
      for (const choice of r.choices) {
        list.child(h_flex().id(choice.id).items_center().flex_none().h(32).gap(8).rounded(4).px(8)
          .cursor_pointer().tooltip(choice.id).hover(s => s.bg(t.hover))
          .on_click((_event, task) => { this.select(r, choice, task); task.notify(); })
          .child(div().text_color(choice.active ? t.accent : t.muted).child(choice.active ? "Active" : "Idle"))
          .child(div().flex_1().min_w(0).truncate().child(choice.title))
          .child(div().text_color(t.muted).child(choice.id.slice(-8))));
      }
      panel.child(list);
    } else if (visible) {
      const followup = r.state === "finished" && !r.expired;
      const api = {
        width: this.width, height: this.height - 32, mode: this.mode,
        disabled: Boolean(r.error || r.expired), error: r.error || r.validation || "", busy: !!r.busy,
        followup, submit: (payload, task) => this.submit(r, payload, task, followup),
        move: mode => { this.mode = mode; this.arrange(); },
        collapse: () => { r.form.suspend(); r.collapsed = true; this.arrange(); },
      };
      panel.child(div().flex_1().min_h(0).child(r.form.render(cx, api)));
    }
    return panel;
  }
}
