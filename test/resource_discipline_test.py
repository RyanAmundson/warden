import runpy
import unittest
from pathlib import Path

module = runpy.run_path(str(Path(__file__).resolve().parents[1] / "bin/warden-resources.py"))
classify, location, findings = (module[k] for k in ("classify", "location", "findings"))


def row(pid, root="/repo", tool="TypeScript", target="tsconfig.json", missing=False):
    return dict(project="app", root=root, tool=tool, target=target, owner="unknown", pid=pid, mib=1200, missing=missing)


class ResourceTest(unittest.TestCase):
    def test_scope(self):
        def check(*args):
            return classify("node", ["node", "/a/.bin/tsc", *args], "/repo", "/repo")
        self.assertEqual(check("--noEmit"), ("TypeScript", "tsconfig.json"))
        self.assertEqual(check("-p", "./tsconfig.electron-check.json")[1], "tsconfig.electron-check.json")
        self.assertIsNone(check("--project=node_modules/.cache/check-plugin-x/tsconfig.json"))
        self.assertIsNone(check("foo.ts"))
        self.assertIsNone(classify("node", ["node", "other", "tsc"], "/repo", "/repo"))

    def test_worktree(self):
        roots = {"/repo": "app"}
        self.assertEqual(location("/repo/.claude/worktrees/a/src", roots), ("app", "/repo/.claude/worktrees/a"))
        self.assertIsNone(location("/repo-stable", roots))

    def test_overlap(self):
        alerts = findings([row(1), row(2), row(3, "/other", target="tsconfig.other.json")], "normal")
        self.assertEqual(len(alerts), 5)
        self.assertEqual(alerts[-2]["pids"], [1, 2])
        self.assertEqual(alerts[-1]["pids"], [1, 2, 3])
        self.assertEqual(len(findings([row(1), row(2, target="tsconfig.x.json")], "normal")), 2)

    def test_apps(self):
        args = ["Electron", "--use-mock-keychain"]
        self.assertIsNone(classify("Electron", args + ["--type=renderer"], "/repo", "/repo"))
        self.assertIsNone(classify("Electron", ["Electron"], "/repo", "/repo"))
        app = classify("Electron", args, "/repo", "/repo")
        self.assertEqual(findings([row(i, "/repo", *app) for i in (1, 2)], "normal")[0]["detail"], "Parallel test apps")

    def test_cost_and_missing(self):
        tool = classify("node", ["node", "storybook", "dev", "--token=private"], "/repo", "/repo")
        rows = [row(1, "/repo", *tool, missing=True), row(2, "/other", *tool)]
        alerts = findings(rows, "warning")
        self.assertEqual(alerts[0]["detail"], "Missing working directory")
        self.assertIn("2400 MiB", alerts[-1]["file"])
        self.assertNotIn("private", str(alerts))
        self.assertEqual(findings([], "critical"), [])


if __name__ == "__main__":
    unittest.main()
