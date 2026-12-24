"""Run an ordinary Lima shell and a separate, window-only channel for this session."""
from pathlib import Path
import secrets
import subprocess
import sys
import threading
import time

HOME = Path.home()
RESOURCES = Path(__file__).resolve().parent
LIMA = HOME / ".local/share/cluster-workspace/bin/limactl"
GUEST = "/home/ubuntu"
TERMINAL = "/System/Applications/Utilities/Terminal.app"
# No guest bytes are substituted into a Mac command, path or Terminal input.
WINDOWS = {
    b"C\n": ["/usr/bin/open", "-a", TERMINAL, str(RESOURCES / "Cove.command")],
    b"O\n": ["/usr/bin/open", "-a", TERMINAL, str(RESOURCES / "Cove Offline.command")],
    b"A\n": ["/usr/bin/open", str(HOME / "Applications/Cove.app")],
    b"L\n": ["/usr/bin/open", str(HOME / "Applications/Cerberus Discovery Lab.app")],
}


def open_window(argv):
    try:
        return subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=6).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def serve(reader, writer, launch=open_window):
    next_allowed = 0
    try:
        while True:
            line = reader.readline(3)
            if line == b"?\n":
                answer = b"1"
            elif line not in WINDOWS:
                return
            elif time.monotonic() < next_allowed:
                answer = b"0"
            else:
                next_allowed = time.monotonic() + 3
                answer = b"1" if launch(WINDOWS[line]) else b"E"
            writer.write(answer)
            writer.flush()
    except (ValueError, OSError):
        return


def main():
    session = "CLUSTER_COVE_SESSION=" + secrets.token_hex(16)
    shell = [str(LIMA), "shell", "--workdir=" + GUEST + "/work", "lab", "--", "/usr/bin/env", session]
    # Closing the interactive console cuts off its private listener. No login item or forwarded port.
    listener = subprocess.Popen(shell + [GUEST + "/.local/share/cluster-cove/cluster-cove.py", "--listen"],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                start_new_session=True)
    worker = threading.Thread(target=serve, args=(listener.stdout, listener.stdin), daemon=True)
    worker.start()
    try:
        return subprocess.call(shell + ["/bin/bash", "--login", "-i"])
    finally:
        listener.stdin.close()
        try:
            listener.wait(timeout=1)
        except subprocess.TimeoutExpired:
            listener.terminate()
        worker.join(timeout=1)


if __name__ == "__main__":
    sys.exit(main())
