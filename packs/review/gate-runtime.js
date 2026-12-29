import { canonicalPath, directoryItems, fileCopy, linkStatus, mkdirSync, pathExists, processResult, processText, rmSync, snapshot as readSnapshot, symlinkSync, temporaryDirectory, unlinkSync } from "./dist/io.js";
import VitestReviewResult from "./vitest-result.js";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";

const root = readSnapshot(canonicalPath(process.cwd()));
const uid = process.getuid?.();
const temp = join(readSnapshot(canonicalPath(tmpdir())), `warden-review-${uid ?? "local"}`);
const base = process.env.WARDEN_BASE;
const scratchPrefix = (cwd) => `warden-gate-${createHash("sha256").update(cwd).digest("hex").slice(0, 16)}-`;
const gitEnv = { ...process.env };
for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete gitEnv[key];

const quote = (word) => /^[\w./-]+$/.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'";
const gate = (ref) => `warden check --rule review-gate --tier boundary --base ${ref}`;
const again = gate(base ? quote(base) : "<base>");
const message = (code, reason, action) => ({ code, reason, action });

function git(args, cwd = root, env = {}) {
  return readSnapshot(processText("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, env: { ...gitEnv, ...env }, encoding: "utf8", maxBuffer: 16 * 1024 ** 2 }));
}

function mustGit(args, cwd = root, env) {
  const result = git(args, cwd, env);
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
  return readSnapshot(processResult(file, [...flags, ...args], { cwd, env, stdio: ["ignore", "inherit", "inherit"] }));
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

function removeSnapshot(work, cwd) {
  const link = join(work, "node_modules");
  try {
    if (readSnapshot(linkStatus(link)).isSymbolicLink()) unlinkSync(link);
  } catch (cause) {
    if (cause.code !== "ENOENT") throw cause;
  }
  const registered = () => mustGit(["worktree", "list", "--porcelain", "-z"], cwd).split("\0").includes(`worktree ${work}`);
  if (registered()) {
    const removal = git(["worktree", "remove", "--force", "--", work], cwd);
    if (removal.status !== 0 && registered()) throw new Error(removal.error?.message ?? removal.stderr.trim());
  }
}

function removeWorktree(scratch, cwd = root) {
  removeSnapshot(join(scratch, "base"), cwd);
  removeSnapshot(join(scratch, "candidate"), cwd);
  rmSync(scratch, { recursive: true, force: true });
}

function removeAbandoned(cwd = root) {
  const prefix = scratchPrefix(cwd);
  for (const entry of readSnapshot(directoryItems(temp, { withFileTypes: true }))) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const owner = /^(\d+)-[a-zA-Z0-9]+$/.exec(entry.name.slice(prefix.length));
    if (owner !== null && !alive(Number(owner[1]))) removeWorktree(join(temp, entry.name), cwd);
  }
}

async function withSnapshots(cwd, check) {
  mkdirSync(temp, { recursive: true, mode: 0o700 });
  const info = readSnapshot(linkStatus(temp));
  if (!info.isDirectory() || (uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0))) {
    throw new Error("review scratch directory must be private to the current user");
  }
  removeAbandoned(cwd);
  const scratch = readSnapshot(temporaryDirectory(join(temp, `${scratchPrefix(cwd)}${process.pid}-`)));
  try {
    return await check(scratch);
  } finally {
    removeWorktree(scratch, cwd);
  }
}

function snapshotEnv(scratch, snapshot) {
  const home = join(scratch, snapshot);
  const tmp = join(home, "tmp");
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const env = { ...gitEnv };
  delete env.WARDEN_REVIEW_BUILT_ROOT;
  delete env.WARDEN_CHECK_PATHS;
  return { ...env, HOME: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp, WARDEN_HOME: join(home, "warden"), GIT_CONFIG_GLOBAL: join(home, "gitconfig") };
}

function testPath(directory, file, create = false) {
  const parts = file.split("/");
  for (const part of parts.slice(0, -1)) {
    directory = join(directory, part);
    if (create && !readSnapshot(pathExists(directory))) mkdirSync(directory);
    if (!readSnapshot(linkStatus(directory)).isDirectory()) throw new Error(`the test path ${file} crosses a non-directory entry`);
  }
  return join(directory, parts.at(-1));
}

function changedTests(commit, globs, { paths = [], filter = "ACMR", cwd = root } = {}) {
  const selected = new Set(paths);
  // Git needs both sides of a rename to distinguish it from a new test.
  const trackedPaths = filter === "A" ? [] : paths;
  const tracked = mustGit(["--literal-pathspecs", "diff", "--name-only", "-z", `--diff-filter=${filter}`, commit, "--", ...trackedPaths], cwd);
  const untracked = mustGit(["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", ...paths], cwd);
  return [...new Set((tracked + untracked).split("\0"))].filter((file) => (selected.size === 0 || selected.has(file)) &&
    globs.some((glob) => matchesGlob(file, glob)) && readSnapshot(linkStatus(testPath(cwd, file))).isFile()).sort();
}

function requireRun(result, command, target) {
  if (result.error || result.signal !== null || result.status === null || result.status === 126 || result.status === 127) {
    throw new Error(`could not run ${command} on ${target}: ${result.error?.message ?? result.signal ?? result.status}`);
  }
  return result.status;
}

function runnerPaths(test, files) {
  const [binary, ...args] = words(test);
  const nodeTest = (binary === "node" || binary === process.execPath) && args.includes("--test");
  return nodeTest ? files.map((file) => file.replace(/[[?*{}()]/g, (char) => `[${char}]`)) : files;
}

async function testStatus({ test, vitestResults }, files, { cwd, env, snapshot }, execute = run) {
  const report = join(env.HOME, `vitest-${randomUUID()}.json`);
  const reporter = fileURLToPath(new URL("./vitest-result.js", import.meta.url));
  const flags = vitestResults ? ["--includeTaskLocation", "--reporter=default", `--reporter=${reporter}`] : [];
  const testEnv = vitestResults ? { ...env, WARDEN_VITEST_RESULT: report, WARDEN_VITEST_NEGATIVE_CONTROL: snapshot === "the base" ? "1" : "0" } : env;
  const status = requireRun(await execute(test, [...flags, ...runnerPaths(test, files)], cwd, testEnv), test, snapshot);
  if (status !== 0 && status !== 1) throw new Error(`the test command on ${snapshot} exited ${status}; a test failure must exit 1`);
  return vitestResults ? VitestReviewResult.testStatus(report, status, { cwd, files, negativeControl: snapshot === "the base" }) : status;
}

function builtOutputDiffers(build, cwd) {
  const unstaged = mustGit(["--literal-pathspecs", "diff", "--name-only", "-z", "--", build.output], cwd);
  const untracked = mustGit(["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", build.output], cwd);
  return unstaged !== "" || untracked !== "";
}

async function changeBuildFailure(env, build, cwd = root, execute = run) {
  if (build === undefined) return undefined;
  if (requireRun(await execute(build.command, [], cwd, env), build.command, "the change") !== 0) {
    return message(1, "The build failed on the change.", `run ${build.command}, fix the build, then run ${again}`);
  }
  if (builtOutputDiffers(build, cwd)) return message(1, "The built output differs from the index.", `run git add -- ${quote(build.output)}, then run ${again}`);
  return undefined;
}

function snapshotWorktree(scratch, commit, name = "base", cwd = root) {
  const work = join(scratch, name);
  mustGit(["worktree", "add", "--quiet", "--detach", "--", work, commit], cwd);
  const modules = join(cwd, "node_modules");
  if (readSnapshot(pathExists(modules))) symlinkSync(modules, join(work, "node_modules"), "dir");
  return work;
}

function overlayTests(work, files, source = root) {
  mkdirSync(work, { recursive: true });
  for (const file of files) {
    const target = testPath(work, file, true);
    rmSync(target, { force: true });
    readSnapshot(fileCopy(testPath(source, file), target));
  }
}

async function baseBuildFailure(work, env, build, execute = run) {
  if (build === undefined) return undefined;
  if (requireRun(await execute(build.command, [], work, env), build.command, "the base") !== 0) {
    return message(2, "The base build failed.", `choose a base that builds with ${build.command}, then run ${gate("<base>")}`);
  }
  return undefined;
}

function stockVitestReports(test, cwd = root) {
  if (test !== "npx vitest run --maxWorkers=2") return false;
  const fromProject = createRequire(join(cwd, "package.json"));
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

export function nativeGroups(settings, cwd) {
  if (settings?.vitestResults === false || !stockVitestReports(settings?.test, cwd)) return;
  return settings.exhaustive ?? { fromFiles: 1, casesPerGroup: 16 };
}

export { again, base, baseBuildFailure, changedTests, changeBuildFailure, git as reviewGit, message, mustGit, overlayTests,
  quote, root as reviewRoot, snapshotEnv, snapshotWorktree, stockVitestReports, testStatus, withSnapshots, words };
