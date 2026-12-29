import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout } from "node:timers/promises";
import { afterEach, beforeEach, expect, it } from "vitest";
import { expectedOutputs } from "../src/compiler/compile.js";
import * as commands from "../src/adapters/cmd.js";
import { runExamples } from "../src/compiler/examples.js";
import { loadRecords } from "../src/records/load.js";
import { skillPath } from "../src/compiler/skills.js";
import { guardrailTampering, ruleSets } from "../src/runner/tamper-lock.js";
import { LOCK_PATH, readLock } from "../src/compiler/lock.js";
import { withVerdict } from "./verdict.js";

const warden = resolve(import.meta.dirname, "..");
const gate = join(warden, "packs/review/gate.js");
const cli = join(warden, "dist/src/cli/main.js");
const green = "import test from 'node:test'; test('a', () => {});\n";
const regression = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { v } from '../lib.mjs';",
  "test('a', () => assert.equal(v, 2));",
  "",
].join("\n");

const settings = { tests: ["test/**/*.test.mjs"], test: "node --test --test-isolation=none" };
let root: string;

const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8" });
const put = (file: string, content: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
};
const env = (base = "main", overrides = {}) => ({ ...process.env, WARDEN_BASE: base, WARDEN_SETTINGS: JSON.stringify({ ...settings, ...overrides }) });
const run = (base = "main", overrides = {}) => spawnSync(process.execPath, [gate], { cwd: root, encoding: "utf8", env: env(base, overrides) });
const change = (path = "test/a.test.mjs") => {
  put("lib.mjs", "export const v = 2;\n");
  put(path, regression);
};
const worktrees = () => git("worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree "));
const refusal = (result: ReturnType<typeof run>, code: number, action: string) => {
  expect(result.status, result.stderr).toBe(code);
  expect(result.stderr.match(/Next action:/g)).toHaveLength(1);
  expect(result.stderr).toContain(action);
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "warden-review-project-")));
  git("init", "-q", "-b", "main");
  put(".gitignore", "node_modules/\n");
  put("lib.mjs", "export const v = 1;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function configure(runner = settings) {
  put(".warden/config.yaml", [
    "warden: 0.1.0", "project: review-test", "base: main", "packs:",
    `  - { id: review, paths: ["**/*"], settings: ${JSON.stringify(runner)} }`,
    "tierBudgetMs: { edit: 1000, commit: 2000, boundary: 120000 }", "loopBreakerRepeats: 3", "",
  ].join("\n"));
  const set = await loadRecords(root, warden);
  const { files, lock } = await expectedOutputs(set, root, warden);
  put(LOCK_PATH, `${JSON.stringify(lock, null, 2)}\n`);
  for (const [path, content] of Object.entries(files)) put(path, content);
  git("add", "-A");
  git("commit", "-qm", "configure review");
  return set;
}

it("keeps simultaneous candidate and base temp files from creating a false regression", async () => {
  const { base } = await groupedFixture(true);
  const sync = mkdtempSync(join(process.env.WARDEN_HOME!, "rendezvous-"));
  put("test/large.test.mjs", vitestSource(`
    import { existsSync, writeFileSync, rmSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join, basename } from "node:path";
    import { setTimeout as delay } from "node:timers/promises";
    const sync = ${JSON.stringify(sync)};
    const file = join(tmpdir(), basename(sync));
    async function waitFor(name) {
      for (let i = 0; i < 200; i++) {
        if (existsSync(join(sync, name))) return;
        await delay(10);
      }
      throw new Error("snapshots did not overlap");
    }
    it("starts with an independent temporary directory", async () => {
      if (v === 1) await waitFor("ready");
      try {
        expect(existsSync(file)).toBe(false);
        writeFileSync(file, "held", { flag: "wx" });
        expect(process.env.TMP).toBe(tmpdir());
        expect(process.env.TEMP).toBe(tmpdir());
        if (v === 2) {
          writeFileSync(join(sync, "ready"), "");
          await waitFor("checked");
        }
      } finally {
        if (v === 1) writeFileSync(join(sync, "checked"), "");
        else rmSync(file, { force: true });
      }
    });
  `));
  const result = verifyCommit(base);
  expect(result.outcome).toBe("failed");
  expect(result.checks.candidate.outcome).toBe("passed");
  expect(result.checks.base.detail).toBe("new test file passes on the base: test/large.test.mjs");
});

