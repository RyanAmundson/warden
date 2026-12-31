import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { lastValueFrom } from "rxjs";
import { type TestContext, afterAll, expect, it } from "vitest";
import { releaseAuditSandboxes } from "../src/adapters/sandbox.js";
import { commandExecution } from "../src/adapters/sources/command-execution.js";
import { admit } from "../src/compiler/bench.js";
import { wardenVersion } from "../src/compiler/compile.js";
import { type ExampleTime, waitWarning } from "../src/compiler/cpu-run.js";
import { runExamples } from "../src/compiler/examples.js";
import { loadRecords } from "../src/records/load.js";
import { missingTools } from "../src/runner/needs.js";

const wardenRoot = resolve(import.meta.dirname, "..");
const ADMISSION_CPU_MS = 300_000;
const HANG_MS = 3_600_000;
const report = process.env.WARDEN_ADMISSION_REPORT;
const only = report === undefined ? undefined : process.env.WARDEN_ADMISSION_PACK;

interface PackReport {
  passed: boolean;
  tools: string;
  waited: string[];
}

const admitPack = async (pack: string, reportFile: string): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), `warden-${pack}-admission-`));
  const result: PackReport = { passed: false, tools: "", waited: [] };
  try {
    await mkdir(join(root, ".warden"), { recursive: true });
    await writeFile(join(root, ".warden/config.yaml"), ["project: admission", "base: main", "packs:", `  - id: ${pack}`, '    paths: ["**/*"]', "tierBudgetMs: { edit: 1000, commit: 2000, boundary: 5000 }", "loopBreakerRepeats: 3", ""].join("\n"));
    const set = await loadRecords(root, wardenRoot);
    const onTime = (time: ExampleTime): void => {
      const warning = waitWarning(time);
      if (warning !== undefined) result.waited.push(warning);
    };
    expect(await runExamples(set, undefined, { onTime })).toEqual([]);
    result.tools = [...new Set(set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.flatMap(missingTools))))].join(", ");
    const { warnings, ...admission } = await admit(set, await wardenVersion(wardenRoot));
    result.waited.push(...warnings);
    expect(admission).toEqual({ findings: [], notices: [] });
    result.passed = true;
  } finally {
    await writeFile(reportFile, JSON.stringify(result));
    await rm(root, { recursive: true, force: true });
  }
};

const warnings: string[] = [];

const reportOf = async (reportFile: string): Promise<PackReport> => {
  try {
    return JSON.parse(await readFile(reportFile, "utf8"));
  } catch {
    return { passed: false, tools: "", waited: ["this pack stopped before it reported its timings"] };
  }
};

const admitInOwnProcess = async (pack: string, ctx: TestContext): Promise<void> => {
  const reports = await mkdtemp(join(tmpdir(), `warden-${pack}-report-`));
  const reportFile = join(reports, "report.json");
  const start = performance.now();
  const args = [join(wardenRoot, "node_modules/vitest/vitest.mjs"), "run", "--project", "scaling", import.meta.filename];
  const run = await lastValueFrom(commandExecution(process.execPath, args, false, { cwd: wardenRoot, budgetMs: HANG_MS, env: { WARDEN_ADMISSION_PACK: pack, WARDEN_ADMISSION_REPORT: reportFile }, signal: undefined, cpuTime: true }));
  const { passed, tools, waited } = await reportOf(reportFile);
  warnings.push(...waited.map((warning) => `${pack}: ${warning}`));
  await rm(reports, { recursive: true, force: true });
  if (run.killed) throw new Error(`bundled pack ${pack} did not finish within ${HANG_MS / 60_000} minutes by the clock, so it was stopped`);
  expect({ code: run.code, passed }, run.output).toEqual({ code: 0, passed: true });
  await ctx.annotate(`${(run.ms / 1000).toFixed(1)} s of CPU time, ${((performance.now() - start) / 1000).toFixed(1)} s by the clock`);
  expect(run.ms, `bundled pack ${pack} used more CPU time than its limit`).toBeLessThan(ADMISSION_CPU_MS);
  ctx.skip(tools !== "", `not admitted in full: this machine lacks ${tools}`);
};

afterAll(async () => {
  releaseAuditSandboxes();
  if (report === undefined && process.env.WARDEN_TIMING_SUMMARY !== undefined) await writeFile(process.env.WARDEN_TIMING_SUMMARY, `${warnings.length === 0 ? "none" : warnings.join("\n")}\n`);
});

it.for(only === undefined ? readdirSync(join(wardenRoot, "packs")) : [only])("bundled pack %s passes admission, because a project's compile trusts it", { timeout: HANG_MS + 60_000 }, (pack, ctx) =>
  report === undefined ? admitInOwnProcess(pack, ctx) : admitPack(pack, report));
