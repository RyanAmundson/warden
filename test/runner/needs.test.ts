import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runAuditScope, runCheck } from "../../src/cli/check.js";
import { PackSettingsError, packSettings, packSetup, savePackSettings } from "../../src/cli/pack-settings.js";
import * as changed from "../../src/runner/changed.js";
import { compile } from "../../src/compiler/compile.js";
import { loadRecords } from "../../src/records/load.js";
import { missingTools, waitingRules, worktreeWaitingRules } from "../../src/runner/needs.js";
import { readEvidence } from "../../src/runner/evidence.js";
import { findTampering } from "../../src/runner/tamper.js";

const wardenRoot = resolve(import.meta.dirname, "../..");
let root: string;

const write = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
const commit = (): void => {
  git("add", "-A");
  git("commit", "-qm", "change", "--allow-empty");
};
const config = (packs: string): string => `project: needs\nbase: main\npacks:\n  - id: core\n    paths: ["**/*"]\n${packs}tierBudgetMs: { edit: 2000, commit: 10000, boundary: 120000 }\nloopBreakerRepeats: 3\n`;
const waiting = async (): Promise<Record<string, string>> => Object.fromEntries(waitingRules(await loadRecords(root, wardenRoot), root));
const switchOn = async (...ids: string[]): Promise<string[]> => {
  const { revision } = await packSettings(root, "needs", wardenRoot);
  await savePackSettings(root, "needs", wardenRoot, { revision, input: ids.map((id) => ({ id, enabled: true })) });
  return (await loadRecords(root, wardenRoot)).config.packs.map(({ id }) => id);
};
const check = async (format: "json" | "text" = "json", rule?: string, tier = "boundary") => {
  const chunks: string[] = [];
  const write = (chunk: unknown): boolean => chunks.push(String(chunk)) > 0;
  const out = vi.spyOn(process.stdout, "write").mockImplementation(write);
  const err = vi.spyOn(process.stderr, "write").mockImplementation(write);
  try {
    const code = await runCheck({ root, wardenRoot, tier, format, base: "main", paths: undefined, rule, trigger: "manual" } as never);
    return { code, out: chunks.join("") };
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "warden-needs-")));
  vi.stubEnv("WARDEN_HOME", join(root, "../", `${root.split("/").at(-1)}-home`));
  vi.stubEnv("WARDEN_DAEMON", "off");
  git("init", "-qb", "main");
  write("src/a.ts", "export const a = 1;\n");
  write(".warden/config.yaml", config(""));
  commit();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(`${root}-home`, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

const operationRules = ["warden-operation-determinism", "warden-operation-replay", "warden-operation-crash-recovery"];
const operationNeed = "a file that matches **/*.idempotency.{js,mjs,ts}";

it("a rule waits for the file it needs, and starts when the file appears", async () => {
  await switchOn("idempotency");
  expect(await waiting()).toEqual(Object.fromEntries(operationRules.map((id) => [id, operationNeed])));
  write("src/charge.idempotency.mjs", "export default {};\n");
  expect(await waiting()).toEqual({});
});

it("checks setup paths without using the synchronous Git inventory", async () => {
  await switchOn("idempotency");
  const scan = vi.spyOn(changed, "worktreeFiles");
  const setup = () => packSetup({ root, project: "needs", wardenRoot }, "idempotency");
  try {
    expect((await setup()).waiting).toEqual(Object.fromEntries(operationRules.map((id) => [id, operationNeed])));
    write("src/charge.idempotency.mjs", "export default {};\n");
    expect((await setup()).waiting).toEqual({});
    expect(scan).not.toHaveBeenCalled();
  } finally {
    scan.mockRestore();
  }
});

it("a rule whose file is deleted after the merge base still runs", async () => {
  write("src/charge.idempotency.mjs", "export default {};\n");
  commit();
  const base = git("rev-parse", "HEAD").trim();
  await switchOn("idempotency");
  rmSync(join(root, "src/charge.idempotency.mjs"));
  const set = await loadRecords(root, wardenRoot);
  expect(waitingRules(set, root).size).toBe(3);
  expect(waitingRules(set, root, { mergeBase: base }).size).toBe(0);
});

it("runs all SDK checks before the entry point exists", async () => {
  write(".warden/config.yaml", config('  - id: plugin-compliance\n    paths: ["**/*"]\n'));
  const set = await loadRecords(root, wardenRoot);
  const blocked = waitingRules(set, root);
  const ids = set.packs.find((pack) => pack.id === "plugin-compliance")!.practices.flatMap((p) => p.guardrails.map((g) => g.id));
  expect(ids).toHaveLength(18);
  expect(blocked.size).toBe(0);
  expect(await worktreeWaitingRules(set, root, {})).toEqual(blocked);
  write("plugin.ts", "export const plugin = definePlugin({});\n");
  expect(await waiting()).toEqual({});
});

it("a path the project sets is a claim, so its rule runs and reports when the path is missing", async () => {
  write(".warden/config.yaml", config('  - id: plugin-compliance\n    paths: ["**/*"]\n    settings: { plugins: [tool] }\n'));
  expect(await waiting()).toEqual({});
  const list = vi.fn<() => Promise<string[]>>();
  expect(await worktreeWaitingRules(await loadRecords(root, wardenRoot), root, {}, list)).toEqual(new Map());
  expect(list).not.toHaveBeenCalled();
});

it("a rule waits for a setting, a Unit, a TypeScript config, and a tool", async () => {
  const bin = join(root, ".bin");
  mkdirSync(bin);
  symlinkSync(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(), join(bin, "git"));
  vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
  vi.stubEnv("HOME", root);
  vi.stubEnv("WARDEN_TLC_JAR", undefined);
  write("Token.tla", "---- MODULE Token ----\n====\n");
  write(".warden/config.yaml", config(["folder-contents", "generators", "unit-layout", "typescript", "tla"].map((id) => `  - id: ${id}\n    paths: ["**/*"]\n`).join("")));
  const found = await waiting();
  expect(found["warden-output-only-folders"]).toBe("a value for the folders setting of pack folder-contents in .warden/config.yaml");
  expect(found["warden-generator-outputs"]).toBe("a value for the generators setting of pack generators in .warden/config.yaml");
  expect(found["warden-generated-region-markers"]).toBeUndefined();
  expect(found["warden-unit-ownership"]).toBe("a Unit under units in .warden/config.yaml");
  expect(found["warden-tla-model"]).toContain(join(root, ".local/share/warden/local-tools/tla2tools-1.7.4.jar"));
  const policy = await loadRecords(root, wardenRoot);
  const model = policy.packs.find((pack) => pack.id === "tla")!.practices[0]!.guardrails[0]!;
  expect(missingTools({ ...model, packDir: join(root, ".warden/packs/tla") })).toContain("the environment variable WARDEN_TLC_JAR");
  vi.stubEnv("WARDEN_TLC_JAR", join(root, "Token.tla"));
  expect((await waiting())["warden-tla-model"]).toContain("does not match the pinned official TLC 1.7.4 release");
  expect(new Set(Object.values(found))).toContain("the file tsconfig.json");
});

it("switching a pack on switches on the pack it requires, which then cannot be switched off first", async () => {
  expect(await switchOn("folder-json")).toEqual(["core", "collection-folders", "folder-json"]);
  const { revision } = await packSettings(root, "needs", wardenRoot);
  await expect(savePackSettings(root, "needs", wardenRoot, { revision, input: [{ id: "collection-folders", enabled: false }] })).rejects.toEqual(new PackSettingsError(422, "Pack folder-json uses collection-folders. Turn folder-json off first."));
});

it("switching a pack on writes the settings the project already answers, and leaves an ambiguous one alone", async () => {
  write("plugins/one/plugin.ts", "export const plugin = definePlugin({});\n");
  write("test/fixtures/two/plugin.ts", "export const plugin = definePlugin({});\n");
  write("package.json", "{}\n");
  write("plugins/one/package.json", "{}\n");
  write("specs/Lock.tla", "---- MODULE Lock ----\n====\n");
  write("specs/Lock.cfg", "INIT Init\n");
  write("specs/Other.tla", "---- MODULE Other ----\n====\n");
  write("a/lakefile.toml", "\n");
  write("b/lakefile.toml", "\n");
  await switchOn("plugin-compliance", "tool-registration", "tla", "proofs");
  const { config: saved } = await loadRecords(root, wardenRoot);
  const settings = Object.fromEntries(saved.packs.map((p) => [p.id, p.settings]));
  expect(settings["plugin-compliance"]).toMatchObject({ plugins: ["plugins/one"] });
  expect(settings["tool-registration"]).toMatchObject({ manifests: ["package.json", "plugins/one/package.json"] });
  expect(settings["tla"]).toMatchObject({ model: "specs/Lock" });
  expect(settings["proofs"]).toMatchObject({ project: "proofs" });
});

it("a check skips a waiting rule, names what it waits for, records it, and neither passes nor fails because of it", async () => {
  await switchOn("idempotency");
  expect((await compile(root, wardenRoot)).findings).toEqual([]);
  commit();
  git("switch", "-qc", "work");
  write("src/b.ts", "export const b = 1;\n");
  const { code, out } = await check();
  const report = JSON.parse(out.slice(out.indexOf("{"))) as { waiting: unknown; failures: unknown[] };
  expect(report.waiting).toEqual(operationRules.map((guardrail) => ({ guardrail, needs: operationNeed })));
  expect(report.failures).toEqual([]);
  const run = readEvidence("needs").filter((e) => e.guardrail === "run").at(-1);
  expect(run).toMatchObject({ outcome: "empty", exit: code, waitingRules: operationRules });
  expect([...Object.keys(run?.rules ?? {}), ...(run?.cachedRules ?? [])]).toEqual(expect.not.arrayContaining(operationRules));
  const alone = await check("text", "warden-idempotent-operations");
  expect(alone.out).toBe("WAITING  idempotent-operations  needs a file that matches **/*.idempotency.{js,mjs,ts}\n");
  const last = readEvidence("needs").filter((e) => e.guardrail === "run").at(-1);
  expect(last).toMatchObject({ outcome: "empty", waitingRules: operationRules });
  expect(last?.result).toBeUndefined();
});

it("a local rule that gains a need is loosened, and a bundled rule that gains one in a release is not", async () => {
  const local = (needs: string): string => `id: mine\nlayer: 50\nterms: []\npractices:\n  - id: mine\n    statement: Keep no flag file.\n    terms: []\n    paths: []\n    conflictsWith: []\n    guardrails:\n      - id: mine-flag\n        kind: runtime\n        runs: [boundary]\n        budgetMs: 5000\n        version: 1\n        implementation: "cmd:test ! -e flag"\n${needs}        mustFail: { flag: "x" }\n        mustPass: { other: "x" }\n`;
  write(".warden/packs/mine/pack.yaml", local(""));
  write(".warden/config.yaml", config('  - id: mine\n    paths: ["**/*"]\n  - id: idempotency\n    paths: ["**/*"]\n'));
  expect((await compile(root, wardenRoot)).findings).toEqual([]);
  const lock = JSON.parse(readFileSync(join(root, ".warden/lock.json"), "utf8")) as { guardrails: Record<string, { needs?: unknown }> };
  delete (lock.guardrails["warden-operation-replay"] as { needs?: unknown }).needs;
  write(".warden/lock.json", `${JSON.stringify(lock, null, 2)}\n`);
  commit();
  write(".warden/packs/mine/pack.yaml", local("        needs: [{ file: never.txt }]\n"));
  expect((await compile(root, wardenRoot)).findings).toEqual([]);
  const found = await findTampering(await loadRecords(root, wardenRoot), wardenRoot, "main", { staged: false });
  expect(found.filter((t) => t.detail === "loosened").map((t) => t.guardrail)).toEqual(["mine-flag"]);
});

it("a TypeScript pack compiles with no tsconfig.json, and its type rules wait for the file and then for a compile", async () => {
  await switchOn("typescript");
  expect((await compile(root, wardenRoot)).findings).toEqual([]);
  commit();
  expect((await waiting())["typescript-strict-null"]).toBe("the file tsconfig.json");
  write("tsconfig.json", '{ "compilerOptions": { "target": "ES2022" }, "include": ["src"] }\n');
  expect((await waiting())["typescript-strict-null"]).toBe("warden compile, because the lock does not hold tsconfig.json yet");
  expect((await findTampering(await loadRecords(root, wardenRoot), wardenRoot, "main", { staged: false })).map((t) => t.detail)).not.toContain("typescript-config-drift");
  expect((await compile(root, wardenRoot)).findings).toEqual([]);
  expect((await waiting())["typescript-strict-null"]).toBeUndefined();
  rmSync(join(root, "tsconfig.json"));
  expect((await findTampering(await loadRecords(root, wardenRoot), wardenRoot, "main", { staged: false })).map((t) => t.detail)).toContain("typescript-config-drift");
});

it("a command that cannot run never reruns a command beside it", async () => {
  const rule = (id: string, command: string): string => `      - id: ${id}\n        kind: runtime\n        runs: [boundary]\n        budgetMs: 5000\n        version: 1\n        implementation: "cmd:${command}"\n        mustFail: { flag: "x" }\n        mustPass: { other: "x" }\n`;
  write(".warden/packs/mine/pack.yaml", `id: mine\nlayer: 50\nterms: []\npractices:\n  - id: mine\n    statement: Keep no flag file.\n    terms: []\n    paths: []\n    conflictsWith: []\n    guardrails:\n${rule("mine-broken", "test ! -e flag || exit 1; test ! -e broken || exit 2")}${rule("mine-slow", "test ! -e flag || exit 1; test ! -e broken || { sleep 0.3; echo ran >> ran.log; }")}`);
  write(".warden/config.yaml", config('  - id: mine\n    paths: ["**/*"]\n'));
  write(".gitignore", "ran.log\nbroken\n");
  expect((await compile(root, wardenRoot)).findings).toEqual([]);
  commit();
  write("broken", "x");
  const report = JSON.parse((await check()).out) as { errors: { guardrail: string }[] };
  expect(report.errors.map((e) => e.guardrail)).toEqual(["mine-broken"]);
  expect(readFileSync(join(root, "ran.log"), "utf8")).toBe("ran\n");
});

it("returns every missing input when enabling packs and accepts project settings in the same change", async () => {
  const { revision } = await packSettings(root, "needs", wardenRoot);
  const saved = await savePackSettings(root, "needs", wardenRoot, { revision, input: [
    { id: "machines", enabled: true },
    { id: "architecture", enabled: true, settings: { sinkModules: ["local-store"] } },
  ] });
  expect(saved).toMatchObject({ changed: true, waiting: {
    "warden-machine-traces": "a file that matches **/*.machine.json and a *.trace.json beside its matching *.machine.json",
    "architecture-group-boundaries": expect.stringContaining("groupCollections"),
  } });
  expect(saved.waiting).not.toHaveProperty("architecture-store-writes");
  expect(saved.waiting).not.toHaveProperty("warden-operation-determinism");
  expect((await waiting())["architecture-store-writes"]).toBeUndefined();
});

it("records why a rule without a target did not pass, and reports a new unregistered tool", async () => {
  await switchOn("tool-registration");
  write("package.json", "{}\n");
  expect((await compile(root, wardenRoot)).findings).toEqual([]);
  commit();
  const before = await check("json", "no-unregistered-tools");
  expect(JSON.parse(before.out).ruleOutcomes["no-unregistered-tools"]).toMatchObject({ status: "not-applicable", reason: expect.stringContaining("No new tool") });
  write("package.json", '{"scripts":{"report":"node report.js"}}\n');
  const after = await check("json", "no-unregistered-tools");
  expect(JSON.parse(after.out).ruleOutcomes["no-unregistered-tools"].status).toBe("fail");
  const receipt = readEvidence("needs").filter((e) => e.guardrail === "run").at(-1);
  expect(receipt?.ruleOutcomes).toEqual(JSON.parse(after.out).ruleOutcomes);
});

it("keeps an empty or cached ESLint target out of the pass count", async () => {
  await switchOn("declarative-ui");
  await compile(root, wardenRoot);
  commit();
  const rule = "declarative-ui-set-in-effect";
  const verdict = async () => JSON.parse((await check("json", rule, "edit")).out).ruleOutcomes[rule];
  write("src/a.ts", 'export const text = "useEffect()";\n');
  expect(await verdict()).toMatchObject({ status: "not-applicable", reason: "No React effect call in scope." });
  expect(await verdict()).toMatchObject({ status: "not-applicable" });
  write("src/a.ts", "declare function useEffect(fn: () => void): void;\nuseEffect(() => {});\n");
  expect(await verdict()).toEqual({ status: "pass" });
  expect(await verdict()).toEqual({ status: "pass" });
});

it.each([
  ["npm script", '{"scripts":{"report":"node report.js"}}'],
  ["npm bin", '{"bin":{"report":"report.js"}}'],
  ["standalone launcher", "{}"],
])("audits an unchanged unregistered %s in the project inventory", async (kind, manifest) => {
  await switchOn("tool-registration");
  write("package.json", manifest);
  write("report.js", "console.log('report');\n");
  if (kind === "standalone launcher") write("scripts/report.sh", "#!/bin/sh\necho report\n");
  expect((await compile(root, wardenRoot)).findings).toEqual([]);
  commit();
  const outcomes: string[] = [];
  await runAuditScope({
    root, wardenRoot, tier: "boundary", format: "json", base: "main", snapshotPack: "tool-registration",
    onAuditOutcomes: (_, results) => outcomes.push(results["no-unregistered-tools"]?.status ?? "missing"),
  });
  expect(outcomes).toEqual(["fail"]);
});
