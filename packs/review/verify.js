import { cleanCandidate, completeReport, receiptFor } from "./receipt.js";
import { baseBuildFailure, changedTests, changeBuildFailure, overlayTests, snapshotEnv,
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
    if (result.killed) throw new Error(`exceeded the ${budgetMs} ms deadline`);
    return { status: result.code, signal: result.signal };
  };
}

async function measure(report, phase, file, operation) {
  const row = { phase, ...(file === undefined ? {} : { file }), outcome: "incomplete" };
  const start = performance.now();
  report.scopes.push(row);
  try {
    row.outcome = await operation();
  } catch (cause) {
    row.detail = cause.message;
    throw new Error(`${phase}${file === undefined ? "" : ` ${file}`}: ${cause.message}`);
  } finally {
    row.ms = Math.round(performance.now() - start);
  }
  if (row.ms > report.budgetMs) {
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

async function checkSnapshots(report, { project, settings, execute }, scratch) {
  const candidate = snapshotWorktree(scratch, report.head, "candidate", project);
  const files = changedTests(report.base, settings.tests, { cwd: candidate });
  report.files = files;
  report.added = changedTests(report.base, settings.tests, { cwd: candidate, filter: "A" });
  if (files.length === 0) return "no changed test files";
  const env = snapshotEnv(scratch, "change-home");
  if (await buildSnapshot(report, "candidate-build", { cwd: candidate, env, build: settings.build, execute }) === "failed") return "candidate build failed";
  for (const file of files) {
    const outcome = await measure(report, "candidate-test", file, async () =>
      await testStatus(settings, [file], { cwd: candidate, env, snapshot: "the change" }, execute) === 0 ? "passed" : "assertion-failed");
    if (outcome !== "passed") return `candidate assertion failed in ${file}`;
  }
  requireCandidate(candidate, report.head, true);
  return baseTests(report, { project, settings, execute, scratch, files, candidate });
}

async function baseTests(report, { project, settings, execute, scratch, files, candidate }) {
  const work = snapshotWorktree(scratch, report.base, "base", project);
  const buildFirst = settings.build?.beforeTestOverlay ?? settings.vitestResults;
  if (!buildFirst) overlayTests(work, files, candidate);
  const baseEnv = snapshotEnv(scratch, "base-home");
  await buildSnapshot(report, "base-build", { cwd: work, env: baseEnv, build: settings.build, execute });
  if (buildFirst) overlayTests(work, files, candidate);
  return baseEvidence(report, settings, { cwd: work, env: baseEnv, snapshot: "the base" }, execute);
}

async function baseEvidence(report, settings, snapshot, execute) {
  for (const file of report.added.length ? report.added : report.files) {
    const outcome = await measure(report, "base-test", file, async () =>
      await testStatus(settings, [file], snapshot, execute) === 1 ? "assertion-failed" : "passed");
    if (report.added.length === 0 && outcome === "assertion-failed") return;
    if (report.added.length > 0 && outcome === "passed") return `new test file passes on the base: ${file}`;
  }
  if (report.added.length === 0) return "all copied tests pass on the base";
}

export async function verify({ project, base, head, settings, budgetMs, spawnBudgeted, signal }) {
  const started = performance.now();
  const report = { base, head, budgetMs, outcome: "incomplete", files: [], added: [], scopes: [] };
  try {
    requireCandidate(project, head);
    const vitestResults = settings.vitestResults ?? stockVitestReports(settings.test, project);
    if (!vitestResults) throw new Error("exhaustive review requires a Vitest runner with assertion reports");
    const execute = executor(spawnBudgeted, budgetMs, signal);
    const finding = await withSnapshots(project, (scratch) =>
      checkSnapshots(report, { project, settings: { ...settings, vitestResults }, execute }, scratch));
    requireCandidate(project, head);
    if (finding) report.detail = finding;
    report.outcome = finding ? "failed" : "passed";
    if (!finding && !completeReport(report, { base, head, budgetMs, files: report.files, added: report.added, build: settings.build })) {
      report.outcome = "incomplete";
      report.detail = "the recorded scopes do not cover the committed manifest within their deadlines";
    }
  } catch (cause) {
    report.detail = cause.message;
  }
  report.ms = Math.round(performance.now() - started);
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
