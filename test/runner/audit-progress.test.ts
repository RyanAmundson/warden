import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { nextCommit, receiptFile } from "../../src/runner/audit-history.js";
import { auditEnrollment } from "../../src/runner/enrollment-audit.js";
import { type Checkpoint, failTier, failedAudit, pendingTiers, startTier } from "../../src/runner/enrollment-checkpoint.js";
import { migrateEnrollment } from "../../src/runner/enrollment-migration.js";
import { type EnrolledProject, readEnrollments, signEnrollment } from "../../src/runner/enrollment-record.js";
import { evidenceFile } from "../../src/runner/evidence.js";

const wardenRoot = resolve(import.meta.dirname, "../..");
const ref = "refs/heads/main";
const program = `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [, , , , tier, , base] = process.argv;
if (tier === "boundary" && readFileSync("log.txt", "utf8").endsWith("stuck")) {
  process.stderr.write("the proof ran past its limit");
  process.exit(2);
}
mkdirSync(process.env.WARDEN_HOME + "/evidence", { recursive: true });
writeFileSync(process.env.WARDEN_HOME + "/evidence/progress.jsonl", JSON.stringify({ kind: "cost", guardrail: "run", at: new Date().toISOString(), tier, base, outcome: "ran", exit: 0 }));
`;

let scratch: string;
let minutes: number;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "warden-progress-")));
  vi.stubEnv("WARDEN_HOME", join(scratch, "home"));
  minutes = 0;
  const start = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => start + minutes * 60_000);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

