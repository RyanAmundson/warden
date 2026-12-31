import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Adapter } from "../../src/adapters/types.js";
import { admit, benchSubject, subjectsOf } from "../../src/compiler/bench.js";
import { compile } from "../../src/compiler/compile.js";
import { type ExampleTime, waitWarning } from "../../src/compiler/cpu-run.js";
import { runExamples } from "../../src/compiler/examples.js";
import { loadRecords } from "../../src/records/load.js";
import { adapters } from "../../src/runner/run.js";
import { type RecordSet, benchSettings } from "../../src/records/types.js";

const wardenRoot = resolve(import.meta.dirname, "../..");
const fixture = resolve(import.meta.dirname, "../fixtures/project-valid");
const TIMEOUT_MS = 600_000;

let root: string;
let home: string;

const BURN = "const burn = (ms) => { const now = () => { const u = process.threadCpuUsage(); return (u.user + u.system) / 1000; }; const end = now() + ms; while (now() < end); };";

const EXAMPLES = ["        mustFail:", '          src/bad.txt: "x\\n"', "        mustPass:", '          src/ok.txt: "x\\n"'];

const recordsWith = async (implementation: string, code: string, budgetMs: number, examples = EXAMPLES): Promise<RecordSet> => {
  const config = join(root, ".warden/config.yaml");
  await writeFile(config, (await readFile(config, "utf8")).replace("tierBudgetMs:", '  - id: local\n    paths: ["src/**"]\ntierBudgetMs:'));
  await mkdir(join(root, ".warden/packs/local"), { recursive: true });
  for (const file of ["fs.js", "module.js"]) await writeFile(join(root, ".warden/packs/local", file), code);
  await writeFile(join(root, ".warden/packs/local/pack.yaml"), [
    "id: local", "layer: 1", "terms: []", "practices:", "  - id: local-practice", "    statement: A rule under test.", "    terms: []", "    paths: []", "    conflictsWith: []", "    guardrails:",
    "      - id: local-rule", `        kind: ${implementation.startsWith("cmd:") ? "legacy" : "lint"}`, "        runs: [commit]", `        budgetMs: ${budgetMs}`, "        version: 1", `        implementation: ${JSON.stringify(implementation)}`, ...examples, "",
  ].join("\n"));
  const set = await loadRecords(root, wardenRoot);
  return { ...set, packs: set.packs.filter((p) => p.id === "local") };
};

const WAIT = "const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);";

const fsRule = (body: string): string => `${BURN}\n${WAIT}\nexport default { rule({ files, read }) { ${body} return files.filter((f) => f.includes("bad")).map((file) => ({ file, message: "bad" })); } };\n`;

const problems = async (set: RecordSet, hangMs?: number): Promise<string[]> => (await runExamples(set, undefined, { hangMs })).map((f) => `${f.code} ${f.message}`);

const scaling = async (set: RecordSet, hangMs?: number) => {
  const [subject] = subjectsOf(set, set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails)));
  if (subject === undefined) throw new Error("the local pack has no rule");
  return benchSubject(set, subject, benchSettings(set.config), { rerun: "warden compile", hangMs });
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "warden-cpu-run-"));
  home = await mkdtemp(join(tmpdir(), "warden-home-"));
  vi.stubEnv("WARDEN_HOME", home);
  await cp(fixture, root, { recursive: true });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

it("a rule that burns more CPU time than its budget is over budget", { timeout: TIMEOUT_MS }, async () => {
  const found = await problems(await recordsWith("fs:local/rule", fsRule("burn(300);"), 200));
  expect(found).toHaveLength(2);
  expect(found[0]).toContain("over-budget Guardrail local-rule used more than its 200 ms budget of CPU time on its mustFail example.");
});

it("a command is charged for the CPU time of the programs it starts", { timeout: TIMEOUT_MS }, async () => {
  const child = "const e = process.cpuUsage().user + 600000; while (process.cpuUsage().user < e);";
  const script = `require("node:child_process").spawnSync(process.execPath, ["-e", ${JSON.stringify(child)}]);`;
  await writeFile(join(root, "start.cjs"), script);
  const found = await problems(await recordsWith(`cmd:node ${join(root, "start.cjs")}; test ! -e src/bad.txt`, fsRule(""), 500));
  expect(found.map((f) => f.split(" ")[0])).toEqual(["over-budget", "over-budget"]);
});

it("time spent waiting is not charged, because a busy computer makes every rule wait", { timeout: TIMEOUT_MS }, async () => {
  const times: ExampleTime[] = [];
  const set = await recordsWith("cmd:sleep 1; test ! -e src/bad.txt", fsRule(""), 500);
  expect(await runExamples(set, undefined, { onTime: (time) => times.push(time) })).toEqual([]);
  expect(times).toHaveLength(2);
  for (const time of times) {
    expect(time).toMatchObject({ guardrail: "local-rule", budgetMs: 500 });
    expect(time.clockMs).toBeGreaterThan(1000);
    expect(time.cpuMs).toBeLessThan(500);
  }
});

