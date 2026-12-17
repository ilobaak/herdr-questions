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
        raise BridgeError("Waiting for the local session. If it closed, start New Codex.")
    if not isolated and "--no-daemon" in (foreground.get("argv") or []):
        raise BridgeError("This session is standalone. Use New Codex to start a linked tab.")
    if (record.get("address") != address or record.get("state") != "live"
            or (not isolated and (record.get("status") or {}).get("app") != "codex")
            or not foreground.get("pid") or not record.get("created_ms")):
        raise BridgeError("Start Codex CLI in this terminal first.")
    cwd = directory(record.get("cwd") if isolated else foreground.get("cwd") or record.get("cwd"))
    key = digest([address, record["created_ms"], record.get("pid"), None if isolated else foreground["pid"], cwd])
    return key, cwd


def terminal(address):
    return identify(address, record_for(address))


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
                raise BridgeError("Codex could not read this session. Relink or check the CLI version.")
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


def candidates(server, cwd):
    result = []
    for thread_id in loaded_ids(server):
        try:
            thread = server.call("thread/read", {"threadId": thread_id})["thread"]
        except BridgeError:
            continue
        if eligible(thread, cwd):
            result.append({"id": thread_id, "title": title(thread),
                           "active": thread["status"]["type"] == "active"})
    return sorted(result, key=lambda row: (row["active"], row["id"]), reverse=True)


def other_conversations(server, thread_id):
    # A TUI can keep the previous conversation loaded after /new or /resume.
    loaded = loaded_ids(server)
    if thread_id not in loaded:
        raise BridgeError("This conversation closed. Link the terminal again.")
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
    for _ in range(16):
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
        params["cursor"] = page.get("nextCursor")
        if not params["cursor"]:
            return list(reversed(found))
    raise BridgeError("This turn has too much history. Use the native Codex prompt.")


def final_questions(turn):
    """Recognize a complete list in the latest assistant reply, never terminal output."""
    items = turn.get("items") or []
    item = items[-1] if items else {}
    if (item.get("type") != "agentMessage" or item.get("phase") != "final_answer"
            or item.get("completedAtMs") is None or not item.get("id")
            or item.get("delivery") or item.get("questions")):
        return []
    text = item.get("text") or ""
    if len(text) > 16384:
        return []
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if lines and lines[0].endswith(":") and not lines[0].startswith((">", "#", "- ", "* ")):
        lines.pop(0)
    result = []
    for line in lines:
        choice = re.fullmatch(r"([A-Za-z])[.)]\s+(.+)", line)
        if result and choice:
            options = result[-1]["options"]
            if ord(choice[1].upper()) != ord("A") + len(options):
                return []
            options.append(choice[2])
            continue
        question = re.fullmatch(r"(?:([1-9]\d{0,2})[.)]|[-*•])\s+(.+)", line)
        if not question or (question[1] and int(question[1]) != len(result) + 1):
            return []
        title = question[2]
        if title.startswith("**") and title.endswith("**"):
            title = title[2:-2].strip()
        if len(title) < 2 or not title.endswith(("?", "？", "؟")):
            return []
        result.append({"id": f"{item['id']}:{len(result)}", "title": title, "options": []})
    if len(result) < 2 or any(len(q["options"]) == 1 for q in result):
        return []
    return result


def snapshot(server, thread_id, cwd, key, batch=None):
    thread = server.call("thread/read", {"threadId": thread_id})["thread"]
    if thread.get("id") != thread_id or not eligible(thread, cwd):
        raise BridgeError("This thread or folder changed. Link the terminal again.")
    idle = thread["status"]["type"] == "idle"
    turns = server.call("thread/turns/list", {"threadId": thread_id, "limit": 1, "itemsView": "summary"})["data"]
    if not turns or turns[0]["status"] != ("completed" if idle else "inProgress"):
        return {"state": "idle" if idle else "waiting"}
    turn_id = turns[0]["id"]
    if idle and (not batch or batch.startswith("list-")):
        questions = final_questions(turns[0])
        if not questions:
            return {"state": "idle"}
        current = "list-" + digest([key, thread_id, turn_id, questions])
        return {"state": "finished", "turn": turn_id, "batch": current, "questions": questions}
    questions = []
    for item in pending_items(server, thread_id, turn_id):
        for index, q in enumerate(item["questions"]):
            title = q["title"].strip()
            options = q.get("options") or []
            if not title or not isinstance(options, list) or not all(isinstance(s, str) for s in options):
                raise BridgeError("Unexpected question format. Answer in Codex.")
            questions.append({"id": f"{item['id']}:{index}", "title": title, "options": options})
    if len({q["id"] for q in questions}) != len(questions):
        raise BridgeError("Duplicate question identifiers. Refresh before answering.")
    current = digest([key, thread_id, turn_id, questions])
    if idle:
        # Only revisit structured questions already open in the panel.
        if questions and batch == current:
            return {"state": "finished", "turn": turn_id, "batch": current, "questions": questions}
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


def request(server, op, address, key, cwd, thread_id=None, batch=None, response=None):
    if op == "list":
        return {"key": key, "choices": candidates(server, cwd)}
    if not thread_id or str(uuid.UUID(thread_id)) != thread_id:
        raise BridgeError("Choose a valid Codex thread.")
    current = snapshot(server, thread_id, cwd, key, batch)
    if op == "poll":
        current["ambiguous"] = bool(other_conversations(server, thread_id))
        return current
    if op == "send" and current["state"] == "finished" and current["batch"] == batch:
        return {"state": "finished"}
    expected = {"send": "pending", "followup": "finished"}.get(op)
    if current["state"] != expected or current.get("batch") != batch:
        raise BridgeError("The conversation changed. No reply was sent. You can still edit and copy your answers.")
    try:
        text = compose(current["questions"], response)
    except BridgeError as exc:
        return {"state": "invalid", "message": str(exc)}
    if terminal(address) != (key, cwd):
        raise BridgeError("The terminal changed. No reply was sent.")
    others = other_conversations(server, thread_id)
    if others:
        token = digest([key, thread_id, batch, op, text, others])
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
    if op != "list" and key != actual:
        raise BridgeError("The terminal changed. Link the session again.")
    socket = private_socket(record)
    with Server(socket) as server:
        result = request(server, op, address, actual, cwd, thread_id, batch, response)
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
