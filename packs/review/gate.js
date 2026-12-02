import VitestReviewResult from "./vitest-result.js";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(process.cwd());
const temp = realpathSync(tmpdir());
const base = process.env.WARDEN_BASE;
const scratchPrefix = `warden-gate-${createHash("sha256").update(root).digest("hex").slice(0, 16)}-`;
const gitEnv = { ...process.env };
for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete gitEnv[key];

const quote = (word) => /^[\w./-]+$/.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'";
const gate = (ref) => `warden check --rule review-gate --tier boundary --base ${ref}`;
const again = gate(base ? quote(base) : "<base>");
const message = (code, reason, action) => ({ code, reason, action });

function git(args, cwd = root) {
  return spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, env: gitEnv, encoding: "utf8", maxBuffer: 16 * 1024 ** 2 });
}

function mustGit(args) {
  const result = git(args);
  if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr.trim());
  return result.stdout;
}

function words(command) {
  const tokens = command.match(/(?:[^\s'"\\|&;<>()`$]+|'[^']*'|"[^"\\`$]*"|\\[^\n])+|\s+|./g) ?? [];
  if (tokens.some((token) => /^[|&;<>()`$'"\\]$/.test(token))) throw new Error(`invalid command ${command}`);
  return tokens.filter((token) => !/^\s+$/.test(token)).map((token) =>
    token.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, single, double, escaped) => single ?? double ?? escaped));
}

function run(command, args, cwd, env) {
  const [file, ...flags] = words(command);
  if (!file) throw new Error("empty command");
  return spawnSync(file, [...flags, ...args], { cwd, env, stdio: ["ignore", "inherit", "inherit"] });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    if (cause.code !== "ESRCH") throw cause;
    return false;
  }
}

function removeWorktree(scratch) {
  const work = join(scratch, "base");
  const link = join(work, "node_modules");
  try {
    if (lstatSync(link).isSymbolicLink()) unlinkSync(link);
  } catch (cause) {
    if (cause.code !== "ENOENT") throw cause;
  }
  const registered = () => mustGit(["worktree", "list", "--porcelain", "-z"]).split("\0").includes(`worktree ${work}`);
  if (registered()) {
    const removal = git(["worktree", "remove", "--force", "--", work]);
    if (removal.status !== 0 && registered()) throw new Error(removal.error?.message ?? removal.stderr.trim());
  }
  rmSync(scratch, { recursive: true, force: true });
}

function removeAbandoned() {
  for (const entry of readdirSync(temp, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(scratchPrefix)) continue;
    const owner = /^(\d+)-[a-zA-Z0-9]+$/.exec(entry.name.slice(scratchPrefix.length));
    if (owner !== null && !alive(Number(owner[1]))) removeWorktree(join(temp, entry.name));
  }
}

function snapshotEnv(scratch, snapshot) {
  const home = join(scratch, snapshot);
  mkdirSync(home);
  const env = { ...gitEnv };
  delete env.WARDEN_REVIEW_BUILT_ROOT;
  return { ...env, HOME: home, WARDEN_HOME: join(home, "warden"), GIT_CONFIG_GLOBAL: join(home, "gitconfig") };
}

function testPath(directory, file, create = false) {
  const parts = file.split("/");
  for (const part of parts.slice(0, -1)) {
    directory = join(directory, part);
    if (create && !existsSync(directory)) mkdirSync(directory);
    if (!lstatSync(directory).isDirectory()) throw new Error(`the test path ${file} crosses a non-directory entry`);
  }
  return join(directory, parts.at(-1));
}

function changedTests(commit, globs, filter = "ACMR") {
  const tracked = mustGit(["diff", "--name-only", "-z", `--diff-filter=${filter}`, commit, "--"]);
  const untracked = mustGit(["ls-files", "--others", "--exclude-standard", "-z"]);
  return [...new Set((tracked + untracked).split("\0"))].filter((file) => globs.some((glob) => matchesGlob(file, glob)) && lstatSync(testPath(root, file)).isFile()).sort();
}

function requireRun(result, command, target) {
  if (result.error || result.signal !== null || result.status === null || result.status === 126 || result.status === 127) {
    throw new Error(`could not run ${command} on ${target}: ${result.error?.message ?? result.signal ?? result.status}`);
  }
  return result.status;
}

function testStatus({ test, vitestResults }, files, { cwd, env, snapshot }) {
  const report = join(env.HOME, `vitest-${randomUUID()}.json`);
  const reporter = fileURLToPath(new URL("./vitest-result.js", import.meta.url));
  const flags = vitestResults ? ["--includeTaskLocation", "--reporter=default", `--reporter=${reporter}`] : [];
  const testEnv = vitestResults ? { ...env, WARDEN_VITEST_RESULT: report, WARDEN_VITEST_NEGATIVE_CONTROL: snapshot === "the base" ? "1" : "0" } : env;
  const status = requireRun(run(test, [...flags, ...files], cwd, testEnv), test, snapshot);
  if (status !== 0 && status !== 1) throw new Error(`the test command on ${snapshot} exited ${status}; a test failure must exit 1`);
  return vitestResults ? VitestReviewResult.testStatus(report, status, { cwd, files, negativeControl: snapshot === "the base" }) : status;
}

function builtOutputDiffers(build) {
  const unstaged = mustGit(["--literal-pathspecs", "diff", "--name-only", "-z", "--", build.output]);
  const untracked = mustGit(["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", build.output]);
  return unstaged !== "" || untracked !== "";
}

function changeBuildFailure(env, build) {
  if (build === undefined) return undefined;
  if (requireRun(run(build.command, [], root, env), build.command, "the change") !== 0) {
    return message(1, "The build failed on the change.", `run ${build.command}, fix the build, then run ${again}`);
  }
  if (builtOutputDiffers(build)) return message(1, "The built output differs from the index.", `run git add -- ${quote(build.output)}, then run ${again}`);
  return undefined;
}

function baseWorktree(scratch, commit) {
  const work = join(scratch, "base");
  mustGit(["worktree", "add", "--quiet", "--detach", "--", work, commit]);
  const modules = join(root, "node_modules");
  if (existsSync(modules)) symlinkSync(modules, join(work, "node_modules"), "dir");
  return work;
}

function overlayTests(work, files) {
  for (const file of files) {
    const target = testPath(work, file, true);
    rmSync(target, { force: true });
    copyFileSync(testPath(root, file), target);
  }
}

function baseBuildFailure(work, env, build) {
  if (build === undefined) return undefined;
  if (requireRun(run(build.command, [], work, env), build.command, "the base") !== 0) {
    return message(2, "The base build failed.", `choose a base that builds with ${build.command}, then run ${gate("<base>")}`);
  }
  return undefined;
}

function hollowTests(commit, settings, { cwd, env }) {
  return changedTests(commit, settings.tests, "A").filter((file) => testStatus(settings, [file], { cwd, env, snapshot: "the base" }) === 0);
}

function verdict(commit, settings, scratch) {
  const { test, build, files } = settings;
  const changeEnv = snapshotEnv(scratch, "change-home");
  const unbuilt = changeBuildFailure(changeEnv, build);
  if (unbuilt !== undefined) return unbuilt;
  if (build !== undefined) changeEnv.WARDEN_REVIEW_BUILT_ROOT = root;
  const testLine = [test, ...files.map(quote)].join(" ");
  if (testStatus(settings, files, { cwd: root, env: changeEnv, snapshot: "the change" }) !== 0) {
    return message(1, "The tests failed on the change.", `run ${testLine}, fix the failing tests, then run ${again}`);
  }
  return baseVerdict(commit, settings, scratch);
}

function baseVerdict(commit, settings, scratch) {
  const { build, files } = settings;
  const work = baseWorktree(scratch, commit);
  const buildFirst = build?.beforeTestOverlay ?? settings.vitestResults;
  if (!buildFirst) overlayTests(work, files);
  const baseEnv = snapshotEnv(scratch, "base-home");
  const baseFailure = baseBuildFailure(work, baseEnv, build);
  if (baseFailure !== undefined) return baseFailure;
  if (build !== undefined) baseEnv.WARDEN_REVIEW_BUILT_ROOT = work;
  if (buildFirst) overlayTests(work, files);
  if (testStatus(settings, files, { cwd: work, env: baseEnv, snapshot: "the base" }) === 0) {
    return message(1, "The copied tests all pass on the base.", `change ${files.map(quote).join(", ")} so a test fails on ${quote(base)}, then run ${again}`);
  }
  const hollow = files.length > 1 ? hollowTests(commit, settings, { cwd: work, env: baseEnv }) : [];
  if (hollow.length > 0) return message(1, `New test files pass on the base: ${hollow.join(", ")}.`, `change ${hollow.map(quote).join(", ")} so each fails on ${quote(base)}, then run ${again}`);
  return undefined;
}

function stockVitestReports(test) {
  if (test !== "npx vitest run --maxWorkers=2") return false;
  const fromProject = createRequire(join(root, "package.json"));
  let manifest;
  try {
    manifest = fromProject("vitest/package.json");
  } catch (cause) {
    if (cause.code === "MODULE_NOT_FOUND" || cause.code === "ERR_PACKAGE_PATH_NOT_EXPORTED") return false;
    throw cause;
  }
  const [major, minor] = manifest.version.split(".").map(Number);
  return major === 4 && minor >= 1;
}

function check() {
  if (!base) return message(2, "WARDEN_BASE is missing.", `run ${again} with an existing base branch`);
  const resolved = git(["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]);
  if (resolved.error) throw resolved.error;
  if (resolved.status !== 0) return message(2, `${base} is not a commit.`, `run git fetch origin ${quote(base)}, then run ${again}`);
  const commit = resolved.stdout.trim();
  removeAbandoned();
  const settings = JSON.parse(process.env.WARDEN_SETTINGS ?? "{}");
  const { tests } = settings;
  settings.vitestResults ??= stockVitestReports(settings.test);
  const files = changedTests(commit, tests);
  if (files.length === 0) return message(1, "No test file changed.", `add a test under ${tests.join(", ")} that fails on ${quote(base)}, then run ${again}`);
  const scratch = mkdtempSync(join(temp, `${scratchPrefix}${process.pid}-`));
  try {
    return verdict(commit, { ...settings, files }, scratch);
  } finally {
    removeWorktree(scratch);
  }
}

try {
  const result = check();
  if (result !== undefined) {
    console.error(`${result.reason} Next action: ${result.action}.`);
    process.exitCode = result.code;
  }
} catch (cause) {
  console.error(`The review gate could not finish: ${cause.message}. Next action: fix the reported environment error, then run ${again}.`);
  process.exitCode = 2;
}
