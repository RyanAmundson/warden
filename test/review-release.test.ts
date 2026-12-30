import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawnBudgeted } from "../src/adapters/cmd.js";

vi.setConfig({ testTimeout: 60_000 });

const pack = resolve(import.meta.dirname, "../packs/review");
const settings = { tests: ["test/**/*.test.mjs"], test: "node --test --test-isolation=none" };
let root: string;

const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8" }).trim();
const put = (file: string, content: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
};
const commit = () => {
  git("add", "-A");
  git("commit", "-qm", "change", "--allow-empty");
};
const manifest = (version: string, extra = {}) => `${JSON.stringify({ name: "demo", version, ...extra }, null, 2)}\n`;
const release = (version: string) => {
  put("package.json", manifest(version));
  put("plugin/plugin.json", manifest(version));
  put("README.md", `Install demo#v${version}.\nMore text.\n`);
};
const gate = (side: string) => spawnSync(process.execPath, [join(pack, "gate.js"), side], { cwd: root, encoding: "utf8", env: { ...process.env, WARDEN_BASE: "HEAD^", WARDEN_SETTINGS: JSON.stringify(settings) } });
const verify = async () => {
  const { verifyOrReuse } = await import(join(pack, "verify.js"));
  return verifyOrReuse({ project: root, base: git("rev-parse", "HEAD^"), head: git("rev-parse", "HEAD"), settings, budgetMs: 30_000, spawnBudgeted, commandResults: true });
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "warden-release-only-")));
  git("init", "-q", "-b", "main");
  release("1.2.3");
  put("lib.mjs", 'export const version = "1.2.3";\n');
  put(".warden/lock.json", "{}\n");
  commit();
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each([
  ["a version move", () => release("1.2.4")],
  ["generated files", () => { put(".warden/lock.json", '{"a":1}\n'); put(".warden/generated/skills/a.md", "a\n"); }],
  ["a version move with generated files", () => { release("1.2.4"); put(".warden/lock.json", '{"a":1}\n'); }],
  ["no files", () => {}],
  ["code beside the version", () => { release("1.2.4"); put("lib.mjs", 'export const version = "1.2.3";\nexport const b = 1;\n'); }],
  ["the version inside code", () => { release("1.2.4"); put("lib.mjs", 'export const version = "1.2.4";\n'); }],
  ["code beside generated files", () => { put(".warden/lock.json", '{"a":1}\n'); put("lib.mjs", "export const b = 1;\n"); }],
  ["Warden's own settings", () => put(".warden/config.yaml", "packs: []\n")],
  ["a new dependency", () => { release("1.2.4"); put("package.json", manifest("1.2.4", { dependencies: { a: "1.0.0" } })); }],
  ["a changed script", () => { release("1.2.4"); put("plugin/plugin.json", manifest("1.2.4").replace("demo", "other")); }],
  ["other README text", () => { release("1.2.4"); put("README.md", "Install demo#v1.2.4.\nDifferent text.\n"); }],
  ["README text without a version move", () => put("README.md", "Different text.\nMore text.\n")],
  ["a new file", () => { release("1.2.4"); put("extra.json", '{\n  "version": "1.2.4"\n}\n'); }],
  ["a deleted file", () => { release("1.2.4"); rmSync(join(root, "lib.mjs")); }],
  ["a changed file mode", () => { release("1.2.4"); chmodSync(join(root, "README.md"), 0o755); }],
])("still asks for a test after %s", async (_name, edit) => {
  edit();
  commit();
  expect(await verify()).toMatchObject({ outcome: "failed", detail: "no changed test files" });
  for (const side of ["candidate", "base"]) {
    expect(gate(side)).toMatchObject({ status: 1, stderr: expect.stringContaining("No test file changed") });
  }
});

it("still asks for a test when uncommitted code sits on a release commit", async () => {
  release("1.2.4");
  commit();
  put("lib.mjs", "export const b = 1;\n");
  expect(await verify()).toMatchObject({ outcome: "failed", detail: "no changed test files" });
  expect(gate("candidate").status).toBe(1);
});

it("recognizes the assertion inside a parameterized release test on the previous package", async () => {
  put(".gitignore", "node_modules\n");
  symlinkSync(resolve(import.meta.dirname, "../node_modules"), join(root, "node_modules"));
  release("1.2.4");
  put("test/version.test.mjs", [
    'import { it, expect } from "vitest";',
    'import { readFileSync } from "node:fs";',
    'it.each(["package.json", "plugin/plugin.json"])("release %s", file => {',
    '  expect(JSON.parse(readFileSync(file, "utf8")).version).toBe("1.2.4");',
    '});',
  ].join("\n"));
  commit();
  const { verify } = await import(join(pack, "verify.js"));
  const result = await verify({
    project: root, head: git("rev-parse", "HEAD"), base: git("rev-parse", "HEAD^"),
    settings: { ...settings, test: "npx vitest run --maxWorkers=2" }, budgetMs: 30_000, spawnBudgeted,
  });
  expect(result).toMatchObject({ outcome: "passed", checks: { base: { outcome: "passed" }, candidate: { outcome: "passed" } } });
});
