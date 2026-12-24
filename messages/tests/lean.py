"""Integration tests for the installed Mac toolchain and the local Lean helper."""
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[1] / "lean"


def check(*args):
    return subprocess.run([ROOT / "cluster-lean", *args], text=True, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, timeout=200)


class LeanCheck(unittest.TestCase):
    def test_cerberus(self):
        result = check(ROOT / "Cerberus60.lean")
        self.assertEqual(result.returncode, 0, result.stdout)
        for name in ("unreachable_iff_odd", "unreachable_count"):
            self.assertIn(f"'Cerberus60.{name}' depends on axioms", result.stdout)
        self.assertNotIn("sorryAx", result.stdout)

    def test_source_directory_cannot_choose_toolchain(self):
        with TemporaryDirectory(prefix="Lean checks ") as directory:
            folder = Path(directory)
            (folder / "lean-toolchain").write_text("invalid-toolchain")
            source = folder / "Test.lean"
            source.write_text("example : True := by trivial\n")
            result = check(source)
            self.assertEqual(result.returncode, 0, result.stdout)
            for proof in ("by rfl", "by sorry"):
                with self.subTest(proof=proof):
                    source.write_text(f"theorem wrong : 1 = 2 := {proof}\n")
                    result = check(source)
                    self.assertNotEqual(result.returncode, 0, result.stdout)
                    self.assertIn("Lean check failed", result.stdout)
                    self.assertNotIn("Lean compiled", result.stdout)

    def test_reject_options_and_non_sources(self):
        for args in ([], ["--run"], ["--version", "--run"], [__file__], [ROOT]):
            self.assertNotEqual(check(*args).returncode, 0)


if __name__ == "__main__":
    unittest.main()
