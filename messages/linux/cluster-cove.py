#!/usr/bin/python3 -IBS
"""Cluster Control commands. Computations run here, interactive Mac windows open separately."""
import os
from pathlib import Path
import re
import socket
import struct
import sys
import time

HERE = Path(__file__).resolve().parent
SESSION = os.environ.get("CLUSTER_COVE_SESSION", "")
ALIASES = ("ceberus", "cerberus")
HELP = """Cluster Control · Ubuntu
  cove                       Start Cove in Mac Terminal, in the Mac project
  cove offline               Chat on the Mac using its local model
  cove app                   Open the standalone Mac app
  ceberus                    Run an example in Ubuntu (cerberus also works)
  ceberus discover           Look for a pattern in Ubuntu
  ceberus run n=60 moves=6,10 goals=0
  ceberus open               Open Cerberus Discovery Lab on the Mac
  cove --check               Check the connection to this console

Enter coding tasks in the Mac window. Only the window choice crosses to the Mac."""
ACTIONS = {b"C": "Cove in Mac Terminal", b"O": "Cove offline in Mac Terminal",
           b"A": "Cove.app", b"L": "Cerberus Discovery Lab", b"?": "Connection"}


def address():
    if not re.fullmatch("[0-9a-f]{32}", SESSION):
        sys.exit("Open a new Linux Console from Cluster Control to launch a Mac window.")
    return "\0cluster-cove.%d.%s" % (os.getuid(), SESSION)


def same_user(peer):
    return struct.unpack("3i", peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1] == os.getuid()


def listen():
    import select
    with socket.socket(socket.AF_UNIX) as server:
        server.bind(address())
        server.listen(3)
        while True:
            ready, _, _ = select.select([0, server], [], [])
            if 0 in ready:
                return
            client, _ = server.accept()
            with client:
                if not same_user(client):
                    continue
                client.settimeout(2)
                try:
                    action = client.recv(2)
                    if action not in ACTIONS:
                        continue
                    os.write(1, action + b"\n")
                    if not select.select([0], [], [], 10)[0]:
                        return
                    reply = os.read(0, 1)
                    if not reply:
                        return
                    client.sendall(reply)
                except OSError:
                    continue


def window(action):
    dest = address()
    for _ in range(25):
        with socket.socket(socket.AF_UNIX) as peer:
            peer.settimeout(12)
            try:
                peer.connect(dest)
                if not same_user(peer):
                    break
                peer.sendall(action)
                reply = peer.recv(1)
            except ConnectionRefusedError:
                time.sleep(0.1)
                continue
            except OSError:
                break
            if reply == b"1":
                print("Cove is connected to this console." if action == b"?" else
                      "Opening " + ACTIONS[action] + " on the Mac.")
                return 0
            if reply == b"0":
                sys.exit("A window was just requested. Check the Mac or try again in a moment.")
            if reply == b"E":
                sys.exit("Could not open the Mac window. Check the app in Cluster Control.")
            break
    sys.exit("Reopen Linux Console in Cluster Control to reconnect to the Mac.")


def main(name, args):
    if name == "cluster-cove.py" and args == ["--listen"]:
        return listen()
    if name in ALIASES or (args and args[0] in ALIASES):
        if name not in ALIASES:
            args = args[1:]
        if args in (["open"], ["app"]):
            return window(b"L")
        sys.path.insert(0, str(HERE))
        from engine import lab
        return lab(args)
    if args in (["--help"], ["help"], ["-h"]):
        print(HELP)
        return 0
    action = {(): b"C", ("offline",): b"O", ("app",): b"A", ("--check",): b"?"}.get(tuple(args))
    if not action:
        sys.exit(HELP)
    return window(action)


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[0]).name, sys.argv[1:]))
