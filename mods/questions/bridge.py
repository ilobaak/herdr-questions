"""One-shot, local-only bridge for pending asynchronous questions in Codex CLI."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import uuid


class BridgeError(Exception):
    """A safe, user-facing explanation. Never include server output or a draft."""


def digest(value):
    data = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


def directory(path):
    if not path or not os.path.isabs(path):
        raise BridgeError("The terminal has no local working directory.")
    return os.path.normcase(os.path.normpath(path.removeprefix("\\\\?\\")))


def record_for(address):
    if not re.fullmatch(r"t[a-z0-9]+", address):
        raise BridgeError("Select a local Codex terminal.")
    result = subprocess.run(["hc", "get", address, "--json"], timeout=3, capture_output=True)
    if result.returncode:
        raise BridgeError("The terminal has closed. Select a running Codex terminal.")
    record = json.loads(result.stdout)
    return record


def private_socket(record):
    launcher = str(Path(__file__).resolve().with_name("launch.py"))
    argv = record.get("argv") or []
    wrapped = "& 'python.exe' '-B' '-E' '-P' '" + launcher.replace("'", "''") + "'"
    if launcher not in argv and wrapped not in argv:
        return None
    # Herdr keeps these values stable even when the foreground process changes.
    identity = [launcher, record["address"], record["created_ms"], record["pid"]]
    return Path(os.environ["LOCALAPPDATA"]) / "HerdrQuestions" / digest(identity)[:24] / "q.sock"


def identify(address, record):
    foreground = record.get("foreground") or {}
    isolated = private_socket(record) is not None
    if isolated and not private_socket(record).exists():
        raise BridgeError("Waiting for the local session.")
    if not isolated and "--no-daemon" in (foreground.get("argv") or []):
        raise BridgeError("This session runs without an app-server connection.")
    if (record.get("address") != address or record.get("state") != "live"
            or (not isolated and (record.get("status") or {}).get("app") != "codex")
            or not foreground.get("pid") or not record.get("created_ms")):
        raise BridgeError("Start Codex CLI in this terminal first.")
    cwd = directory(record.get("cwd") if isolated else foreground.get("cwd") or record.get("cwd"))
    key = digest([address, record["created_ms"], record.get("pid"), None if isolated else foreground["pid"], cwd])
    return key, cwd


def terminal(address, previous=None):
    current = record_for(address)
    key, cwd = identify(address, current)
    if previous and terminal_name(previous, cwd) != terminal_name(current, cwd):
        raise BridgeError("This terminal changed conversations. No reply was sent.")
    return key, cwd


def executable():
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    managed = home / "packages" / "app-server-daemon" / "current" / "bin" / "codex.exe"
    if managed.is_file():
        return str(managed)
    command = shutil.which("codex.exe")
    if command:
        return command
    shim = shutil.which("codex.cmd")
    if shim:
        packages = Path(shim).parent / "node_modules" / "@openai" / "codex" / "node_modules" / "@openai"
        for binary in packages.glob("codex-win32-*/vendor/*-windows-msvc/bin/codex.exe"):
            if binary.is_file():
                return str(binary)
    raise BridgeError("Install a Windows Codex CLI with app-server support.")


class Server:
    """Speak WebSocket over the local control socket's stdio proxy, without a TCP listener."""

    def __init__(self, socket=None):
        self.socket = socket
        self.dedicated = socket is not None

    def __enter__(self):
        try:
            from websockets.client import ClientProtocol
            from websockets.uri import parse_uri
            from websockets.frames import Opcode
        except ImportError as exc:
            raise BridgeError("Install the Python websockets dependency from requirements.txt.") from exc
        self.opcodes = {Opcode.CONT, Opcode.TEXT}
        self.ws = ClientProtocol(parse_uri("ws://localhost/"), max_size=8 * 1024 * 1024)
        self.process = subprocess.Popen(
            [executable(), "app-server", "proxy", *(["--sock", str(self.socket)] if self.socket else [])],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.timer = threading.Timer(9, self.process.kill)
        self.timer.daemon = True
        self.timer.start()
        self.seq = 0
        self.events = self.receive()
        try:
            self.ws.send_request(self.ws.connect())
            self.flush()
            if next(self.events).status_code != 101:
                raise BridgeError("Could not open the local Codex control socket.")
            self.call("initialize", {
                "clientInfo": {"name": "herdr_questions", "version": "0.1.0"},
                "capabilities": {"experimentalApi": True},
            })
            self.send({"method": "initialized", "params": {}})
            return self
        except BaseException:
            self.close()
            raise

    def close(self):
        self.timer.cancel()
        self.process.kill()
        self.process.wait(timeout=2)
        self.process.stdin.close()
        self.process.stdout.close()

    def __exit__(self, *_):
        self.close()

    def flush(self):
        for chunk in self.ws.data_to_send():
            if chunk:
                self.process.stdin.write(chunk)
        self.process.stdin.flush()

    def receive(self):
        while chunk := self.process.stdout.read1(65536):
            self.ws.receive_data(chunk)
            self.flush()
            yield from self.ws.events_received()
        raise BridgeError("No connection to the local Codex daemon. Check the CLI and retry.")

    def send(self, value):
        self.ws.send_text(json.dumps(value, ensure_ascii=False).encode())
        self.flush()

    def call(self, method, params):
        self.seq += 1
        self.send({"method": method, "id": self.seq, "params": params})
        message = bytearray()
        for frame in self.events:
            if frame.opcode not in self.opcodes:
                continue
            message.extend(frame.data)
            if not frame.fin:
                continue
            event = json.loads(message)
            message.clear()
            if event.get("id") != self.seq or "method" in event:
                continue
            if "error" in event:
                # A newly opened CLI has no turn history until its first prompt.
                error = event["error"]
                if (method == "thread/turns/list" and error.get("code") == -32600
                        and "before first user message" in error.get("message", "")):
                    return {"data": []}
                if method in ("turn/steer", "turn/start"):
                    raise BridgeError("Codex declined this reply. Check the active turn.")
                raise BridgeError("Codex could not read this session. Check the CLI version.")
            return event["result"]
        raise BridgeError("The Codex connection closed.")


def eligible(thread, cwd):
    return (thread.get("originator") in {"codex-tui", "herdr_questions"} and not thread.get("parentThreadId")
            and not thread.get("ephemeral") and not thread.get("attachedToThreadId")
            and thread.get("canAcceptDirectInput") is True
            and thread.get("status", {}).get("type") in ("active", "idle")
            and directory(thread.get("cwd")) == cwd)


def loaded_ids(server):
    params = {}
    ids = set()
    while True:
        page = server.call("thread/loaded/list", params)
        ids.update(page["data"])
        if not page.get("nextCursor"):
            return ids
        params = {"cursor": page["nextCursor"]}


def title(thread):
    label = thread.get("name") or thread.get("preview") or "Untitled"
    return " ".join(label.split())[:86]


def conversations(server, cwd, *, strict=False):
    result = []
    for thread_id in loaded_ids(server):
        try:
            thread = server.call("thread/read", {"threadId": thread_id})["thread"]
        except BridgeError:
            if strict:
                raise
            continue
        if eligible(thread, cwd):
            result.append(thread)
    return result


def summaries(threads):
    result = [{"id": t["id"], "title": title(t), "active": t["status"]["type"] == "active"} for t in threads]
    return sorted(result, key=lambda row: (row["active"], row["id"]), reverse=True)


def candidates(server, cwd):
    return summaries(conversations(server, cwd))


def terminal_title(record, cwd):
    # The CLI rotates a braille spinner or prepends an attention status.
    # Only compare complete names, never previews or truncated panel labels.
    label = (record.get("title") or "").strip()
    label = re.sub(r"^(?:[\u2800-\u28ff] |\[\s*[!.]\s*\] .*? \| )", "", label)
    name, separator, project = label.rpartition(" | ")
    folder = Path(cwd).name.casefold()
    project = project.casefold()
    shortened = project.endswith("...") and 3 < len(project) < len(folder) and folder.startswith(project[:-3])
    return (name, True) if separator and (project == folder or shortened) else (label, False)


def terminal_name(record, cwd):
    return terminal_title(record, cwd)[0]


def routes(server, cwd, record):
    threads = conversations(server, cwd, strict=True)
    if not record or not threads:
        return summaries(threads), False

    def owners(label):
        return [t for t in threads if label and t.get("name") == label]

    label, has_project = terminal_title(record, cwd)
    named = owners(label)
    if named:
        return summaries(named), len(named) == 1
    # The TUI can change its title before the new thread is readable.
    pool = threads
    if has_project:
        pool = [t for t in threads if not t.get("name")]
        if not pool:
            return [], False
    if server.dedicated:
        return summaries(pool), len(pool) == 1

    # hc ls can report the original shell's directory after cd. Use the
    # foreground directory from hc get before assigning an unnamed terminal.
    claimed = set()
    unknown = False
    try:
        listing = subprocess.run(["hc", "ls"], capture_output=True, timeout=3, check=True)
        live = {t["address"] for t in json.loads(listing.stdout)["terminals"]
                if t.get("state") == "live" and t.get("agent") == "codex"}
        if record["address"] not in live:
            raise BridgeError("The terminal changed. Check your draft.")
        for address in live - {record["address"]}:
            peer = record_for(address)
            if private_socket(peer) or directory((peer.get("foreground") or {}).get("cwd") or peer["cwd"]) != cwd:
                continue
            matches = owners(terminal_name(peer, cwd))
            if len(matches) == 1:
                claimed.add(matches[0]["id"])
            else:
                unknown = True
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        unknown = True
    choices = summaries(t for t in pool if t["id"] not in claimed)
    return choices, len(choices) == 1 and not unknown


def discover(server, cwd, key, record=None):
    """Read current questions without attaching, starting a turn or writing to a terminal."""
    choices, bound = routes(server, cwd, record)
    matches = []
    for choice in choices:
        try:
            current = snapshot(server, choice["id"], cwd, key)
        except BridgeError:
            # A session can close between the listing and the read.
            continue
        if current["state"] in ("pending", "finished"):
            matches.append({**choice, **current})
    state = "waiting" if any(c["active"] for c in choices) else "idle"
    return {"key": key, "state": state, "matches": matches, "single": len(choices) == 1, "bound": bound}


def other_conversations(server, thread_id):
    # A TUI can keep the previous conversation loaded after /new or /resume.
    loaded = loaded_ids(server)
    if thread_id not in loaded:
        raise BridgeError("This conversation closed. Copy any drafts before dismissing.")
    if not server.dedicated:
        return ["shared"]
    others = []
    for ident in sorted(loaded - {thread_id}):
        try:
            thread = server.call("thread/read", {"threadId": ident})["thread"]
        except BridgeError:
            others.append(ident)
            continue
        if not (thread.get("ephemeral") or thread.get("parentThreadId") or thread.get("attachedToThreadId")):
            others.append(ident)
    return others


def pending_items(server, thread_id, turn_id):
    """Walk backwards to the most recent user input. Never parse terminal text."""
    params = {"threadId": thread_id, "turnId": turn_id, "sortDirection": "desc",
              "limit": 64, "deferOutput": {"commandExecution": True, "mcpToolCall": True}}
    found = []
    seen = set()
    while True:
        page = server.call("thread/items/list", params)
        for entry in page["data"]:
            if entry.get("turnId") != turn_id:
                raise BridgeError("The active turn changed. Refresh before answering.")
            item = entry["item"]
            if item["type"] == "userMessage":
                return list(reversed(found))
            if (item["type"] == "agentMessage" and item.get("delivery") == "async"
                    and item.get("questions") and entry.get("completedAtMs") is not None):
                found.append(item)
        cursor = page.get("nextCursor")
        if cursor is None:
            return list(reversed(found))
        if cursor in seen:
            raise BridgeError("Codex repeated a page of history. Refresh before answering.")
        seen.add(cursor)
        params["cursor"] = cursor


def normalize_number(line):
    prefix = r"^( {0,3}(?:#{1,6}\s+)?)(\*\*|__)([1-9]\d{0,2})"
    marker = re.match(prefix + r"(?:\2[.)]|[.)]\2)(?=\s)", line)
    if marker:
        return marker[0].replace(marker[2], "") + line[marker.end():]
    return re.sub(prefix + r"([.)]\s+)(.+?)\2", r"\1\3\4**\5**", line)


def question_lines(text):
    fence = ""
    for raw in text.splitlines():
        line = raw.strip()
        if fence:
            if line.startswith(fence) and not line.strip(fence[0]):
                fence = ""
        elif marker := re.match(r"```+|~~~+", line):
            fence = marker[0]
            yield ""
        elif line:
            yield normalize_number(raw.rstrip())


CHOICE = re.compile(r"(?:[-*•]\s+)?(\*\*|)([A-Za-z])[.)]\1(?:\s+(.+))?")


def numbered_sections(lines):
    """Group a numbered question with its body up to the next section."""
    sections = []
    section = None
    intro = ""
    for index, raw in enumerate(lines):
        if heading := re.fullmatch(r" {0,3}#{1,6}\s+(.+)", raw):
            title = heading[1]
            section = None
            if re.fullmatch(r"[1-9]\d{0,2}[.)]\s+.+[?？؟](?:\*\*)?", title):
                if not sections and index:
                    intro = lines[index - 1]
                section = [title]
                sections.append(section)
        elif raw.strip() in ("---", "***", "___"):
            section = None
        elif section is not None:
            section.append(raw)
    return intro, sections


def table_cells(raw):
    if raw.startswith(("    ", "\t")) or raw.lstrip().startswith(">") or "|" not in raw:
        return []
    line = raw.strip().removeprefix("|").removesuffix("|")
    return [cell.strip().replace(r"\|", "|") for cell in re.split(r"(?<!\\)\|", line)]


def section_table(body):
    for index in range(1, len(body) - 1):
        rule = table_cells(body[index])
        if len(rule) < 2 or not all(re.fullmatch(r":?-{3,}:?", cell) for cell in rule):
            continue
        headers = table_cells(body[index - 1])
        if len(headers) != len(rule) or not all(headers):
            continue
        rows = []
        for raw in body[index + 1:]:
            cells = table_cells(raw)
            if not cells:
                break
            if len(cells) != len(headers) or not any(cells):
                return None
            rows.append(cells)
        if rows:
            rest = body[index + 1 + len(rows):]
            prompt = next((m[2] for line in rest if (m := re.fullmatch(r"(\*\*|)(\w.*[?？؟])\1", line))), "")
            return {"headers": headers, "rows": rows, "prompt": prompt}


def numbered_block(lines):
    numbers = [i for i, line in enumerate(lines) if re.match(r" {0,3}[1-9]\d{0,2}[.)]\s+", line)]
    if len(numbers) < 2:
        if lines and lines[0].endswith(":") and not lines[0].startswith((">", "#", "- ", "* ")):
            return lines[0], lines[1:]
        return "", lines
    start, end = numbers[0], numbers[-1] + 1
    while end < len(lines) and CHOICE.fullmatch(lines[end].lstrip()):
        end += 1
    if any(CHOICE.fullmatch(line.lstrip()) for line in lines[:start] + lines[end:]):
        return "", lines
    intro = lines[start - 1] if start else ""
    return intro, lines[start:end]


def prompt_block(lines):
    intro, sections = numbered_sections(lines)
    if not sections:
        intro, block = numbered_block(lines)
        return intro, [(line, []) for line in block]
    prompts = []
    for title, *body in sections:
        prompts.append((title, body))
        found = False
        for raw in body:
            if not raw.startswith(("    ", "\t")) and CHOICE.fullmatch(raw.lstrip()):
                prompts.append((raw, []))
                found = True
            elif found:
                break
    return intro, prompts


def list_requests_input(intro, questions):
    if not intro:
        return True
    lead = intro.strip(" #*_:.").casefold()
    if re.search(r"\b(please (answer|tell|confirm)|questions? for you|your (turn|input|answers?|feedback)|"
                 r"(can|could|would) you (answer|tell|confirm)|i need (to know|to understand))\b", lead):
        return True
    if re.match(r"answer (these|the following)\b", lead) or re.fullmatch(
            r"(?:here are |i have )?(?:my |a few |some |two |three |four |five |six |seven |eight |nine |ten |\d+ )?"
            r"(?:quick )?questions?", lead):
        return True
    if re.search(r"\b(examples?|faq|frequently asked|should be able to|(?:might|may|could) ask|"
                 r"(?:sample|hypothetical|interview|common|research) questions?|"
                 r"answer (?:these|the following) questions?)\b", lead):
        return False
    return any(q["options"] or q.get("table")
               or re.search(r"(?:^|[—–:-]\s+)should\b", q["title"], re.I)
               or re.search(r"\b(you|your|(?:should|shall|can|do|would) (?:we|i))\b", q["title"], re.I)
               for q in questions)


def requests_input(title, body, table):
    # A numbered report can answer its own headings, including with a table.
    if not body or (table and table["prompt"]):
        return True
    if re.match(r"[\s*_]*(yes|no)\b", body[0], re.I):
        return False
    if re.match(r"(which|what)\b", title, re.I):
        if re.search(r"\b(?:to|for) you\b", title, re.I) or re.match(
                r"[\s*_]*(?:you (?:can|may|could)|feel free to|choose|select|pick)\b", body[0], re.I):
            return True
    return bool(re.search(r"\b(should|shall we|(do|would|are|could|can) you|prefer|choose|select|pick)\b", title, re.I)
                or (table and re.match(r"which\b", title, re.I) and len(body) == len(table["rows"]) + 2))


def direct_prompt(title, lines):
    bold = f"**{title}**"
    last = lines[-1].strip()
    if last not in (title, bold):
        if len(lines) < 2 or lines[-2].strip() != bold or re.match(r"[*_]*(yes|no)\b", last, re.I):
            return False
    prompt = re.split(r"[.!]\s+", title)[-1]
    return bool(re.match(r"(?:(?:what|which|when|where|how)\s+(?:\S+\s+)*?)?"
                         r"(?:do|would|are|could|can|will|have) you\b|(?:should|shall|may) I\b", prompt, re.I))


def final_questions(turn):
    """Recognize complete question lists and direct prompts in the latest reply."""
    items = turn.get("items") or []
    item = items[-1] if items else {}
    if (item.get("type") != "agentMessage" or item.get("phase") != "final_answer"
            or item.get("completedAtMs") is None or not item.get("id")
            or item.get("delivery") or item.get("questions")):
        return []
    text = item.get("text") or ""
    if len(text) > 16384:
        return []
    result = []
    listed = True
    current = None
    lines = list(question_lines(text))
    intro, prompts = prompt_block(lines)
    for raw, body in prompts:
        line = raw.lstrip()
        choice = CHOICE.fullmatch(line)
        if current and choice:
            options = current["options"]
            if not choice[3] or ord(choice[2].upper()) != ord("A") + len(options):
                return []
            options.append(choice[3])
            continue
        question = re.fullmatch(r"(?:([1-9]\d{0,2})[.)]|[-*•])\s+(.+)", line)
        if not question:
            listed = False
        elif listed and question[1] and int(question[1]) != len(result) + 1:
            return []
        title = question[2] if question else line
        detail = ""
        if question and question[1] and (lead := re.fullmatch(r"\*\*(.+?[?？؟])\*\*\s+(.+)", title)):
            title, detail = lead.groups()
        elif title.startswith("**") and title.endswith("**"):
            title = title[2:-2].strip()
        if (raw.startswith(("    ", "\t")) or title.startswith((">", "#"))
                or len(title) < 2 or not title.endswith(("?", "？", "؟"))):
            listed = False
            current = None
            continue
        table = section_table(body)
        current = {"title": f"{title} {detail}" if detail else title, "options": []}
        if table:
            current["table"] = table
        if detail and not detail.endswith(("?", "？", "؟")):
            body = [detail, *body]
        result.append((current, requests_input(title, body, table)))
    questions = [q for q, asked in result if asked or q["options"]]
    if not listed or len(result) < 2:
        direct = len(result) == len(questions) == 1 and direct_prompt(questions[0]["title"], lines)
        questions = [q for q in questions if len(q["options"]) >= 2
                     or (not q["options"] and (q.get("table") or direct))]
    elif any(len(q["options"]) == 1 for q in questions) or not list_requests_input(intro, questions):
        return []
    return [dict(q, id=f"{item['id']}:{index}") for index, q in enumerate(questions)]


def title_key(question):
    return " ".join(question["title"].casefold().split())


def snapshot(server, thread_id, cwd, key, batch=None):
    thread = server.call("thread/read", {"threadId": thread_id})["thread"]
    if thread.get("id") != thread_id or not eligible(thread, cwd):
        raise BridgeError("This thread or folder changed. Copy any drafts before dismissing.")
    idle = thread["status"]["type"] == "idle"
    turns = server.call("thread/turns/list", {"threadId": thread_id, "limit": 1, "itemsView": "summary"})["data"]
    if not turns or turns[0]["status"] != ("completed" if idle else "inProgress"):
        return {"state": "idle" if idle else "waiting"}
    turn_id = turns[0]["id"]
    final = final_questions(turns[0]) if idle else []
    if idle and not final and (not batch or batch.startswith("list-")):
        return {"state": "idle"}
    questions = []
    for item in pending_items(server, thread_id, turn_id):
        for index, q in enumerate(item["questions"]):
            title = q["title"].strip()
            options = q.get("options") or []
            if not title or not isinstance(options, list) or not all(isinstance(s, str) for s in options):
                raise BridgeError("Unexpected question format. Answer in Codex.")
            questions.append({"id": f"{item['id']}:{index}", "title": title, "options": options})
    current = digest([key, thread_id, turn_id, questions])
    extension = {}
    if final:
        existing = {title_key(q) for q in questions}
        extra = [q for q in final if title_key(q) not in existing]
        if extra:
            if questions and batch == current:
                extension["extends"] = current
            questions.extend(extra)
            current = "list-" + digest([key, thread_id, turn_id, questions])
    if len({q["id"] for q in questions}) != len(questions):
        raise BridgeError("Duplicate question identifiers. Refresh before answering.")
    if idle:
        if final or (questions and batch == current):
            return {"state": "finished", "turn": turn_id, "batch": current, "questions": questions, **extension}
        return {"state": "idle"}
    return {"state": "pending" if questions else "waiting", "turn": turn_id,
            "batch": current, "questions": questions}


def checked_text(value):
    if not isinstance(value, str) or len(value.encode()) > 16384:
        raise BridgeError("Each answer or note can contain up to 16 KiB of text.")
    return value.strip()


def compose(questions, response):
    rows = response.get("answers")
    if not isinstance(rows, list):
        raise BridgeError("Expected a list of answers.")
    remaining = {q["id"] for q in questions}
    answers = {}
    for row in rows:
        if row["id"] not in remaining:
            raise BridgeError("Unknown or repeated question. Review the answers.")
        remaining.remove(row["id"])
        text = checked_text(row["text"])
        if text:
            answers[row["id"]] = text
    note = checked_text(response.get("note", ""))
    blocks = [f"{n}. {q['title']}\n{answers[q['id']]}" for n, q in enumerate(questions, 1)
              if q["id"] in answers]
    if note:
        blocks.append("Note\n" + note if blocks else note)
    text = "\n\n".join(blocks)
    if not text or len(text.encode()) > 65536:
        raise BridgeError("Enter an answer or note. The combined reply must fit in 64 KiB.")
    return text


def request(server, op, address, key, cwd, thread_id=None, batch=None, response=None, *, record=None):
    if op == "discover":
        return discover(server, cwd, key, record)
    if op == "list":
        return {"key": key, "choices": candidates(server, cwd)}
    if not thread_id or str(uuid.UUID(thread_id)) != thread_id:
        raise BridgeError("Choose a valid Codex thread.")
    choices, bound = routes(server, cwd, record)
    selected = next((c for c in choices if c["id"] == thread_id), None)
    if not selected:
        if op == "poll":
            return {"state": "idle"}
        raise BridgeError("This terminal changed conversations. No reply was sent.")
    current = snapshot(server, thread_id, cwd, key, batch)
    if op == "poll":
        current["ambiguous"] = not bound and bool(other_conversations(server, thread_id))
        return current
    if batch and current.get("extends") == batch:
        return {**current, "state": "updated"}
    if op == "send" and current["state"] == "finished" and current["batch"] == batch:
        return {"state": "finished"}
    expected = {"send": "pending", "followup": "finished"}.get(op)
    if current["state"] != expected or current.get("batch") != batch:
        raise BridgeError("The conversation changed. No reply was sent. You can still edit and copy your answers.")
    try:
        text = compose(current["questions"], response)
    except BridgeError as exc:
        return {"state": "invalid", "message": str(exc)}
    if terminal(address, record) != (key, cwd):
        raise BridgeError("The terminal changed. No reply was sent.")
    others = other_conversations(server, thread_id)
    if others and not (bound and response.get("shownTitle") == selected["title"]):
        token = digest([key, thread_id, batch, op, text, others, selected["title"], sorted(c["id"] for c in choices)])
        if response.get("destination") != token:
            thread = server.call("thread/read", {"threadId": thread_id})["thread"]
            return {"state": "destination", "title": title(thread), "token": token}
    params = {"threadId": thread_id, "input": [{"type": "text", "text": text, "text_elements": []}]}
    if op == "followup":
        # Unlike turn/steer, turn/start has no expectedTurnId. Recheck after terminal validation.
        latest = server.call("thread/turns/list", {"threadId": thread_id, "limit": 1})["data"]
        if not latest or latest[0]["id"] != current["turn"] or latest[0]["status"] != "completed":
            raise BridgeError("A newer turn started. No message was sent.")
    try:
        if op == "followup":
            result = server.call("turn/start", params)
            if result.get("turn", {}).get("id"):
                return {"state": "accepted"}
        else:
            result = server.call("turn/steer", {**params, "expectedTurnId": current["turn"]})
            if result.get("turnId") == current["turn"]:
                return {"state": "accepted"}
    except (OSError, ValueError, BridgeError):
        pass
    raise BridgeError("Delivery unconfirmed. Check the Codex conversation before retrying.")


def consume(name):
    if not re.fullmatch(r"questions-[a-f0-9]{32}\.json", name):
        raise BridgeError("Invalid reply identifier.")
    path = Path(__file__).resolve().parents[2] / "data" / name
    if not path.is_file() or path.is_symlink() or path.stat().st_size > 524288:
        raise BridgeError("No local reply data found.")
    try:
        return json.loads(path.read_bytes())
    finally:
        path.unlink()


def main(op, address, key=None, thread_id=None, batch=None, filename=None):
    response = consume(filename) if op in ("send", "followup") else None
    record = record_for(address)
    actual, cwd = identify(address, record)
    if op not in ("discover", "list") and key != actual:
        raise BridgeError("The terminal changed. Check your draft.")
    socket = private_socket(record)
    with Server(socket) as server:
        result = request(server, op, address, actual, cwd, thread_id, batch, response, record=record)
    if op == "list":
        result["dedicated"] = socket is not None
    return result


if __name__ == "__main__":
    try:
        output = main(*sys.argv[1:])
    except BridgeError as error:
        output = {"error": str(error)}
    except Exception:
        output = {"error": "Could not verify this session. Check Herdr Core, Python and Codex."}
    print(json.dumps(output))
