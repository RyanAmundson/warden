import { monotonicTime, snapshot as readSnapshot } from "./dist/io.js";
import { join } from "node:path";
import { groupedFile, runGroups } from "./cases.js";
import { workingSnapshot, requireSnapshot, restoreSnapshot } from "./working-snapshot.js";
import { cleanCandidate, completeReport, receiptFor } from "./receipt.js";
import { releaseOnly } from "./release-only.js";
import { baseBuildFailure, changedTests, changeBuildFailure, nativeGroups, overlayTests, snapshotEnv,
  snapshotWorktree, stockVitestReports, testStatus, withSnapshots, words } from "./gate-runtime.js";

function executor(spawnBudgeted, budgetMs, signal) {
  return async (command, args, cwd, env) => {
    const [file, ...flags] = words(command);
    if (!file) throw new Error("empty command");
    signal?.throwIfAborted();
    const environment = { ...env };
    for (const key of Object.keys(process.env)) if (!(key in env)) environment[key] = undefined;
    const result = await spawnBudgeted(file, [...flags, ...args], false, { cwd, env: environment, budgetMs, signal });
    process.stderr.write(result.output);
    signal?.throwIfAborted();
    if (result.killed) throw Object.assign(new Error(`exceeded the ${budgetMs} ms deadline`), { timedOut: true });
    return { status: result.code, signal: result.signal };
  };
}

async function measure(report, phase, file, operation) {
  const row = { phase, ...(file === undefined ? {} : { file }), outcome: "incomplete" };
  const start = readSnapshot(monotonicTime());
  report.scopes.push(row);
  try {
    row.outcome = await operation();
  } catch (cause) {
    if (cause.timedOut) row.timedOut = report.timedOut = true;
    row.detail = cause.message;
    throw new Error(`${phase}${file === undefined ? "" : ` ${file}`}: ${cause.message}`);
  } finally {
    row.ms = Math.round(readSnapshot(monotonicTime()) - start);
  }
  if (row.ms > report.budgetMs) {
    row.timedOut = report.timedOut = true;
    row.outcome = "incomplete";
    row.detail = `exceeded the ${report.budgetMs} ms deadline`;
    throw new Error(`${phase} ${file ?? ""}: ${row.detail}`);
  }
  return row.outcome;
}

async function buildSnapshot(report, phase, { cwd, env, build, execute }) {
  if (build === undefined) return;
  const result = await measure(report, phase, undefined, async () => {
    const failure = phase === "candidate-build" ? await changeBuildFailure(env, build, cwd, execute) : await baseBuildFailure(cwd, env, build, execute);
    if (failure?.code === 2) throw new Error(failure.reason);
    return failure ? "failed" : "passed";
  });
  if (result === "passed") env.WARDEN_REVIEW_BUILT_ROOT = cwd;
  return result;
}

function requireCandidate(project, head, snapshot = false) {
  if (!cleanCandidate(project, head, snapshot)) throw new Error("exhaustive review requires the clean committed candidate");
}

function manifest(cwd, base, settings, paths) {
  return { files: changedTests(base, settings.tests, { cwd, paths }), added: changedTests(base, settings.tests, { cwd, paths, filter: "A" }) };
}

async function checkFile({ report, settings, execute }, file, scope, side) {
  if (groupedFile(settings.exhaustive, file)) {
    return runGroups({ report, measure, execute, size: settings.exhaustive.casesPerGroup }, file, scope, side);
  }
  return measure(report, side + "-test", file, async () =>
    await testStatus(settings, [file], scope, execute) === 0 ? "passed" : "assertion-failed");
}

async function recordSide(report, side, operation) {
  try {
    const detail = await operation();
    report.checks[side] = detail ? { outcome: "failed", detail } : { outcome: "passed" };
  } catch (cause) {
    const timedOut = report.scopes.some((row) => row.phase.startsWith(side + "-") && row.timedOut);
    report.checks[side] = { outcome: "incomplete", detail: cause.message, ...(timedOut ? { timedOut } : {}) };
  }
}

async function checkSnapshots(report, { project, settings, execute, paths, input, sides, signal }, scratch) {
  const candidate = snapshotWorktree(scratch, report.head, "candidate", project);
  if (input) restoreSnapshot(candidate, input);
  const { files, added } = manifest(candidate, report.base, settings, paths);
  Object.assign(report, { files, added });
  if (paths && new Set(paths).size !== files.length) return "a focused review requires changed test files for every selected path";
  if (files.length === 0) return "no changed test files";
  const tests = join(scratch, "test-inputs");
  if (sides.includes("base")) overlayTests(tests, files, candidate);
  const checkCandidate = () => recordSide(report, "candidate", async () => {
    const failure = await candidateTests(report, { settings, execute, scratch, candidate, files });
    if (failure) return failure;
    if (input) requireSnapshot(input, workingSnapshot(candidate, scratch, true));
    else requireCandidate(candidate, report.head, true);
  });
  const checkBase = (result) => recordSide(result, "base", () => baseTests(result, { project, settings, execute, scratch, files, tests }));
  const independent = !settings.build && files.every((file) => groupedFile(settings.exhaustive, file));
  await runSides(report, { sides, independent, signal }, checkCandidate, checkBase);
}

async function runSides(report, { sides, independent, signal }, checkCandidate, checkBase) {
  if (independent && sides.includes("candidate") && sides.includes("base")) {
    const control = { ...report, scopes: [], checks: {} };
    await Promise.all([checkCandidate(), checkBase(control)]);
    report.scopes.push(...control.scopes);
    report.checks.base = control.checks.base;
    if (control.timedOut) report.timedOut = true;
  } else {
    if (sides.includes("candidate")) await checkCandidate();
    signal?.throwIfAborted();
    if (sides.includes("base")) await checkBase(report);
  }
}

