import { receiptFor } from "./receipt.js";
import { again, base, baseBuildFailure, changedTests, changeBuildFailure, reviewGit, message, mustGit, overlayTests,
  quote, reviewRoot, snapshotEnv, snapshotWorktree, stockVitestReports, testStatus, withSnapshots } from "./gate-runtime.js";

async function hollowTests(commit, settings, { cwd, env }) {
  const hollow = [];
  for (const file of changedTests(commit, settings.tests, { paths: settings.paths, filter: "A" })) {
    if (await testStatus(settings, [file], { cwd, env, snapshot: "the base" }) === 0) hollow.push(file);
  }
  return hollow;
}

async function verdict(commit, settings, scratch) {
  const { test, build, files } = settings;
  const changeEnv = snapshotEnv(scratch, "change-home");
  const unbuilt = await changeBuildFailure(changeEnv, build);
  if (unbuilt !== undefined) return unbuilt;
  if (build !== undefined) changeEnv.WARDEN_REVIEW_BUILT_ROOT = reviewRoot;
  const testLine = [test, ...files.map(quote)].join(" ");
  if (await testStatus(settings, files, { cwd: reviewRoot, env: changeEnv, snapshot: "the change" }) !== 0) {
    return message(1, "The tests failed on the change.", `run ${testLine}, fix the failing tests, then run ${again}`);
  }
  return baseVerdict(commit, settings, scratch);
}

async function baseVerdict(commit, settings, scratch) {
  const { build, files } = settings;
  const work = snapshotWorktree(scratch, commit);
  const buildFirst = build?.beforeTestOverlay ?? settings.vitestResults;
  if (!buildFirst) overlayTests(work, files);
  const baseEnv = snapshotEnv(scratch, "base-home");
  const baseFailure = await baseBuildFailure(work, baseEnv, build);
  if (baseFailure !== undefined) return baseFailure;
  if (build !== undefined) baseEnv.WARDEN_REVIEW_BUILT_ROOT = work;
  if (buildFirst) overlayTests(work, files);
  if (await testStatus(settings, files, { cwd: work, env: baseEnv, snapshot: "the base" }) === 0) {
    return message(1, "The copied tests all pass on the base.", `change ${files.map(quote).join(", ")} so a test fails on ${quote(base)}, then run ${again}`);
  }
  const hollow = files.length > 1 ? await hollowTests(commit, settings, { cwd: work, env: baseEnv }) : [];
  if (hollow.length > 0) return message(1, `New test files pass on the base: ${hollow.join(", ")}.`, `change ${hollow.map(quote).join(", ")} so each fails on ${quote(base)}, then run ${again}`);
  return undefined;
}

function requestedPaths() {
  const paths = process.env.WARDEN_CHECK_PATHS === undefined ? undefined : JSON.parse(process.env.WARDEN_CHECK_PATHS);
  if (paths !== undefined && (!Array.isArray(paths) || paths.length === 0 || !paths.every((path) => typeof path === "string" && path.length > 0))) {
    throw new Error("WARDEN_CHECK_PATHS must contain a nonempty array of file paths");
  }
  return paths;
}

function alreadyVerified(commit, settings, files) {
  const head = mustGit(["rev-parse", "HEAD"]).trim();
  const receipt = receiptFor({ project: reviewRoot, head, base: commit, settings });
  return receipt?.covers({ files, added: changedTests(commit, settings.tests, { filter: "A" }), build: settings.build });
}

async function check() {
  if (!base) return message(2, "WARDEN_BASE is missing.", `run ${again} with an existing base branch`);
  const resolved = reviewGit(["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]);
  if (resolved.error) throw resolved.error;
  if (resolved.status !== 0) return message(2, `${base} is not a commit.`, `run git fetch origin ${quote(base)}, then run ${again}`);
  const commit = resolved.stdout.trim();
  return checkTests(commit);
}

async function checkTests(commit) {
  const settings = JSON.parse(process.env.WARDEN_SETTINGS ?? "{}");
  const { tests } = settings;
  settings.vitestResults ??= stockVitestReports(settings.test);
  const paths = requestedPaths();
  const files = changedTests(commit, tests, { paths });
  if (paths !== undefined && new Set(paths).size !== files.length) {
    return message(1, "A focused review requires changed test files for every selected path.", `select changed tests under ${tests.join(", ")} or run ${again} for the whole change`);
  }
  if (files.length === 0) return message(1, "No test file changed.", `add a test under ${tests.join(", ")} that fails on ${quote(base)}, then run ${again}`);
  if (paths === undefined && settings.vitestResults && alreadyVerified(commit, settings, files)) return;
  return withSnapshots(reviewRoot, (scratch) => verdict(commit, { ...settings, paths, files }, scratch));
}

try {
  const result = await check();
  if (result !== undefined) {
    console.error(`${result.reason} Next action: ${result.action}.`);
    process.exitCode = result.code;
  }
} catch (cause) {
  console.error(`The review gate could not finish: ${cause.message}. Next action: fix the reported environment error, then run ${again}.`);
  process.exitCode = 2;
}