async function published() {
  const root = join(scratch, "repo");
  mkdirSync(join(root, ".warden"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Progress", "-c", "user.email=progress@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8" }).trim();
  const commit = (text: string, file = "log.txt") => {
    writeFileSync(join(root, file), text);
    git("add", ".");
    git("commit", "-qm", text);
    return git("rev-parse", "HEAD");
  };
  git("init", "-qb", "main");
  writeFileSync(join(root, ".warden/config.yaml"), "project: progress\nbase: main\npacks: []\ntierBudgetMs: { edit: 2000, commit: 10000, boundary: 120000 }\nloopBreakerRepeats: 3\n");
  writeFileSync(join(root, ".warden/baseline.json"), "{}");
  const base = commit("base");
  const { dir } = await migrateEnrollment(root, { ref, from: ref, links: [], data: [], initialBase: base }, wardenRoot);
  const key = join(scratch, "key");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "owner", "-f", key]);
  const signers = join(scratch, "signers");
  writeFileSync(signers, `owner ${readFileSync(`${key}.pub`, "utf8")}`);
  signEnrollment(dir, key);
  const enrolled = readEnrollments().get("progress") as EnrolledProject;
  const executable = join(scratch, "audit.mjs");
  writeFileSync(executable, program);
  const audit = () => auditEnrollment(enrolled, { wardenRoot, executable, signers });
  const completed = (tier: string) => readFileSync(evidenceFile("progress"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((row) => row.tier === tier && row.outcome === "ran").map((row) => [row.base, row.commit]);
  const checkpoint = () => JSON.parse(readFileSync(join(dir, "checkpoint.json"), "utf8")) as Checkpoint;
  return { git, commit, base, enrolled, audit, completed, checkpoint };
}

const pollsClean = async (enrolled: EnrolledProject): Promise<void> => {
  for (let poll = 0; poll < 6; poll++) expect(await failedAudit(enrolled)).toBeUndefined();
};

test("continues at the merge that puts the last audited commit on a side branch", { timeout: 60_000 }, async () => {
  const p = await published();
  const audited = p.commit("audited on main");
  await p.audit();
  p.git("checkout", "-qb", "feature", p.base);
  p.commit("feature work", "feature.txt");
  p.git("merge", "-q", "--no-edit", audited);
  const merge = p.git("rev-parse", "HEAD");
  const latest = p.commit("after the merge");
  p.git("update-ref", ref, latest);
  expect(p.git("rev-list", "--first-parent", latest)).not.toContain(audited);
  await p.audit();
  await p.audit();
  for (const tier of ["edit", "boundary"]) expect(p.completed(tier)).toEqual([[p.base, audited], [audited, merge], [merge, latest]]);
  await pollsClean(p.enrolled);
  unlinkSync(receiptFile(p.enrolled, audited, "boundary"));
  const alerts = [];
  for (let poll = 0; poll < 4; poll++) alerts.push(await failedAudit(p.enrolled));
  expect(alerts.at(-1)).toContain(`historical audit for ${audited}`);
});

test("still reports a ref that no longer holds the last audited commit", { timeout: 60_000 }, async () => {
  const p = await published();
  p.commit("audited");
  await p.audit();
  p.git("checkout", "-qb", "rewritten", p.base);
  p.git("update-ref", ref, p.commit("rewritten"));
  await expect(p.audit()).rejects.toThrow("no longer descends from");
});

test("moves past a commit whose audit never finishes, and checks its changes with the next one", { timeout: 60_000 }, async () => {
  const p = await published();
  const stuck = p.commit("stuck");
  const next = p.commit("next");
  for (; minutes < 3; minutes++) expect(await p.audit()).toBe(minutes === 2);
  expect(p.checkpoint()).toMatchObject({ head: stuck, tiers: { boundary: { failure: { count: 2, ended: 2 } } } });
  expect(await p.audit()).toBe(false);
  expect(p.checkpoint().tiers.boundary?.failure).toMatchObject({ count: 3, ended: 3 });
  const waiting = p.commit("still stuck");
  expect(await p.audit()).toBe(true);
  expect(p.completed("boundary")).toEqual([[p.base, next]]);
  expect(p.completed("edit")).toEqual([[p.base, stuck], [stuck, next]]);
  await p.audit();
  expect(p.checkpoint()).toMatchObject({ head: waiting, tiers: { boundary: { completed: next, failure: { count: 1 } } } });
});

test("names the commits it moved past until a later audit covers them", { timeout: 60_000 }, async () => {
  const p = await published();
  const stuck = p.commit("stuck");
  const second = p.commit("also stuck");
  for (; minutes <= 3; minutes++) await p.audit();
  await p.audit();
  const alert = await failedAudit(p.enrolled);
  expect(alert).toContain(`boundary audit of ${stuck} did not finish in 3 tries`);
  expect(alert).toContain("the proof ran past its limit");
  const fixed = p.commit("fixed");
  for (minutes = 5; minutes < 9; minutes++) await p.audit();
  expect(p.completed("boundary")).toEqual([[p.base, fixed]]);
  expect(p.completed("edit").map(([, commit]) => commit)).toEqual([stuck, second, fixed]);
  expect(p.checkpoint().tiers.boundary?.unfinished).toBeUndefined();
  await pollsClean(p.enrolled);
});

test("waits from the end of a failed try, and never moves on when the audit could not start", { timeout: 60_000 }, async () => {
  const p = await published();
  const commit = p.commit("first");
  const tip = p.commit("second");
  const checkpoint: Checkpoint = { head: commit, base: p.base, tiers: {} };
  const attempt = { e: p.enrolled, checkpoint, path: join(p.enrolled.dir, "checkpoint.json"), commit, cause: "same", base: p.base };
  const pending = () => pendingTiers(checkpoint, { commit, cause: "same", once: false, now: Date.now() });
  for (const tier of ["edit", "boundary"] as const) {
    const state = await startTier(attempt, tier);
    minutes += 5;
    failTier(attempt, state, { message: "no space left", ended: false });
  }
  expect(pending()).toEqual(["edit"]);
  minutes += 1;
  expect(pending()).toEqual(["edit", "boundary"]);
  for (const state of Object.values(checkpoint.tiers)) for (let i = 0; i < 9; i++) failTier(attempt, state, { message: "no space left", ended: false });
  expect(await nextCommit({ e: p.enrolled, checkpoint, commit: tip, signal: undefined })).toBe(commit);
});
