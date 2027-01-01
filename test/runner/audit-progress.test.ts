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
writeFileSync(process.env.WARDEN_HOME + "/evidence/progress.jsonl", JSON.stringify({ kind: "cost", guardrail: "run", at: new Date().toISOString(), tier, base, outcome: "ran", exit: 0, ...(readFileSync("log.txt", "utf8") === "finding" ? { result: "fail", failedRules: ["some-rule"] } : {}) }));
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

test("audits the commit that replaces an audited one on a local branch", { timeout: 60_000 }, async () => {
  const p = await published();
  const kept = p.commit("kept");
  await p.audit();
  const replaced = p.commit("replaced");
  await p.audit();
  p.git("reset", "-q", "--hard", kept);
  const replacement = p.commit("replacement");
  const latest = p.commit("latest");
  expect(await p.audit()).toBe(true);
  expect(await p.audit()).toBe(true);
  for (const tier of ["edit", "boundary"]) {
    expect(p.completed(tier)).toEqual([[p.base, kept], [kept, replaced], [kept, replacement], [replacement, latest]]);
  }
  expect(p.checkpoint()).toMatchObject({ first: kept, head: latest });
  await pollsClean(p.enrolled);
});

test("starts again from the signed start when every audited commit is replaced, even after Git deletes them", { timeout: 60_000 }, async () => {
  const p = await published();
  p.commit("replaced");
  await p.audit();
  p.git("reset", "-q", "--hard", p.base);
  const replacement = p.commit("replacement");
  p.git("reflog", "expire", "--expire=now", "--all");
  p.git("gc", "-q", "--prune=now");
  expect(await p.audit()).toBe(true);
  for (const tier of ["edit", "boundary"]) expect(p.completed(tier).at(-1)).toEqual([p.base, replacement]);
  expect(p.checkpoint()).toMatchObject({ first: replacement, head: replacement });
  await pollsClean(p.enrolled);
});

test("goes back for each tier separately when a replaced commit never finished one of them", { timeout: 60_000 }, async () => {
  const p = await published();
  const kept = p.commit("kept");
  await p.audit();
  p.commit("stuck");
  await p.audit();
  p.git("reset", "-q", "--hard", kept);
  const replacement = p.commit("replacement");
  expect(await p.audit()).toBe(true);
  expect(p.completed("boundary")).toEqual([[p.base, kept], [kept, replacement]]);
  expect(p.completed("edit").at(-1)).toEqual([kept, replacement]);
  await pollsClean(p.enrolled);
});

test("has nothing to audit when a local branch moves back to an audited commit", { timeout: 60_000 }, async () => {
  const p = await published();
  const kept = p.commit("kept");
  await p.audit();
  p.commit("stuck");
  await p.audit();
  expect(await failedAudit(p.enrolled)).toContain("the proof ran past its limit");
  p.git("reset", "-q", "--hard", kept);
  expect(await p.audit()).toBe(true);
  expect(p.completed("edit")).toHaveLength(2);
  expect(p.checkpoint()).toMatchObject({ head: kept });
  await pollsClean(p.enrolled);
});

test("drops the alerts of the commits a local branch moved back from", { timeout: 60_000 }, async () => {
  const p = await published();
  const kept = p.commit("finding");
  await p.audit();
  p.commit("first waiting");
  p.commit("second waiting");
  await p.audit();
  p.git("reset", "-q", "--hard", kept);
  await p.audit();
  minutes = 10;
  await p.audit();
  const findings = ["edit", "boundary"].map((tier) => `Review ${tier} audit findings for ${kept} in some-rule`).join(". ");
  expect(await failedAudit(p.enrolled)).toBe(findings);
  p.commit("stuck");
  await p.audit();
  p.git("reset", "-q", "--hard", p.base);
  expect(await p.audit()).toBe(true);
  await pollsClean(p.enrolled);
  const next = p.commit("next");
  expect(await p.audit()).toBe(true);
  for (const tier of ["edit", "boundary"]) expect(p.completed(tier).at(-1)).toEqual([p.base, next]);
  await pollsClean(p.enrolled);
});

test("keeps a tampering alert after a local branch moves back, until the signed policy returns", { timeout: 60_000 }, async () => {
  const p = await published();
  const kept = p.commit("kept");
  await p.audit();
  const policy = join(p.enrolled.dir, "policy", "config.yaml");
  const signed = readFileSync(policy, "utf8");
  for (const target of [kept, p.base]) {
    writeFileSync(policy, `${signed}# changed\n`);
    p.commit("under a changed policy");
    expect(await p.audit()).toBe(false);
    p.git("reset", "-q", "--hard", target);
    await p.audit();
    expect(await failedAudit(p.enrolled)).toContain("differs from what its owner signed");
    writeFileSync(policy, signed);
    expect(await p.audit()).toBe(true);
    await pollsClean(p.enrolled);
  }
});

test.each(["missing", "damaged"])("audits from the signed start when the receipt of a replaced commit is %s", { timeout: 60_000 }, async (state) => {
  const p = await published();
  const kept = p.commit("kept");
  await p.audit();
  const replaced = p.commit("replaced");
  await p.audit();
  const receipt = receiptFile(p.enrolled, replaced, "edit");
  if (state === "missing") unlinkSync(receipt);
  else writeFileSync(receipt, "{damaged");
  p.git("reset", "-q", "--hard", kept);
  const replacement = p.commit("replacement");
  for (let round = 0; round < 2; round++) expect(await p.audit()).toBe(true);
  expect(p.completed("edit").slice(2)).toEqual([[p.base, kept], [kept, replacement]]);
  expect(p.completed("boundary").slice(2)).toEqual([[kept, replacement]]);
});

test("still reports a local branch that no longer holds the signed start", { timeout: 60_000 }, async () => {
  const p = await published();
  p.commit("audited");
  await p.audit();
  p.git("checkout", "-q", "--orphan", "unrelated");
  p.git("update-ref", ref, p.commit("unrelated"));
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
