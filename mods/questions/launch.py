"""Run a Codex CLI and a matching local server for one Herdr terminal."""

import os
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bridge import BridgeError, executable, private_socket, record_for


def launch():
    address = os.environ.get("HC_TERMINAL_ID", "")
    record = record_for(address)
    socket = private_socket(record)
    if not socket:
        raise BridgeError("Start this session with the Questions bar in Herdr.")
    if len(os.fsencode(socket)) > 103 or socket.exists():
        raise BridgeError("Cannot create a fresh local socket for this terminal.")
    endpoint = "unix://" + str(socket)
    command = executable()
    server = subprocess.Popen([command, "app-server", "--listen", endpoint],
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        for _ in range(150):
            if server.poll() is not None:
                raise BridgeError("The local Codex server exited before it was ready.")
            if socket.exists():
                return subprocess.call([command, "--remote", endpoint])
            time.sleep(0.1)
        raise BridgeError("Codex did not start a local control socket.")
    finally:
        if server.poll() is None:
            server.terminate()
            server.wait(timeout=5)
        socket.unlink(missing_ok=True)
        try:
            socket.parent.rmdir()
        except OSError:
            pass


if __name__ == "__main__":
    try:
        sys.exit(launch())
    except (BridgeError, OSError, subprocess.SubprocessError) as exc:
        print(f"Questions: {exc}", file=sys.stderr)
        sys.exit(1)
