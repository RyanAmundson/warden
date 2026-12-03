import { canonicalPath, directoryItems, existingLinkStatus, fileBytes, fileText, mkdirSync, pathExists, renameSync, rmSync, snapshot as readSnapshot, writeFileSync } from "./dist/io.js";
import { fileScopes } from "./cases.js";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { mustGit, nativeGroups } from "./gate-runtime.js";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const pack = dirname(fileURLToPath(import.meta.url));
const installed = join(pack, "../..");
const scopeVars = new Set(["WARDEN_BASE", "WARDEN_SETTINGS", "WARDEN_CHECK_PATHS", "WARDEN_PACK_DIR", "SHLVL", "_", "PWD", "OLDPWD"]);
const hashFile = (path) => digest(readSnapshot(fileBytes(path)));

function resolvedDestination(path) {
  if (readSnapshot(pathExists(path))) return readSnapshot(canonicalPath(path));
  return join(resolvedDestination(dirname(path)), basename(path));
}

function outsideProject(project, path) {
  const where = relative(readSnapshot(canonicalPath(project)), resolvedDestination(resolve(path)));
  return where === ".." || where.startsWith(".." + sep) || isAbsolute(where);
}

function cacheDirectory(project, create) {
  const dir = join(process.env.WARDEN_HOME ?? join(homedir(), ".warden"), "cache", "review-verification");
  if (!create && !readSnapshot(pathExists(dir)) || !outsideProject(project, dir)) return;
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function verifierIdentity(project) {
  const fromProject = createRequire(join(project, "package.json"));
  const sources = ["dist/src", "packs/review"].flatMap((dir) => readSnapshot(directoryItems(join(installed, dir), { withFileTypes: true, recursive: true }))
    .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))).sort();
  return { installed: sources.map(hashFile),
    vitest: hashFile(fromProject.resolve("vitest/package.json")),
    dependencies: readSnapshot(pathExists(join(project, "node_modules/.package-lock.json"))) ? hashFile(join(project, "node_modules/.package-lock.json")) : null,
    node: [process.execPath, process.version, process.platform, process.arch] };
}

function identity({ project, head, base, settings }) {
  const env = Object.keys(process.env).sort().filter((key) => !scopeVars.has(key)).map((key) => [key, process.env[key]]);
  return digest(JSON.stringify({ project: readSnapshot(canonicalPath(project)), head, base, settings, policy: hashFile(join(project, ".warden/lock.json")),
    tools: verifierIdentity(project), environment: digest(JSON.stringify(env)) }));
}

export function cleanCandidate(cwd, head, snapshot = false) {
  const tracked = mustGit(["status", "--ignore-submodules=none", "--porcelain", "--untracked-files=no"], cwd);
  const untracked = mustGit(["ls-files", "--others", "--exclude-standard", "-z"], cwd).split("\0").filter(Boolean);
  const hidden = mustGit(["ls-files", "-v", "-z"], cwd).split("\0").some((row) => /^[a-zS] /.test(row));
  return !hidden && !tracked && untracked.every((file) => snapshot && file === "node_modules") && mustGit(["rev-parse", "HEAD"], cwd).trim() === head;
}

function secret(dir, create) {
  const path = join(dir, "receipt-key");
  if (!readSnapshot(pathExists(path)) && create) {
    try {
      writeFileSync(path, randomBytes(32), { flag: "wx", mode: 0o600, flush: true });
    } catch (cause) {
      if (cause.code !== "EEXIST") throw cause;
    }
  }
  const info = readSnapshot(existingLinkStatus(path));
  if (!info?.isFile() || (info.mode & 0o077) !== 0 || info.size !== 32) return;
  return readSnapshot(fileBytes(path));
}

function seal(key, id, report) {
  return createHmac("sha256", key).update(id).update(JSON.stringify(report)).digest();
}

function sameFiles(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length && actual.every((file, i) => file === expected[i]);
}

function matchesManifest(report, expected) {
  return report?.outcome === "passed" && report.base === expected.base && report.head === expected.head &&
    report.budgetMs === expected.budgetMs && expected.files.length > 0 && sameFiles(report.files, expected.files) && sameFiles(report.added, expected.added);
}

function expectedBaseScopes({ added, files }, scopes) {
  if (added.length) return added.map((file) => ["base-test", file, "assertion-failed"]);
  const witness = files.indexOf(scopes.at(-1)?.[1]);
  if (witness < 0) return [];
  const inconclusive = new Set(scopes.filter(([phase, , status]) => phase === "base-test" && status === "inconclusive").map(([, file]) => file));
  return files.slice(0, witness + 1).map((file, i) => ["base-test", file, i === witness ? "assertion-failed" : inconclusive.has(file) ? "inconclusive" : "passed"]);
}

export function completeReport(report, expected) {
  if (!matchesManifest(report, expected) || !Array.isArray(report.scopes)) return false;
  const rows = report.scopes;
  if (!rows.every((row) => Number.isFinite(row?.ms) && row.ms >= 0 && row.ms <= expected.budgetMs)) return false;
  const scopes = fileScopes(rows, nativeGroups(expected.settings, expected.project));
  const base = expectedBaseScopes(expected, scopes);
  if (!base.length) return false;
  const planned = [
    ...(expected.build ? [["candidate-build", null, "passed"]] : []),
    ...expected.files.map((file) => ["candidate-test", file, "passed"]),
    ...(expected.build ? [["base-build", null, "passed"]] : []),
    ...base,
  ];
  return JSON.stringify(planned) === JSON.stringify(scopes);
}

export function receiptFor(context, create = false) {
  if (context.settings.test !== "npx vitest run --maxWorkers=2") return;
  const dir = cacheDirectory(context.project, create);
  if (!dir || !cleanCandidate(context.project, context.head)) return;
  const key = secret(dir, create);
  if (!key || !readSnapshot(pathExists(join(context.project, ".warden/lock.json")))) return;
  const budgetMs = JSON.parse(readSnapshot(fileText(join(context.project, ".warden/lock.json"), "utf8"))).guardrails["review-candidate-tests"].budgetMs;
  const id = identity(context);
  const path = join(dir, id + ".json");
  return {
    id,
    clear: () => rmSync(path, { force: true }),
    save(report) {
      const tmp = path + "." + randomBytes(12).toString("hex");
      writeFileSync(tmp, JSON.stringify({ report, mac: seal(key, id, report).toString("hex") }), { mode: 0o600, flush: true });
      renameSync(tmp, path);
    },
    covers(expected) { return Boolean(this.read(expected)); },
    read(expected) {
      try {
        const saved = JSON.parse(readSnapshot(fileText(path, "utf8")));
        if (!saved || typeof saved !== "object") return false;
        const { report, mac } = saved;
        return typeof mac === "string" && /^[a-f0-9]{64}$/.test(mac) &&
          timingSafeEqual(Buffer.from(mac, "hex"), seal(key, id, report)) && completeReport(report, { ...context, ...expected, budgetMs }) ? report : undefined;
      } catch (cause) {
        if (cause.code === "ENOENT" || cause instanceof SyntaxError) return false;
        throw cause;
      }
    },
  };
}