it("refuses a symlink in place of the private review scratch directory", () => {
  change();
  const temp = join(root, "tmp");
  mkdirSync(temp);
  symlinkSync(root, join(temp, `warden-review-${process.getuid?.() ?? "local"}`), "dir");
  const result = spawnSync(process.execPath, [gate], {
    cwd: root, encoding: "utf8", env: { ...env(), TMPDIR: temp, TMP: temp, TEMP: temp },
  });
  expect(result.status, result.stderr).toBe(2);
  expect(result.stderr).toContain("review scratch directory must be private");
  expect(worktrees()).toEqual([`worktree ${root}`]);
});

it("emits the generated review skill and passes the boundary gate through the CLI", async () => {
  const set = await configure();
  expect(await runExamples(set)).toEqual([]);
  const skill = readFileSync(join(root, skillPath("change-review")), "utf8");
  for (const step of ["warden check --rule review-gate", "warden review brief", "warden review triage"]) expect(skill).toContain(step);
  change();
  const check = (status?: string) => withVerdict(["check"], spawnSync(process.execPath, [cli, "check", "--rule", "review-gate", "--tier", "boundary", "--base", "main"], {
    cwd: root, encoding: "utf8", env: { ...process.env, WARDEN_TEST_EXIT: status },
  }));
  put("test/ops.test.mjs", `if (process.env.WARDEN_TEST_EXIT) process.exit(Number(process.env.WARDEN_TEST_EXIT));\n${regression}`);
  const operational = check("2");
  expect(operational.status, operational.stdout + operational.stderr).toBe(2);
  expect(operational.stdout + operational.stderr).toContain("a test failure must exit 1");
  const pass = check();
  expect(pass.status, pass.stdout + pass.stderr).toBe(0);
});