async function candidateTests(report, { settings, execute, scratch, candidate, files }) {
  const env = snapshotEnv(scratch, "change-home");
  if (await buildSnapshot(report, "candidate-build", { cwd: candidate, env, build: settings.build, execute }) === "failed") return "candidate build failed";
  for (const file of files) {
    const outcome = await checkFile({ report, settings, execute }, file, { cwd: candidate, env, snapshot: "the change" }, "candidate");
    if (outcome !== "passed") return `candidate assertion failed in ${file}`;
  }
}

async function baseTests(report, { project, settings, execute, scratch, files, tests }) {
  const work = snapshotWorktree(scratch, report.base, "base", project);
  const buildFirst = settings.build?.beforeTestOverlay ?? settings.vitestResults;
  if (!buildFirst) overlayTests(work, files, tests);
  const baseEnv = snapshotEnv(scratch, "base-home");
  await buildSnapshot(report, "base-build", { cwd: work, env: baseEnv, build: settings.build, execute });
  if (buildFirst) overlayTests(work, files, tests);
  return baseEvidence(report, settings, { cwd: work, env: baseEnv, snapshot: "the base" }, execute);
}

async function baseEvidence(report, settings, snapshot, execute) {
  const incomplete = [];
  for (const file of report.added.length ? report.added : report.files) {
    const outcome = await checkFile({ report, settings, execute }, file, snapshot, "base");
    if (outcome === "inconclusive") incomplete.push(file);
    if (report.added.length === 0 && outcome === "assertion-failed") return;
    if (report.added.length > 0 && outcome === "passed") return `new test file passes on the base: ${file}`;
  }
  if (incomplete.length) throw new Error(`base verification found errors without a body assertion in ${incomplete.join(", ")}`);
  if (report.added.length === 0) return "all copied tests pass on the base";
}

function skipReport(report, sides, detail) {
  for (const side of sides) report.checks[side] = { outcome: "not-applicable", detail };
  Object.assign(report, { outcome: "not-applicable", detail, ms: 0 });
  return report;
}

function finishReport(report, context, sides, finding) {
  if (finding) {
    for (const side of sides) report.checks[side] = { outcome: "failed", detail: finding };
  }
  const results = Object.values(report.checks);
  const issue = results.find((r) => r.outcome === "incomplete") ?? results.find((r) => r.outcome === "failed");
  if (issue) {
    report.outcome = issue.outcome;
    report.detail = issue.detail;
    return;
  }
  report.outcome = "passed";
  if (sides.length === 2 && !completeReport(report, { ...context, files: report.files, added: report.added, build: context.settings.build })) {
    throw new Error("the recorded scopes do not cover the committed manifest within their deadlines");
  }
}

export async function verify({ project, base, head, settings, budgetMs, spawnBudgeted, signal, paths, working = false, sides = ["candidate", "base"], commandResults = false }) {
  const started = readSnapshot(monotonicTime());
  const report = { base, head, ...(working ? { working: true } : {}), budgetMs, outcome: "incomplete", files: [], added: [], scopes: [], checks: {} };
  try {
    if (!working) requireCandidate(project, head);
    const skipped = working || paths ? undefined : releaseOnly(project, base, head);
    if (skipped) return skipReport(report, sides, skipped);
    const vitestResults = settings.vitestResults ?? stockVitestReports(settings.test, project);
    if (!vitestResults && !commandResults) throw new Error("exhaustive review requires a Vitest runner with assertion reports");
    const execute = executor(spawnBudgeted, budgetMs, signal);
    const normalized = { ...settings, vitestResults, exhaustive: nativeGroups(settings, project) };
    const finding = await withSnapshots(project, async (scratch) => {
      const input = working ? workingSnapshot(project, scratch) : undefined;
      if (input?.head !== undefined && input.head !== head) throw new Error("the candidate moved before verification");
      if (input) Object.assign(report, input);
      if (paths) report.paths = paths;
      const found = await checkSnapshots(report, { project, settings: normalized, execute, input, paths, sides, signal }, scratch);
      if (input) requireSnapshot(input, workingSnapshot(project, scratch));
      else requireCandidate(project, head);
      return found;
    });
    finishReport(report, { project, base, head, budgetMs, settings }, sides, finding);
  } catch (cause) {
    report.checks = {};
    report.outcome = "incomplete";
    report.detail = cause.message;
  }
  report.ms = Math.round(readSnapshot(monotonicTime()) - started);
  return report;
}

export async function verifyAndRecord(options) {
  const { project, head, base, settings } = options;
  const normalized = { ...settings, vitestResults: settings.vitestResults ?? stockVitestReports(settings.test, project) };
  const context = { project, head, base, settings: normalized };
  const receipt = receiptFor(context, true);
  receipt?.clear();
  const report = await verify({ ...options, settings: normalized });
  if (report.outcome === "passed" && receipt) {
    if (receiptFor(context)?.id !== receipt.id) return { ...report, outcome: "incomplete", detail: "the verification inputs changed before recording the result" };
    receipt.save(report);
  }
  return report;
}

export async function verifyOrReuse(options) {
  const { project, head, base, settings, paths } = options;
  const clean = cleanCandidate(project, head);
  if (paths || !clean || options.sides?.length === 1) return verify({ ...options, working: !clean });
  const normalized = { ...settings, vitestResults: settings.vitestResults ?? stockVitestReports(settings.test, project) };
  const receipt = receiptFor({ project, head, base, settings: normalized });
  const cached = receipt?.read({ ...manifest(project, base, normalized), build: settings.build });
  return cached ? { ...cached, reused: true } : verifyAndRecord(options);
}