it("waiting inside a pack's own code is not charged, and compile warns about it", { timeout: TIMEOUT_MS }, async () => {
  const times: ExampleTime[] = [];
  const set = await recordsWith("fs:local/rule", fsRule("wait(files.length === 1 ? 900 : 0);"), 500);
  expect(await runExamples(set, undefined, { onTime: (time) => times.push(time) })).toEqual([]);
  const warned = expect.stringContaining("Guardrail local-rule took");
  expect(times.map(waitWarning)).toEqual([warned, warned]);
  const { findings, notices } = await compile(root, wardenRoot);
  expect(findings).toEqual([]);
  expect(notices).toContainEqual(warned);
});

it("waiting for every pair of files is not a defect, but the scaling check warns about it", { timeout: TIMEOUT_MS }, async () => {
  const set = await recordsWith("fs:local/rule", fsRule("wait(files.length * files.length * 0.02);"), 5000);
  const { findings, notices, warnings } = await admit(set, "test");
  expect({ findings, notices }).toEqual({ findings: [], notices: [] });
  expect(warnings).toEqual([expect.stringMatching(/^Guardrail local-rule is superlinear in files by the clock \(k=\d\.\d+\), but not by CPU time \((constant|k=-?[\d.]+)\); on \d+ files it took [\d.]+ms by the clock and [\d.]+ms of CPU time\./)]);
  for (const time of ["first", "second"]) expect((await compile(root, wardenRoot)).notices, `${time} compile`).toContainEqual(expect.stringContaining("superlinear in files by the clock"));
});

it.each([
  ["hangs", "for (;;);", 5000, "did-not-finish Guardrail local-rule did not finish on the mustPass example of Guardrail other-rule, so Warden stopped it."],
  ["goes over its budget", "burn(400);", 200, "over-budget Guardrail local-rule went over its 200 ms budget on the mustPass example of Guardrail other-rule."],
])("a rule that %s on another rule's mustPass example is reported", { timeout: TIMEOUT_MS }, async (_, body, budgetMs, message) => {
  const set = await recordsWith("fs:local/rule", fsRule(`if (files.some((f) => read(f).includes("other"))) ${body}`), budgetMs);
  const [pack] = set.packs;
  const [practice] = pack?.practices ?? [];
  const [rule] = practice?.guardrails ?? [];
  if (pack === undefined || practice === undefined || rule === undefined) throw new Error("the local pack has no rule");
  const real = adapters.get("tool") as Adapter;
  const other = { ...rule, id: "other-rule", implementation: "tool:registration", mustFail: "bad\n", mustPass: "other\n" };
  adapters.set("tool", { ...real, emit: () => ({}), run: async (gs, files, ctx) => {
    const texts = await Promise.all(files.map((f) => readFile(join(ctx.root, f), "utf8")));
    return gs.map((g) => ({ guardrail: g.id, status: texts.some((text) => text.includes("bad")) ? "fail" as const : "pass" as const, violations: [], ms: 1 }));
  } });
  try {
    const both = { ...set, packs: [{ ...pack, practices: [{ ...practice, guardrails: [{ ...rule, mustPass: "x\n" }, other] }] }] };
    expect(await problems(both, 4000)).toEqual([expect.stringContaining(message)]);
  } finally {
    adapters.set("tool", real);
  }
});

const MODULE_RULE = "export default { rule({ files, load }) { return files.flatMap((file) => { try { load(file); return []; } catch { return [{ file, message: \"did not load\" }]; } }); } };\n";

const moduleExamples = (bad: string): string[] => ["        mustFail:", `          src/bad.mjs: ${JSON.stringify(bad)}`, "        mustPass:", '          src/ok.mjs: "export const ok = 1;\\n"'];

it.each([
  ["computes and then throws", `${BURN} burn(1200); throw new Error("no");\n`, undefined, "over-budget Guardrail local-rule used more than its 700 ms budget of CPU time on its mustFail example."],
  ["is killed while it computes", `${BURN} burn(1200); process.kill(process.pid, "SIGKILL");\n`, undefined, "over-budget Guardrail local-rule used more than its 700 ms budget of CPU time on its mustFail example."],
  ["prints to Warden's own channels and then throws", `import { writeSync } from "node:fs"; ${BURN} burn(1200); for (const fd of [3, 4]) writeSync(fd, "\\n0\\n"); throw new Error("no");\n`, undefined, "over-budget Guardrail local-rule used more than its 700 ms budget of CPU time on its mustFail example."],
  ["never finishes", "for (;;);\n", 6000, "did-not-finish Guardrail local-rule did not finish its mustFail example, so Warden stopped it."],
])("a project module that %s while it loads is charged to the rule, even when the rule reports it", { timeout: TIMEOUT_MS }, async (_, bad, hangMs, message) => {
  expect(await problems(await recordsWith("module:local/rule", MODULE_RULE, 700, moduleExamples(bad)), hangMs)).toEqual([expect.stringContaining(message)]);
});