it("records only selected changed tests and catches a failing omitted test on a full check", async () => {
  await configure();
  change("test/a[1].test.mjs");
  change("test/second.test.mjs");
  put("test/omitted.test.mjs", "import assert from 'node:assert/strict'; assert.fail('outside scope');");
  const check = (...paths: string[]) => withVerdict(["check"], spawnSync(process.execPath, [cli, "check", "--rule", "review-gate", "--tier", "boundary", "--base", "main", ...paths], {
    cwd: root, encoding: "utf8", env: { ...process.env, WARDEN_CHECK_PATHS: '["test/second.test.mjs"]' },
  }));
  const selected = check("test/a[1].test.mjs", "test/second.test.mjs");
  expect(selected.status, selected.stdout + selected.stderr).toBe(0);
  const receipts = readFileSync(join(process.env.WARDEN_HOME!, "evidence/review-test.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(receipts.filter((row) => row.guardrail === "run").at(-1)).toMatchObject({ scope: "partial", files: 2 });
  const full = check();
  expect(full.status, full.stdout + full.stderr).toBe(1);
  expect(full.stdout + full.stderr).toContain("omitted.test.mjs");
  const sources = check("lib.mjs", "test/second.test.mjs");
  expect(sources.status).toBe(1);
  expect(sources.stdout + sources.stderr).toContain("every selected path");
});

it("requires both bundled review rules to preserve the old locked policy", async () => {
  const set = await configure();
  const lock = readLock(root);
  const candidate = lock.guardrails["review-candidate-tests"]!;
  const base = lock.guardrails["review-regression-witness"]!;
  const legacy = { ...candidate, implementation: 'cmd:exec node "$WARDEN_PACK_DIR/gate.js"', version: 4 };
  const before = { ...lock, guardrails: { "review-gate": legacy } };
  const checks = (guardrails = lock.guardrails, bundle = warden) =>
    guardrailTampering({ root, before, lock: { ...lock, guardrails } }, ruleSets(set, bundle, before));
  const removal = [{ file: LOCK_PATH, detail: "loosened", guardrail: "review-gate" }];
  expect(checks()).toEqual([]);
  expect(checks({ "review-candidate-tests": candidate })).toEqual(removal);
  expect(checks({ "review-regression-witness": base })).toEqual(removal);
  expect(checks({ ...lock.guardrails, "review-regression-witness": { ...base, paths: [], budgetMs: base.budgetMs + 1 } })).toEqual(removal);
  expect(checks(lock.guardrails, root)).toEqual(removal);
});

const candidateRule = "review-candidate-tests";
const witnessRule = "review-regression-witness";

it.each([
  { rule: "review-gate", expression: "v === 2", visits: "21", failing: [] },
  { rule: "review-gate", expression: "true", visits: "21", failing: [witnessRule] },
  { rule: "review-gate", expression: "false", visits: "21", failing: [candidateRule] },
  { rule: "review-gate", expression: "v === 1", visits: "21", failing: [candidateRule, witnessRule] },
  { rule: candidateRule, expression: "v === 2", visits: "2", failing: [] },
  { rule: witnessRule, expression: "v === 2", visits: "1", failing: [] },
])("runs each requested snapshot once for $rule with assertion $expression", async ({ rule, expression, visits, failing }) => {
  await configure();
  change();
  const marker = join(process.env.WARDEN_HOME!, `snapshots-${root.split("/").at(-1)}`);
  writeFileSync(marker, "");
  put("test/a.test.mjs", [
    "import test from 'node:test'; import assert from 'node:assert/strict';",
    "import { appendFileSync } from 'node:fs'; import { v } from '../lib.mjs';",
    `test('behavior', () => { appendFileSync(${JSON.stringify(marker)}, String(v)); assert.ok(${expression}); });`,
  ].join("\n"));
  const run = spawnSync(process.execPath, [cli, "check", "--rule", rule, "--tier", "boundary", "--base", "main", "--format", "json"], { cwd: root, encoding: "utf8" });
  expect(run.status, run.stderr).toBe(0);
  expect(readFileSync(marker, "utf8")).toBe(visits);
  const result = JSON.parse(run.stdout);
  expect(result.failures.map((failure: { guardrail: string }) => failure.guardrail)).toEqual(failing);
});

const vitestSource = (body: string) => `import { it, expect, beforeAll } from 'vitest'; import { v } from '../lib.mjs';\n${body}\n`;
const witness = vitestSource('it("detects the change", () => expect(v).toBe(2));');

async function exhaustiveFixture() {
  put(".gitignore", "node_modules\n");
  symlinkSync(join(warden, "node_modules"), join(root, "node_modules"), "dir");
  put("test/known.test.mjs", vitestSource('it("reads the value", () => expect(v).toBeGreaterThan(0));'));
  const runner = { ...settings, test: `node "${join(warden, "node_modules/vitest/vitest.mjs")}" run --maxWorkers=1`, vitestResults: true };
  await configure(runner);
  const base = git("rev-parse", "HEAD").trim();
  change("test/added.test.mjs");
  put("test/added.test.mjs", witness);
  put("test/known.test.mjs", vitestSource('it("still reads the value", () => expect(v).toBeGreaterThan(0));'));
  return base;
}

function verifyCommit(base: string) {
  git("add", "-A");
  git("commit", "-qm", "candidate");
  const r = spawnSync(process.execPath, [cli, "review", "verify", "--base", base], { cwd: root, encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout);
}

it("verifies the complete committed manifest and the new file on the base", async () => {
  const base = await exhaustiveFixture();
  const result = verifyCommit(base);
  expect(result).toMatchObject({ outcome: "passed", head: git("rev-parse", "HEAD").trim(), base, budgetMs: 120000,
    added: ["test/added.test.mjs"], files: ["test/added.test.mjs", "test/known.test.mjs"],
    scopes: [{ phase: "candidate-test", file: "test/added.test.mjs", outcome: "passed" },
      { phase: "candidate-test", file: "test/known.test.mjs", outcome: "passed" },
      { phase: "base-test", file: "test/added.test.mjs", outcome: "assertion-failed" }] });
  expect(worktrees()).toEqual([`worktree ${root}`]);
  const { completeReport } = await import(pathToFileURL(join(warden, "packs/review/receipt.js")).href);
  const expected = { base, head: result.head, budgetMs: result.budgetMs, files: result.files, added: result.added };
  expect(completeReport(result, expected)).toBe(true);
  expect(completeReport(result, { ...expected, head: base })).toBe(false);
  expect(completeReport(result, { ...expected, base: result.head })).toBe(false);
  expect(completeReport(result, { ...expected, files: result.files.slice(1) })).toBe(false);
  expect(completeReport({ ...result, scopes: result.scopes.slice(1) }, expected)).toBe(false);
  expect(completeReport({ ...result, scopes: result.scopes.slice(0, -1) }, expected)).toBe(false);
});

it("reports a failing candidate file after a different file passes", async () => {
  const base = await exhaustiveFixture();
  put("test/known.test.mjs", vitestSource('it("fails on the candidate", () => expect(v).toBe(3));'));
  const result = verifyCommit(base);
  expect(result).toMatchObject({ outcome: "failed", detail: "candidate assertion failed in test/known.test.mjs" });
  expect(result.checks.base.outcome).toBe("passed");
  expect(result.scopes).toContainEqual(expect.objectContaining({ phase: "candidate-test", file: "test/known.test.mjs", outcome: "assertion-failed" }));
});

it("reports a base setup failure as incomplete", async () => {
  const base = await exhaustiveFixture();
  put("test/added.test.mjs", vitestSource('beforeAll(() => expect(v).toBe(2)); it("runs the test", () => expect(v).toBeGreaterThan(0));'));
  const result = verifyCommit(base);
  expect(result).toMatchObject({ outcome: "incomplete" });
  expect(result.scopes.at(-1)).toMatchObject({ phase: "base-test", file: "test/added.test.mjs", outcome: "incomplete" });
});

it("requires one real base witness when only existing files changed", async () => {
  const base = await exhaustiveFixture();
  rmSync(join(root, "test/added.test.mjs"));
  put("test/known.test.mjs", witness);
  const result = verifyCommit(base);
  expect(result).toMatchObject({ outcome: "passed", added: [], files: ["test/known.test.mjs"],
    scopes: [{ phase: "candidate-test", outcome: "passed" }, { phase: "base-test", outcome: "assertion-failed" }] });
});

it("refuses a new test that remains green beside a verified regression", async () => {
  const base = await exhaustiveFixture();
  put("test/other.test.mjs", vitestSource('it("always passes", () => expect(v).toBeGreaterThan(0));'));
  const result = verifyCommit(base);
  expect(result).toMatchObject({ outcome: "failed", detail: "new test file passes on the base: test/other.test.mjs" });
});

it("identifies a timed-out file and terminates its runner's subprocesses", async () => {
  const base = git("rev-parse", "HEAD").trim();
  const marker = join(process.env.WARDEN_HOME!, "deadline-descendant");
  put("test/slow.test.mjs", green);
  put("slow.mjs", [
    'import { spawn } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    `writeFileSync(${JSON.stringify(marker + ".started")}, "started");`,
    `spawn(process.execPath, ["--input-type=module", "-e", ${JSON.stringify('import { writeFileSync } from "node:fs"; setTimeout(() => writeFileSync(' + JSON.stringify(marker) + ', "survived"), 800)')}], { stdio: "inherit" });`,
  ].join("\n"));
  git("add", "-A");
  git("commit", "-qm", "slow candidate");
  const { verify } = await import(pathToFileURL(join(warden, "packs/review/verify.js")).href);
  const result = await verify({ project: root, head: git("rev-parse", "HEAD").trim(), base, budgetMs: 350, spawnBudgeted: commands.spawnBudgeted,
    settings: { ...settings, test: "node slow.mjs", vitestResults: true } });
  expect(result).toMatchObject({ outcome: "incomplete", timedOut: true, files: ["test/slow.test.mjs"],
    scopes: [{ phase: "candidate-test", file: "test/slow.test.mjs", outcome: "incomplete", timedOut: true, detail: "exceeded the 350 ms deadline" },
      { phase: "base-test", file: "test/slow.test.mjs", outcome: "incomplete" }] });
  expect(existsSync(marker + ".started")).toBe(true);
  await setTimeout(850);
  expect(existsSync(marker)).toBe(false);
  expect(worktrees()).toEqual([`worktree ${root}`]);
});

async function cacheFixture() {
  put(".gitignore", "node_modules\n");
  symlinkSync(join(warden, "node_modules"), join(root, "node_modules"), "dir");
  await configure({ ...settings, test: "npx vitest run --maxWorkers=2" });
  const base = git("rev-parse", "HEAD").trim();
  const marker = join(process.env.WARDEN_HOME!, `runs-${root.split("/").at(-1)}`);
  change();
  put("test/a.test.mjs", `import { appendFileSync } from "node:fs";\n${vitestSource(`it("detects the change", () => { appendFileSync(${JSON.stringify(marker)}, "ran\\n"); expect(v).toBe(2); });`)}`);
  const result = verifyCommit(base);
  expect(result.outcome, result.detail).toBe("passed");
  const runs = () => readFileSync(marker, "utf8").trim().split("\n").length;
  const check = () => withVerdict(["check"], spawnSync(process.execPath, [cli, "check", "--rule", "review-gate", "--tier", "boundary", "--base", base], {
    cwd: root, encoding: "utf8",
  }));
  const dir = join(process.env.WARDEN_HOME!, "cache/review-verification");
  const target = readdirSync(dir).find((file) => file.endsWith(".json") && JSON.parse(readFileSync(join(dir, file), "utf8")).report.head === result.head)!;
  return { base, dir, check, runs, result, receipt: join(dir, target) };
}

it("reuses complete local evidence on a clean candidate and reruns a dirty one", async () => {
  const fixture = await cacheFixture();
  expect(fixture.runs()).toBe(2);
  const clean = fixture.check();
  expect(clean.status, clean.stdout + clean.stderr).toBe(0);
  expect(fixture.runs()).toBe(2);
  put("lib.mjs", "export const v = 3;\n");
  expect(fixture.check().status).toBe(1);
  expect(fixture.runs()).toBe(4);
});

it.each(["missing", "altered"])("runs the ordinary gate when exhaustive evidence is %s", async (state) => {
  const fixture = await cacheFixture();
  if (state === "missing") rmSync(fixture.receipt);
  else {
    const saved = JSON.parse(readFileSync(fixture.receipt, "utf8"));
    saved.report.scopes.pop();
    writeFileSync(fixture.receipt, JSON.stringify(saved));
  }
  const result = fixture.check();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(fixture.runs()).toBe(4);
});

async function groupedFixture(useDefaults = false) {
  put(".gitignore", "node_modules\n");
  put("vitest.config.mjs", [
    'if (process.env.VITEST !== "true" || process.env.TEST !== "true" || process.env.NODE_ENV !== "test") throw new Error("missing Vitest CLI environment");',
    "export default {};",
  ].join("\n"));
  symlinkSync(join(warden, "node_modules"), join(root, "node_modules"), "dir");
  const exhaustive = { fromFiles: 8, caseFiles: ["test/large.test.mjs"], casesPerGroup: 2 };
  const runner = { ...settings, test: "npx vitest run --maxWorkers=2", ...(useDefaults ? {} : { exhaustive }) };
  await configure(runner);
  const base = git("rev-parse", "HEAD").trim();
  git("switch", "-qc", "candidate");
  put("lib.mjs", "export const v = 2;\n");
  const additional = useDefaults ? 32 : 2;
  put("test/large.test.mjs", vitestSource(`it("change [case]", () => expect(v).toBe(2)); it.each(Array.from({ length: ${additional} }, (_, i) => i))("same display name", () => expect(v).toBeGreaterThan(0));`));
  const check = (...paths: string[]) => {
    const env = { ...process.env, VITEST: undefined, TEST: undefined, NODE_ENV: undefined };
    const r = withVerdict(["check"], spawnSync(process.execPath, [cli, "check", "--tier", "boundary", "--base", "main", ...paths], { cwd: root, encoding: "utf8", env }));
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const events = readFileSync(join(process.env.WARDEN_HOME!, "evidence/review-test.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    return { review: events.filter((e) => e.guardrail === "review-candidate-tests" && e.kind === "cost").at(-1).review,
      run: events.filter((e) => e.guardrail === "run" && e.kind === "cost").at(-1) };
  };
  return { base, check, runner };
}

it("automatically verifies default case groups on a cold check and reuses complete local evidence", async () => {
  const { check, runner } = await groupedFixture(true);
  git("add", "-A");
  git("commit", "-qm", "grouped candidate");
  const first = check();
  const report = first.review;
  expect(first.run.scope).toBe("full");
  expect(report.outcome).toBe("passed");
  const [inventory, a, middle, b] = report.scopes;
  expect(inventory.phase).toBe("candidate-collection");
  expect(inventory.cases).toHaveLength(33);
  expect(a.cases).toHaveLength(16);
  expect(middle.cases).toHaveLength(16);
  expect(b.cases).toHaveLength(1);
  expect(a.phase).toBe("candidate-case-group");
  expect(middle.phase).toBe("candidate-case-group");
  expect(b.phase).toBe("candidate-case-group");
  expect([...a.cases, ...middle.cases, ...b.cases]).toEqual(inventory.cases);
  expect(check().review.reused).toBe(true);
  const { completeReport } = await import(pathToFileURL(join(warden, "packs/review/receipt.js")).href);
  const expected = { project: root, base: report.base, head: report.head, budgetMs: report.budgetMs, files: report.files, added: report.added, settings: runner };
  const changed = (row: object) => ({ ...report, scopes: [inventory, a, middle, row, ...report.scopes.slice(4)] });
  expect(completeReport(changed({ ...b, cases: a.cases }), expected)).toBe(false);
  expect(completeReport(changed({ ...b, cases: [] }), expected)).toBe(false);
  expect(completeReport(changed({ ...b, cases: [["other-project", "stale", "last [case]"]] }), expected)).toBe(false);
});

it.each([true, false])("records mixed base failures with a direct assertion witness present: %s", async (witnessed) => {
  const { base } = await groupedFixture();
  put("test/large.test.mjs", [
    'import { beforeEach } from "vitest";',
    vitestSource([
      'beforeEach(({ task }) => { if (v === 1 && task.name.startsWith("setup")) throw new Error("old setup"); });',
      'it("setup one", () => expect(v).toBeGreaterThan(0));',
      'it("steady", () => expect(v).toBeGreaterThan(0));',
      'it("setup two", () => expect(v).toBeGreaterThan(0));',
      witnessed ? 'it("behavior", () => expect(v).toBe(2));' : 'it("behavior", () => expect(v).toBeGreaterThan(0));',
    ].join("\n")),
  ].join("\n"));
  const result = verifyCommit(base);
  expect(result.outcome, result.detail).toBe(witnessed ? "passed" : "incomplete");
  const groups = result.scopes.filter((row: { phase: string }) => row.phase === "base-case-group");
  expect(groups).toHaveLength(2);
  expect(groups[0]).toMatchObject({ outcome: "inconclusive", assertions: [], errors: [{ message: "old setup" }] });
  expect(groups[1].errors).toMatchObject([{ message: "old setup" }]);
  expect(groups[1].errors[0].case[2]).toBe("setup two");
  expect(groups[1].assertions.map((entry: string[]) => entry[2])).toEqual(witnessed ? ["behavior"] : []);
});

it("checks a selected untracked grouped file without covering an omitted regression", async () => {
  const { check } = await groupedFixture();
  put("test/omitted.test.mjs", vitestSource('it("fails", () => expect(v).toBe(3));'));
  git("add", "lib.mjs");
  const index = git("diff", "--cached");
  const dirty = check("test/large.test.mjs");
  expect(dirty.run.scope).toBe("partial");
  expect(dirty.review).toMatchObject({ outcome: "passed", files: ["test/large.test.mjs"], paths: ["test/large.test.mjs"] });
  expect(dirty.review.reused).toBeUndefined();
  expect(dirty.review.workingTree).toMatch(/^[a-f0-9]{40}$/);
  expect(dirty.review.indexTree).not.toBe(dirty.review.workingTree);
  expect(git("diff", "--cached")).toBe(index);
  expect(git("ls-files", "--others", "--exclude-standard")).toContain("test/omitted.test.mjs");
});

it("withholds a dirty verification result if an input changes while the isolated tests run", async () => {
  const { base, runner } = await groupedFixture();
  const source = join(root, "lib.mjs");
  put("test/large.test.mjs", `import { writeFileSync } from "node:fs";\n${vitestSource(`it("detects the change", () => {writeFileSync(${JSON.stringify(source)}, "export const v = 9;"); expect(v).toBe(2);});`)}`);
  const { verifyOrReuse } = await import(pathToFileURL(join(warden, "packs/review/verify.js")).href);
  const report = await verifyOrReuse({ project: root, head: base, base, settings: runner, budgetMs: 120000, spawnBudgeted: commands.spawnBudgeted });
  expect(report.outcome).toBe("incomplete");
  expect(report.detail).toMatch(/changed during verification/);
  expect(readFileSync(source, "utf8")).toContain("v = 9");
});

it("refuses passing tests on the base until a regression test replaces them", () => {
  put("test/a.test.mjs", green);
  refusal(run(), 1, "so a test fails on main");
  change();
  expect(run().status).toBe(0);
});

it("refuses a new test file that passes on the base beside one that fails there", () => {
  change();
  put("test/b.test.mjs", green);
  refusal(run(), 1, "change test/b.test.mjs so each fails on main");
  git("add", "test/b.test.mjs");
  refusal(run(), 1, "change test/b.test.mjs so each fails on main");
  put("test/b.test.mjs", regression);
  expect(run().status).toBe(0);
});

it("reports an operational exit on the base and accepts an ordinary regression failure", () => {
  change();
  put("status.mjs", "import { v } from './lib.mjs'; process.exit(v === 2 ? 0 : 2);");
  git("add", "status.mjs");
  git("commit", "-qm", "add test command");
  refusal(run("main", { test: "node status.mjs" }), 2, "the test command on the base exited 2");
  expect(run().status).toBe(0);
});

it("does not carry first-run state from the change into the base", () => {
  put("test/first-run.test.mjs", [
    "import { writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "writeFileSync(join(process.env.HOME, 'first-run'), '', { flag: 'wx' });",
  ].join("\n"));
  refusal(run(), 1, "so a test fails on main");
});

it("refuses an empty change until a regression test is added", () => {
  refusal(run(), 1, "add a test under test/**/*.test.mjs");
  change();
  expect(run().status).toBe(0);
});

it("refuses tests that fail on the change until the change passes", () => {
  put("test/a.test.mjs", regression);
  refusal(run(), 1, "fix the failing tests");
  change();
  expect(run().status).toBe(0);
});

it("refuses stale generated output until the rebuild is staged", () => {
  put("build.mjs", "import { writeFileSync } from 'node:fs'; import { v } from './lib.mjs'; writeFileSync('out', String(v));");
  put("out", "1");
  git("add", "-A");
  git("commit", "-qm", "add build");
  change();
  const opts = { build: { command: "node build.mjs", output: "out" } };
  refusal(run("main", opts), 1, "git add -- out");
  git("add", "--", "out");
  const rebuilt = run("main", opts);
  expect(rebuilt.status, rebuilt.stderr).toBe(0);
});

it("builds the unchanged base before overlaying source tests and reuses only successful builds", () => {
  put("build.mjs", "import { existsSync } from 'node:fs'; if (process.env.WARDEN_REVIEW_BUILT_ROOT || existsSync('test/a.test.mjs') && !existsSync('new.mjs')) process.exit(1);");
  git("add", "build.mjs");
  git("commit", "-qm", "build validates current sources");
  change();
  put("new.mjs", "");
  put("test/a.test.mjs", `import { cwd } from 'node:process'; if (process.env.WARDEN_REVIEW_BUILT_ROOT !== cwd()) process.exit(2);\n${regression}`);
  const build = { command: "node build.mjs", output: "dist", beforeTestOverlay: true };
  const result = run("main", { build });
  expect(result.status, result.stderr).toBe(0);
});

it("refuses a missing base, then passes with a valid ref", () => {
  change();
  refusal(run("missing"), 2, "git fetch origin missing");
  expect(run().status).toBe(0);
});

it("passes file names as arguments and preserves the project and dependencies", () => {
  change("test/a file's.test.mjs");
  put("node_modules/keep", "present");
  const before = git("status", "--porcelain");
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(git("status", "--porcelain")).toBe(before);
  expect(worktrees()).toEqual([`worktree ${root}`]);
  expect(readFileSync(join(root, "node_modules/keep"), "utf8")).toBe("present");
});

it.each(["change", "base"])("removes scratch abandoned during %s tests", async (snapshot) => {
  change();
  put("hold.mjs", "import { existsSync, writeFileSync } from 'node:fs'; if (existsSync('hold.mjs') === (process.env.WARDEN_TEST_SNAPSHOT === 'change')) { writeFileSync(process.env.WARDEN_TEST_READY, process.env.HOME); setInterval(() => {}, 1000); }");
  const hold = join(root, "hold.mjs");
  const ready = join(root, "ready");
  const child = spawn(process.execPath, [gate], {
    cwd: root, detached: true, stdio: "ignore",
    env: { ...env("main", { test: `node '${hold}'` }), WARDEN_TEST_READY: ready, WARDEN_TEST_SNAPSHOT: snapshot },
  });
  const exited = once(child, "close");
  let scratch: string | undefined;
  try {
    for (let i = 0; i < 100 && !existsSync(ready) && child.exitCode === null; i++) await setTimeout(20);
    expect(existsSync(ready)).toBe(true);
    scratch = dirname(readFileSync(ready, "utf8"));
    expect(dirname(scratch)).toBe(join(realpathSync(tmpdir()), `warden-review-${process.getuid?.() ?? "local"}`));
    expect(worktrees()).toHaveLength(snapshot === "base" ? 2 : 1);
  } finally {
    if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid!, "SIGKILL");
    await exited;
    const launch = async () => {
      const rerun = spawn(process.execPath, [gate], { cwd: root, stdio: ["ignore", "ignore", "pipe"], env: env() });
      let error = "";
      rerun.stderr.on("data", (chunk) => { error += chunk; });
      const [status] = await once(rerun, "close");
      expect(status, error).toBe(0);
    };
    await Promise.all([launch(), launch()]);
  }
  expect(worktrees()).toEqual([`worktree ${root}`]);
  expect(existsSync(scratch!)).toBe(false);
});

it("verifies clean main against its first parent and refuses a following untested commit", async () => {
  const base = await exhaustiveFixture();
  const report = verifyCommit("main");
  expect(report).toMatchObject({ outcome: "passed", base, head: git("rev-parse", "HEAD").trim() });
  put("other.mjs", "export const other = true;\n");
  const missing = verifyCommit("main");
  expect(missing).toMatchObject({ outcome: "failed", base: report.head, detail: "no changed test files" });
}, 60000);
