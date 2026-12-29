"""Install Questions into a new Herdr layout. Switch to the layout in Herdr."""

import argparse
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import subprocess
import sys
import tempfile


SOURCE = Path(__file__).resolve().parent
HOST = "questions-host"
PANEL = "questions-panel"
SIZING = ("size", "min", "max", "hidden", "resizable")
REQUIRED = {
    "mod.json", "main.js", "form.js", "answers.js", "anchors.js", "positions.js", "colors.js", "bridge.py", "launch.py", "requirements.txt",
    "check.svg", "close.svg", "collapse.svg", "conversation.svg", "edit.svg", "inline.svg",
    "next.svg", "previous.svg", "side.svg", "tray.svg",
}
ASSETS = REQUIRED | {"install.py", "README.md", "RECIPE.md", "preview.png", "LICENSE"}


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def encode(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()


def nodes(root):
    yield root
    for child in root.get("children", []):
        yield from nodes(child)


def move_sizing(source, dest):
    for key in SIZING:
        if key in source:
            dest[key] = source.pop(key)


def configure(layout, name):
    """Keep the original pane ID so look options and pane commands still work."""
    layout = deepcopy(layout)
    tree = list(nodes(layout))
    ids = {node.get("id") for node in tree}
    ids.update(f.get("id") for node in tree for f in node.get("floating", []))
    if {HOST, PANEL} & ids or any(n.get("content", {}).get("mod") == "questions" for n in tree):
        raise ValueError("This layout already has a Questions block or a conflicting ID.")
    tabs = [n for n in tree if n.get("type") == "block" and n.get("content", {}).get("tab") == "active"]
    if len(tabs) != 1:
        raise ValueError("Choose a layout with exactly one active tab block.")
    tab = tabs[0]
    tab_id = tab.get("id")
    panel = {"id": PANEL, "type": "block", "content": {"mod": "questions"},
             "size": {"px": 0}, "min": 0}
    host = {"id": HOST, "type": "column", "children": [tab, panel]}
    if layout is tab:
        # A single-block layout keeps its window settings on the new root.
        host.update({k: tab.pop(k) for k in list(tab) if k not in ("id", "type", "content")})
        layout = host
    else:
        move_sizing(tab, host)
        parent = next(n for n in tree if tab in n.get("children", []))
        parent["children"][parent["children"].index(tab)] = host
        if tab_id and parent.get("type") == "stack" and parent.get("active") == tab_id:
            parent["active"] = HOST
            if "title" in tab:
                host["title"] = tab["title"]
    for option in layout.get("options", {}).values():
        for patches in option.get("set", {}).values():
            if tab_id in patches and any(k in patches[tab_id] for k in SIZING):
                patches[HOST] = {}
                move_sizing(patches[tab_id], patches[HOST])
                if not patches[tab_id]:
                    del patches[tab_id]
    layout["title"] = name
    return layout


def layout_name(name):
    reserved = os.path.isreserved(name) if hasattr(os.path, "isreserved") else PureWindowsPath(name).is_reserved()
    if (not name or name.startswith(".") or name != name.strip(" .") or reserved
            or any(c in '<>:"/\\|?*' or ord(c) < 32 for c in name)):
        raise ValueError("Use a layout name, without a folder or path.")
    return name


def local(path):
    if path.is_symlink() or path.resolve() != path:
        raise ValueError(f"Unexpected file location for {path.name}.")
    return path


def write(path, data, before):
    """Publish only complete files, and never replace an unexpected destination."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as staging:
        temp = Path(staging) / path.name
        temp.write_bytes(data)
        if before is None:
            # On Windows, rename fails if another writer has created the file.
            if os.name == "nt":
                temp.rename(local(path))
            else:
                os.link(temp, local(path))
        else:
            if local(path).read_bytes() != before:
                raise ValueError(f"{path.name} changed during installation. Left it intact.")
            temp.replace(path)


def publish(changes):
    applied = []
    try:
        for change in changes:
            write(*change)
            applied.append(change)
    except (OSError, ValueError):
        for path, data, before in reversed(applied):
            if before is not None:
                write(path, before, data)
            elif local(path).read_bytes() == data:
                path.unlink()
        raise


def bundle(source):
    files = {}
    for path in source.iterdir():
        if path.name in ASSETS:
            files[path.name] = local(path).read_bytes()
    missing = REQUIRED - files.keys()
    if missing:
        raise ValueError("Incomplete Questions package. Missing " + ", ".join(sorted(missing)))
    json.loads(files["mod.json"])
    return files


def helper_errors():
    if sys.platform != "win32" or sys.version_info < (3, 11):
        return ["Use native Windows Python 3.11 or newer."]
    errors = []
    try:
        from websockets import __version__
        from websockets.client import ClientProtocol
        from websockets.frames import Opcode
        from websockets.uri import parse_uri
        version = re.fullmatch(r"(\d+)\.(\d+)(?:\.\d+)*", __version__)
    except ImportError:
        version = None
    if not version or not (13, 1) <= tuple(map(int, version.groups())) < (17, 0):
        errors.append("Install websockets>=13.1,<17 for python.exe from requirements.txt.")

    sys.path.insert(0, str(SOURCE))
    import bridge
    try:
        bridge.executable()
    except bridge.BridgeError as exc:
        errors.append(str(exc))
    return errors


def check_runtime():
    if sys.platform != "win32":
        raise ValueError("Questions requires native Windows Python 3.11 or newer.")
    folders = [Path(folder) for folder in os.get_exec_path() if os.path.isabs(folder)]
    errors = []
    for tool in ("herdr-app.exe", "hc.exe"):
        if not any((folder / tool).is_file() for folder in folders):
            errors.append(f"Add {tool} to PATH.")
    candidates = (folder / "python.exe" for folder in folders)
    python = next((path for path in candidates if path.is_file()), None)
    if not python:
        errors.append("Add native Windows Python 3.11 or newer to PATH as python.exe.")
    else:
        try:
            result = subprocess.run([python, "-B", "-E", "-P", __file__, "--check-helper"],
                                    capture_output=True, check=True, timeout=10)
            errors.extend(json.loads(result.stdout))
        except (OSError, subprocess.SubprocessError, ValueError):
            errors.append("Could not run the helper. Check python.exe on PATH for native Windows Python 3.11 or newer.")
    if errors:
        raise ValueError("Runtime check failed. " + " ".join(errors))


def install(home, action="check", layout="main", name=None, source=SOURCE):
    home = home.expanduser().resolve(strict=True)
    layout = layout_name(layout)
    name = layout_name(name if name is not None else layout + "-questions")
    if layout.casefold() == name.casefold():
        raise ValueError("Choose a new name for the Questions layout.")
    base = local(home / "layouts" / (layout + ".json"))
    target = local(home / "layouts" / (name + ".json"))
    folder = local(home / "mods" / "questions")
    receipt = local(home / "data" / "questions-installer" / "installed.json")
    previous = receipt.read_bytes() if receipt.exists() else None
    state = json.loads(previous) if previous is not None else {"version": 1, "layouts": {}, "files": {}}
    if state.get("version") != 1:
        raise ValueError("Unrecognized Questions installer receipt.")
    owner = state["layouts"].get(name)
    if owner is not None and owner != layout:
        raise ValueError("This Questions layout was created from a different layout.")
    if target.exists():
        if not owner:
            raise ValueError(f"Layout {name} already exists. Choose a different --name.")
        # Herdr rewrites the clone when a user moves or resizes the panel.
        hosts = [n for n in nodes(read(target)) if n.get("id") == HOST]
        if len(hosts) != 1 or not any(
            child.get("id") == PANEL and child.get("content", {}).get("mod") == "questions"
            for child in hosts[0].get("children", [])
        ):
            raise ValueError("The destination is no longer a Questions layout. Left it intact.")
    if action == "restore":
        if not target.exists():
            raise ValueError("No installed Questions layout to restore.")
        backup = Path(tempfile.mkdtemp(prefix="backup-", dir=receipt.parent)) / target.name
        target.rename(backup)
        del state["layouts"][name]
        write(receipt, encode(state), previous)
        print(f"Saved the inactive layout at {backup}. Shared mod files were retained.")
        return
    if action not in ("check", "apply"):
        raise ValueError("Use check, apply or restore.")

    clone = None if target.exists() else encode(configure(read(base), name))
    files = bundle(source.resolve(strict=True))
    changes = []
    for filename, data in files.items():
        path = local(folder / filename)
        before = path.read_bytes() if path.exists() else None
        if before != data:
            if before is not None and hashlib.sha256(before).hexdigest() != state["files"].get(filename):
                raise ValueError(f"Existing or locally changed {filename}. Left it intact.")
            changes.append((path, data, before))
        state["files"][filename] = hashlib.sha256(data).hexdigest()
    state["layouts"][name] = layout
    if clone is not None:
        changes.append((target, clone, None))
    if encode(state) != previous:
        changes.append((receipt, encode(state), previous))
    check_runtime()
    if action == "check":
        print(f"Checked files and runtime prerequisites for {home}. Layout {name}. {len(changes)} files would change.")
        return
    publish(changes)
    print(f"Ready. Select {name} in Herdr. {len(changes)} files changed.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", nargs="?", choices=("check", "apply", "restore"), default="check")
    default_home = Path(os.getenv("HERDR_APP_HOME") or Path.home() / ".config/herdr-app")
    parser.add_argument("--home", type=Path, default=default_home, help="Herdr profile folder")
    parser.add_argument("--layout", default="main", help="Source layout name (default main)")
    parser.add_argument("--name", help="New layout name (default <layout>-questions)")
    args = parser.parse_args()
    try:
        install(args.home, args.action, args.layout, args.name)
    except (OSError, ValueError, KeyError, AttributeError, TypeError) as exc:
        parser.exit(1, f"Questions installer: {exc}\n")


if __name__ == "__main__":
    if sys.argv[1:] == ["--check-helper"]:
        print(json.dumps(helper_errors()))
    else:
        main()
