"""Test the command boundaries without opening windows, using Codex or starting a VM."""
from contextlib import redirect_stdout
from importlib.util import spec_from_file_location, module_from_spec
from io import BytesIO, StringIO
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


def load(name, file):
    spec = spec_from_file_location(name, ROOT / file)
    mod = module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


mac = load("console", "mac/cluster_console.py")
guest = load("guest", "linux/cluster-cove.py")


class Commands(unittest.TestCase):
    def exercise(self, data):
        calls, replies = [], BytesIO()
        mac.serve(BytesIO(data), replies, lambda argv: calls.append(argv) or True)
        return calls, replies.getvalue()

    def test_launchers(self):
        for command, args, tag, file in [
            ("cove", [], b"C", "Cove.command"),
            ("cove", ["offline"], b"O", "Cove Offline.command"),
            ("cove", ["app"], b"A", "Cove.app"),
            ("ceberus", ["open"], b"L", "Cerberus Discovery Lab.app"),
            ("cerberus", ["open"], b"L", "Cerberus Discovery Lab.app"),
            ("cove", ["ceberus", "open"], b"L", "Cerberus Discovery Lab.app"),
        ]:
            with patch.object(guest, "window") as window:
                guest.main(command, args)
                window.assert_called_once_with(tag)
            calls, reply = self.exercise(tag + b"\n")
            self.assertEqual(reply, b"1")
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][0], "/usr/bin/open")
            self.assertEqual(Path(calls[0][-1]).name, file)

    def test_bad_inputs_never_launch(self):
        for data in [b"", b"C", b"C task\n", b"open\n", b"LO\n", b"\nC\n", b"C" * 100000]:
            self.assertEqual(self.exercise(data), ([], b""))
        with patch.object(guest, "window") as window:
            for args in [["some task"], ["app", "/tmp/other"], ["--listen"], ["exec", "task"]]:
                with self.assertRaises(SystemExit):
                    guest.main("cove", args)
            window.assert_not_called()

    def test_all_lab_inputs_stay_local(self):
        with patch.object(guest, "window") as window, patch.dict("sys.modules") as modules:
            from types import SimpleNamespace
            modules["engine"] = SimpleNamespace(lab=lambda args: args)
            for name in ["ceberus", "cerberus"]:
                for args in [[], ["discover"], ["run", "n=60"], ["test", "delta=1", "period=2"]]:
                    self.assertEqual(guest.main(name, args), args)
                    self.assertEqual(guest.main("cove", [name, *args]), args)
            window.assert_not_called()

    def test_connection_and_throttle(self):
        self.assertEqual(self.exercise(b"?\n"), ([], b"1"))
        calls, reply = self.exercise(b"C\nO\n?\n")
        self.assertEqual(len(calls), 1)
        self.assertEqual(reply, b"101")
        with redirect_stdout(StringIO()):
            self.assertEqual(guest.main("cove", ["--help"]), 0)


if __name__ == "__main__":
    unittest.main()