const jumping = (stepMs: number): (() => void) => {
  const realNow = performance.now.bind(performance);
  const realNs = process.hrtime.bigint.bind(process.hrtime);
  let jump = 0;
  const hrtime = ((since: [number, number] = [0, 0]): [number, number] => {
    const at = realNs() + BigInt(jump += stepMs) * 1_000_000n - BigInt(since[0]) * 1_000_000_000n - BigInt(since[1]);
    return [Number(at / 1_000_000_000n), Number(at % 1_000_000_000n)];
  }) as typeof process.hrtime;
  hrtime.bigint = realNs;
  const spies = [vi.spyOn(performance, "now").mockImplementation(() => realNow() + (jump += stepMs)), vi.spyOn(process, "hrtime").mockImplementation(hrtime)];
  return () => spies.forEach((spy) => spy.mockRestore());
};

it.each([
  ["eslint:no-var", ["        mustFail: \"var a = 1;\\n\"", "        mustPass: \"export const a = 1;\\n\""]],
  ["tsc:noImplicitAny", ["        mustFail: \"export const id = (v) => v;\\n\"", "        mustPass: \"export const id = (v: number): number => v;\\n\""]],
  ["shell:unfocused-run", ["        options: { runners: [vitest], scripts: \"^test$\", focusFlags: [\"--changed\"], configFlags: [\"-c\"], valueFlags: [\"-t\"], subcommands: [run], everything: [\".\"], escape: \"FULL_SUITE=1\", advice: \"Name a file.\" }", "        mustFail:", '          src/bad.sh: "npx vitest run\\n"', "        mustPass:", '          src/ok.sh: "npx vitest run a.test.ts\\n"']],
])("%s is not charged when the clock jumps", { timeout: TIMEOUT_MS }, async (implementation, examples) => {
  const set = await recordsWith(implementation, fsRule(""), 5000, examples);
  const restore = jumping(60_000);
  try {
    expect(await problems(set)).toEqual([]);
    if (implementation.startsWith("eslint:")) for (const [, ms] of (await scaling(set)).points) expect(ms).toBeLessThan(10_000);
  } finally {
    restore();
  }
});

it("a rule measured by the clock runs once more when it is out of time, and never passes on a timeout", async () => {
  const real = adapters.get("tool") as Adapter;
  const set = await recordsWith("tool:registration", fsRule(""), 500);
  const tries = async (ms: number[]): Promise<{ codes: string[]; runs: number }> => {
    let runs = 0;
    adapters.set("tool", { ...real, emit: () => ({}), run: async (gs, files) => {
      const bad = files.some((f) => f.includes("bad"));
      return gs.map((g) => ({ guardrail: g.id, status: bad ? "fail" as const : "pass" as const, violations: [], ms: ms[runs++] ?? 1 }));
    } });
    return { codes: (await runExamples(set)).map((f) => `${f.code} ${f.message}`), runs };
  };
  try {
    expect(await tries([600, 10, 10])).toEqual({ codes: [], runs: 3 });
    const late = await tries([600, 600, 600, 600]);
    expect(late.runs).toBe(4);
    expect(late.codes).toHaveLength(2);
    expect(late.codes[0]).toContain("did-not-finish Guardrail local-rule did not finish its mustFail example within its 500 ms budget by the clock, in two tries.");
  } finally {
    adapters.set("tool", real);
  }
});

it("a rule that never finishes is stopped and reported as unfinished, not as slow", { timeout: TIMEOUT_MS }, async () => {
  const looping = await problems(await recordsWith("fs:local/rule", fsRule("for (;;);"), 5000), 2000);
  expect(looping).toHaveLength(2);
  expect(looping[0]).toContain("did-not-finish Guardrail local-rule did not finish its mustFail example, so Warden stopped it.");
  expect(looping.join("\n")).not.toContain("budget");
});

it("a command that never finishes is stopped and reported as unfinished", { timeout: TIMEOUT_MS }, async () => {
  const waiting = await problems(await recordsWith("cmd:sleep 600", fsRule(""), 5000), 1000);
  expect(waiting.map((f) => f.includes("did not finish its"))).toEqual([true, true]);
});

it("a rule that hangs only on many files is stopped and reported by the scaling check", { timeout: TIMEOUT_MS }, async () => {
  const set = await recordsWith("fs:local/rule", fsRule("if (files.length > 1) for (;;);"), 5000);
  expect(await problems(set)).toEqual([]);
  await expect(scaling(set, 3000)).rejects.toThrow("Guardrail local-rule did not finish within 3 seconds by the clock, so Warden stopped it.");
});

it("work for every pair of files is superlinear by CPU time, and compile says so", { timeout: TIMEOUT_MS }, async () => {
  const set = await recordsWith("fs:local/rule", fsRule("burn(files.length * files.length * 0.04);"), 5000);
  expect((await admit(set, "test")).notices).toEqual([expect.stringMatching(/^Guardrail local-rule is superlinear in files \(k=[12]\.\d+, measured twice\)/)]);
});

it("work for each file is linear by CPU time", { timeout: TIMEOUT_MS }, async () => {
  expect(await scaling(await recordsWith("fs:local/rule", fsRule("burn(files.length * 1);"), 5000))).toMatchObject({ verdict: "linear" });
});
