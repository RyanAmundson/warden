import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { serve } from "../../src/cli/daemon.js";
import { approvedEnrollmentDir, enrollmentReview, signReviewedEnrollment, stagedEnrollmentDir } from "../../src/cli/enrollment-signing.js";
import { recoverPackInstallations } from "../../src/cli/pack-activation.js";
import { type Evidence, appendEvidence, evidenceFile, readEvidence, withInputEvidence } from "../../src/runner/evidence.js";
import { auditExecution } from "../../src/runner/sources/audit-execution.js";
import { auditEnrollment } from "../../src/runner/enrollment-audit.js";
import { checkCandidate } from "../../src/runner/enrollment-candidate.js";
import { enrollmentTampering, enrollmentManifest, readEnrollments, signEnrollment, writeEnrollmentSignature } from "../../src/runner/enrollment-record.js";
import { compileEnrollment, migrateEnrollment } from "../../src/runner/enrollment-migration.js";

vi.setConfig({ testTimeout: 60_000 });

const wardenRoot = resolve(import.meta.dirname, "../..");
const ref = "refs/remotes/origin/main";
const config = `project: sample
base: origin/main
packs: []
tierBudgetMs: { edit: 2000, commit: 10000, boundary: 120000 }
loopBreakerRepeats: 3
`;
const baseline = { "warden-a": { "src/a.ts": 3, "src/b.ts": 2 }, "warden-b": { "src/a.ts": 4 } };

let scratch: string;
let home: string | undefined;
beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "warden-enrollment-test-")));
  home = process.env.WARDEN_HOME;
  process.env.WARDEN_HOME = join(scratch, "home");
});
afterEach(() => {
  if (home === undefined) delete process.env.WARDEN_HOME;
  else process.env.WARDEN_HOME = home;
  rmSync(scratch, { recursive: true, force: true });
});

function fixture(format = "sha1") {
  const root = join(scratch, "repo");
  mkdirSync(join(root, ".warden"), { recursive: true });
  mkdirSync(join(root, "plugin"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
  git("init", "--quiet", "--object-format", format, "-b", "main");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Fixture");
  git("config", "core.hooksPath", join(scratch, "no-hooks"));
  writeFileSync(join(root, ".warden", "config.yaml"), config);
  writeFileSync(join(root, ".warden", "baseline.json"), JSON.stringify(baseline));
  writeFileSync(join(root, "plugin", "contracts.lock.json"), '{"from":"repo"}');
  const source = join(root, "example.txt");
  const commit = (content: string) => {
    writeFileSync(source, content);
    git("add", ".");
    git("commit", "--quiet", "-m", content);
    return git("rev-parse", "HEAD");
  };
  const key = join(scratch, "owner");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "owner", "-f", key]);
  const signers = join(scratch, "signers");
  writeFileSync(signers, `owner ${readFileSync(`${key}.pub`, "utf8")}`);
  const state = () => [git("status", "--porcelain", "--ignored"), git("for-each-ref"), readdirSync(root).sort().join(",")];
  return { root, git, commit, key, signers, source, state };
}

const fakeAudit = (scratchDir: string) => {
  const executable = join(scratchDir, "audit.mjs");
  writeFileSync(executable, `import { chmodSync, existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const [, , command, , tier, , base] = process.argv;
if (command !== "audit") process.exit(23);
if (process.env.WARDEN_TEST_FAILED_TIER === tier) {
  process.stderr.write("fixture refused");
  process.exit(17);
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
if (git("status", "--porcelain", "--untracked-files=no")) process.exit(24);
if (git("rev-parse", "HEAD^") !== base) process.exit(25);
const evidence = process.env.WARDEN_HOME + "/evidence";
mkdirSync(evidence, { recursive: true });
writeFileSync(evidence + "/sample.jsonl", JSON.stringify({
  kind: "cost", guardrail: "run", at: new Date().toISOString(), tier, base, outcome: "ran", exit: 0,
  detail: readFileSync("example.txt", "utf8"),
  policy: readFileSync(".warden/config.yaml", "utf8"),
  data: readFileSync("plugin/contracts.lock.json", "utf8"),
  leaked: [".warden/extra.txt", "plugin/other.lock.json"].filter((file) => existsSync(file)),
}));
`);
  return executable;
};

const enroll = async (f: ReturnType<typeof fixture>, links: string[] = []) => {
  f.git("update-ref", ref, "HEAD");
  const migrated = await migrateEnrollment(f.root, { ref, from: "main", data: ["plugin/*.lock.json"], links }, wardenRoot);
  const enrolled = readEnrollments().get("sample");
  if (enrolled === undefined) throw new Error("not enrolled");
  return { migrated, enrolled };
};

const auditProgramText = (dir: string) => readFileSync(fakeAudit(dir), "utf8");

const lockedBy = (dir: string, version: string) => {
  const file = join(dir, "policy", "lock.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), warden: version }));
};

const olderRelease = (version: string) => {
  const repo = join(scratch, "release");
  mkdirSync(join(repo, "bin"), { recursive: true });
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "warden", version, type: "module" }));
  writeFileSync(join(repo, "bin", "warden.js"), auditProgramText(scratch));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", `core.hooksPath=${join(scratch, "no-hooks")}`, ...args], { cwd: repo });
  git("init", "--quiet", "-b", "main");
  git("add", ".");
  git("commit", "--quiet", "-m", version);
  git("tag", `v${version}`);
  return { repo, releases: `git+file://${repo}` };
};

const checkpointOf = (dir: string) => JSON.parse(readFileSync(join(dir, "checkpoint.json"), "utf8"));

const receipts = () => readFileSync(join(process.env.WARDEN_HOME as string, "evidence", "sample.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);

test.each(["unsubscribe", "abort"] as const)("stops the audit child on %s", async (cancel) => {
  const ready = join(scratch, "ready");
  const stopped = join(scratch, "stopped");
  const script = `const {writeFileSync} = require("node:fs");
process.on("SIGTERM", () => { writeFileSync(process.argv[2], "stopped"); process.exit(0); });
writeFileSync(process.argv[1], "ready");
setTimeout(() => process.exit(1), 10_000);`;
  const abort = new AbortController();
  const error = vi.fn();
  const subscription = auditExecution({ args: ["-e", script, ready, stopped], checkout: scratch, auditHome: scratch, project: "sample", signal: abort.signal }).subscribe({ error });
  try {
    await vi.waitFor(() => expect(existsSync(ready)).toBe(true));
    if (cancel === "abort") abort.abort();
    else subscription.unsubscribe();
    await vi.waitFor(() => expect(existsSync(stopped)).toBe(true));
    await vi.waitFor(() => expect(subscription.closed).toBe(true));
    expect(error).toHaveBeenCalledTimes(cancel === "abort" ? 1 : 0);
  } finally {
    subscription.unsubscribe();
  }
});

test("reviews and signs only the staged enrollment, rejecting changes during approval", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  const trust = join(scratch, "trust_signers");
  const key = join(scratch, "protected-owner");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "disposable-fixture-passphrase", "-f", key]);
  writeFileSync(trust, `owner ${readFileSync(`${key}.pub`, "utf8")}`);
  expect(enrollmentReview(enrolled, scratch)).toEqual({ ref, stage: null });
  const stage = stagedEnrollmentDir(enrolled);
  cpSync(enrolled.dir, stage, { recursive: true });
  const file = join(stage, "policy", "config.yaml");
  writeFileSync(file, config + "# prepared\n");
  const enrollmentFile = join(stage, "enrollment.json");
  const enrollment = JSON.parse(readFileSync(enrollmentFile, "utf8"));
  writeFileSync(enrollmentFile, JSON.stringify({ ...enrollment, reportAdapters: ["extra-reporter"] }));
  const review = enrollmentReview(enrolled, scratch);
  expect(review.stage).toMatchObject({
    verified: false,
    settings: [{ change: "Added", name: "reportAdapters", after: ["extra-reporter"] }],
    files: [{ change: "Changed", name: "policy/config.yaml", before: { text: config }, after: { text: config + "# prepared\n" } }],
  });
  writeFileSync(file, config + "# different\n");
  expect(enrollmentReview(enrolled, scratch).stage?.files[0]?.after).toMatchObject({ text: config + "# different\n" });
  writeFileSync(file, config + "# prepared\n");
  const dashboard = await serve(wardenRoot, 0, { enrolledAudits: false });
  try {
    const origin = `http://127.0.0.1:${dashboard.port}`;
    const url = `${origin}/api/enrollment-signing?project=sample`;
    expect(await (await fetch(url)).json()).toMatchObject({ stage: { revision: review.stage?.revision } });
    const post = (site: string) => fetch(url, {
      method: "POST", headers: { origin: site, "content-type": "application/json" },
      body: JSON.stringify({ revision: "stale" }),
    });
    expect((await post("https://example.test")).status).toBe(403);
    expect((await post(origin)).status).toBe(409);
  } finally {
    await dashboard.close();
  }
  const approve = async (text: string) => {
    const message = join(scratch, "reviewed");
    writeFileSync(message, text);
    execFileSync("ssh-keygen", ["-q", "-Y", "sign", "-P", "disposable-fixture-passphrase", "-f", key, "-n", "warden-enrollment", message]);
    return readFileSync(`${message}.sig`, "utf8");
  };
  await expect(signReviewedEnrollment(enrolled, scratch, "stale", { sign: approve, key })).rejects.toThrow("Review the current changes");
  await expect(signReviewedEnrollment(enrolled, scratch, review.stage?.revision, { key, sign: async () => {
    writeFileSync(file, config + "# different\n");
    return "unexpected signature";
  } })).rejects.toThrow("changed while you were signing");
  expect(existsSync(join(stage, "signed.json"))).toBe(false);
  writeFileSync(file, config + "# prepared\n");
  const moved = stage + "-moved";
  try {
    await expect(signReviewedEnrollment(enrolled, scratch, review.stage?.revision, { key, sign: async () => {
      renameSync(stage, moved);
      symlinkSync(enrolled.dir, stage);
      return "unexpected signature";
    } })).rejects.toThrow("requires regular files and directories");
    expect(existsSync(join(enrolled.dir, "signed.json"))).toBe(false);
  } finally {
    if (existsSync(moved)) {
      unlinkSync(stage);
      renameSync(moved, stage);
    }
  }
  const result = await signReviewedEnrollment(enrolled, scratch, review.stage?.revision, { sign: approve, key });
  expect(result.stage).toMatchObject({ verified: true, revision: review.stage?.revision });
  expect(existsSync(join(stage, "signed.json"))).toBe(false);
  const approved = approvedEnrollmentDir(enrolled, review.stage!.revision);
  expect(enrollmentTampering(approved, trust)).toEqual([]);
  expect(enrollmentReview(enrolled, scratch).stage?.verified).toBe(true);
  expect(existsSync(join(enrolled.dir, "signed.json"))).toBe(false);
  expect(readFileSync(join(enrolled.dir, "policy", "config.yaml"), "utf8")).toBe(config);
});

test("signs, runs, and shows Collection Folders findings on the published snapshot", { timeout: 120_000 }, async () => {
  const f = fixture();
  const dir = join(f.root, "src", "[widgets]");
  mkdirSync(join(dir, "button"), { recursive: true });
  mkdirSync(join(dir, "card"), { recursive: true });
  for (const item of ["button", "card"]) writeFileSync(join(dir, item, "index.ts"), "export {};\n");
  writeFileSync(join(dir, "notes.ts"), "export {};\n");
  f.commit("known loose file in a collection");
  const commit = f.commit("unrelated head");
  const { enrolled } = await enroll(f);
  signEnrollment(enrolled.dir, f.key);
  execFileSync("ssh-keygen", ["-p", "-P", "", "-N", "practice-only-passphrase", "-f", f.key]);
  cpSync(enrolled.dir, stagedEnrollmentDir(enrolled), { recursive: true });
  const runtime = join(scratch, "runtime");
  mkdirSync(runtime);
  for (const path of ["packs", "bin", "web", "package.json", "allowed_signers"]) symlinkSync(join(wardenRoot, path), join(runtime, path));
  cpSync(f.signers, join(runtime, "trust_signers"));

  const dashboard = await serve(runtime, 0, { enrolledAudits: false });
  try {
    const origin = `http://127.0.0.1:${dashboard.port}`;
    const get = async (path: string) => (await fetch(`${origin}/api/${path}?project=sample`)).json();
    const post = (path: string, body: object) => fetch(`${origin}/api/${path}?project=sample`, {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const review = () => get("pack-activation");
    const apply = async (revision: string) => {
      const approved = approvedEnrollmentDir(enrolled, revision);
      cpSync(join(process.env.WARDEN_HOME as string, "staged-pack-enrollments", basename(enrolled.dir)), approved, { recursive: true });
      const text = enrollmentManifest(approved);
      const message = join(scratch, `collection-review-${revision}`);
      writeFileSync(message, text);
      execFileSync("ssh-keygen", ["-q", "-Y", "sign", "-P", "practice-only-passphrase", "-f", f.key, "-n", "warden-enrollment", message]);
      writeEnrollmentSignature(approved, text, readFileSync(`${message}.sig`, "utf8"));
      const response = await post("pack-activation", { revision });
      expect(await response.json()).toEqual({ changed: true });
    };

    const configPath = join(enrolled.dir, "policy", "config.yaml");
    const old = readFileSync(configPath, "utf8");
    const unrelated = (await get("enrollment-signing")).stage.revision;
    const prepare = async () => {
      const { revision } = await get("project-checks");
      const prepared = await post("packs", { revision, changes: [{ id: "collection-folders", enabled: true }] });
      expect(await prepared.json()).toEqual({ changed: true });
      return (await review()).stage.revision;
    };
    const activate = async () => {
      const revision = await prepare();
      expect(readFileSync(configPath, "utf8")).toBe(old);
      expect(await get("pack-activation")).toMatchObject({ stage: { revision, verified: false }, change: { enabled: true } });
      await apply(revision);
    };
    const discarded = await prepare();
    expect(await (await post("pack-activation", { revision: discarded, discard: true })).json()).toEqual({ changed: false });
    expect((await review()).stage).toBeNull();
    await activate();
    const first = await get("pack-activation");
    expect(first).toMatchObject({ stage: null, receipt: { commit, result: "fail", guardrails: 5,
      failures: [{ file: "src/[widgets]/notes.ts", guardrail: "warden-collection-holds-only-folders" }] } });
    expect(first.receipt.failedRules).toEqual(["warden-collection-holds-only-folders"]);
    expect(await get("failures")).toMatchObject({ findings: [], problems: [] });
    const details = await (await fetch(`${origin}/api/runs?project=sample&run=${first.receipt.run}`)).json();
    expect(details.runs[0].ruleDetails["warden-collection-holds-only-folders"].description).toContain("never loose files");
    expect(await get("project-checks")).toMatchObject({ packs: expect.arrayContaining([{ id: "collection-folders", on: true, required: false }]) });
    expect((await get("enrollment-signing")).stage.revision).toBe(unrelated);
    expect(enrollmentTampering(enrolled.dir, join(runtime, "trust_signers"))).toEqual([]);

    const { revision } = await get("project-checks");
    expect(await (await post("packs", { revision, changes: [{ id: "collection-folders", enabled: false }] })).json()).toEqual({ changed: true });
    await apply((await review()).stage.revision);
    unlinkSync(join(dir, "notes.ts"));
    const clean = f.commit("clean collection");
    f.git("update-ref", ref, clean);
    const enable = await prepare();
    await apply(enable);
    const latest = (await review()).receipt as Evidence;
    expect(latest).toMatchObject({ commit: clean, result: "pass", guardrails: 5 });

    const name = basename(enrolled.dir);
    const journal = join(process.env.WARDEN_HOME as string, "pack-install", name);
    const backup = join(journal, "previous");
    mkdirSync(journal, { recursive: true });
    renameSync(enrolled.dir, backup);
    recoverPackInstallations();
    expect(enrollmentTampering(enrolled.dir, join(runtime, "trust_signers"))).toEqual([]);
    expect(existsSync(journal)).toBe(false);

    const receiptLog = evidenceFile("sample");
    writeFileSync(receiptLog, readFileSync(receiptLog, "utf8").split("\n")
      .filter((line) => !line.includes(latest.run as string)).join("\n"));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      mkdirSync(journal);
      cpSync(enrolled.dir, backup, { recursive: true });
      writeFileSync(join(journal, "receipt.json"), JSON.stringify(latest));
      recoverPackInstallations();
      expect(readEvidence("sample").filter((event) => event.run === latest.run)).toHaveLength(1);
      expect(existsSync(journal)).toBe(false);
    }
  } finally {
    await dashboard.close();
  }
});

test("migrates an in-repo enrollment into WARDEN_HOME with the same baseline counts and leaves the repository as it was", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  f.git("update-ref", ref, "HEAD");
  const before = f.state();
  const { migrated, enrolled } = await enroll(f);
  expect(migrated).toMatchObject({ project: "sample", gaps: 9, sourceGaps: 9 });
  expect(JSON.parse(readFileSync(join(enrolled.dir, "policy", "baseline.json"), "utf8"))).toEqual(baseline);
  expect(readFileSync(join(enrolled.dir, "data", "plugin", "contracts.lock.json"), "utf8")).toBe('{"from":"repo"}');
  expect(JSON.parse(readFileSync(join(enrolled.dir, "policy", "lock.json"), "utf8"))).toMatchObject({ config: { project: "sample" } });
  expect(enrolled).toMatchObject({ project: "sample", root: f.root, ref, data: ["plugin/*.lock.json"], links: [] });
  expect(f.state()).toEqual(before);
});

test("audits the enrolled ref in a temporary checkout that holds only the enrolled policy and data, and writes nothing to the repository", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  writeFileSync(join(enrolled.dir, "policy", "config.yaml"), `${config}# enrolled\n`);
  writeFileSync(join(enrolled.dir, "data", "plugin", "contracts.lock.json"), '{"from":"warden home"}');
  signEnrollment(enrolled.dir, f.key);
  const base = f.git("rev-parse", "HEAD");
  writeFileSync(join(f.root, ".warden", "config.yaml"), "project: repo-policy\n");
  writeFileSync(join(f.root, "plugin", "contracts.lock.json"), '{"from":"repo edit"}');
  const first = f.commit("published");
  f.git("update-ref", ref, first);
  const next = f.commit("next");
  writeFileSync(f.source, "dirty");
  const before = f.state();
  const opts = { wardenRoot, executable: fakeAudit(scratch), signers: f.signers, once: true };
  expect(await auditEnrollment(enrolled, opts)).toBe(true);
  const common = { root: f.root, ref, packs: [], trigger: "main audit", exit: 0, policy: `${config}# enrolled\n`, data: '{"from":"warden home"}' };
  expect(receipts()).toMatchObject([
    { ...common, tier: "edit", detail: "published", commit: first, base },
    { ...common, tier: "boundary", detail: "published", commit: first, base },
  ]);
  f.git("update-ref", ref, next);
  const moved = f.state();
  expect(await auditEnrollment(enrolled, opts)).toBe(true);
  expect(receipts().slice(2)).toMatchObject([
    { ...common, tier: "edit", detail: "next", commit: next, base: first },
    { ...common, tier: "boundary", detail: "next", commit: next, base: first },
  ]);
  expect(f.state()).toEqual(moved);
  expect(before[0]).toBe(moved[0]);
  expect(readFileSync(f.source, "utf8")).toBe("dirty");
  f.git("update-ref", ref, base);
  await expect(auditEnrollment(enrolled, opts)).rejects.toThrow("no longer descends from");
  expect(receipts()).toHaveLength(4);
});

test("records the signed plugin input used by a published audit", { timeout: 30_000 }, async () => {
  const f = fixture();
  const lock = "plugin/contracts.lock.json";
  writeFileSync(join(f.root, ".warden", "config.yaml"), config.replace("packs: []", [
    "packs:",
    "  - id: plugin-compliance",
    "    paths: ['**/*']",
    "    settings: { plugins: [plugin] }",
  ].join("\n")));
  writeFileSync(join(f.root, lock), "{}");
  writeFileSync(join(f.root, "plugin", "plugin.ts"), "export const plugin = { manifest: { id: 'sample', features: [] }, main: () => {} };");
  f.commit("enrolled");
  const { enrolled } = await enroll(f, ["plugin"]);
  signEnrollment(enrolled.dir, f.key);
  writeFileSync(join(f.root, lock), "[malformed checkout lock");
  f.git("update-ref", ref, f.commit("published"));

  expect(await auditEnrollment(enrolled, { wardenRoot, signers: f.signers, once: true })).toBe(true);
  const receipt = readEvidence("sample").find((row) => row.tier === "boundary" && row.kind === "cost");
  expect(receipt).toMatchObject({ hasInputEvidence: true });
  expect(receipt?.inputs).toBeUndefined();
  const input = receipt && withInputEvidence("sample", receipt).inputs?.find(({ rule }) => rule === "warden-pq-interop-11");
  expect(input?.settings).toContainEqual(expect.objectContaining({
    name: "plugins", value: ["plugin"], source: "config", sourcePath: join(enrolled.dir, "policy", "config.yaml"), validation: "passed",
  }));
  expect(input?.files).toContainEqual(expect.objectContaining({
    path: lock, source: "signed enrollment", originPath: join(enrolled.dir, "data", lock), outcome: "used",
  }));
  expect(input?.files).toContainEqual(expect.objectContaining({ path: "plugin/plugin.ts", source: "commit" }));
  expect(input?.validation).toContainEqual({ path: lock, check: "Published contract fingerprints", outcome: "passed" });
});

test("runs the real warden audit against a migrated, signed enrollment", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  signEnrollment(enrolled.dir, f.key);
  f.git("update-ref", ref, f.commit("published"));
  const before = f.state();
  expect(await auditEnrollment(enrolled, { wardenRoot, signers: f.signers, once: true })).toBe(true);
  expect(receipts().filter((r) => r.kind === "cost")).toMatchObject([
    { tier: "edit", exit: 0, root: f.root, ref, trigger: "main audit" },
    { tier: "boundary", exit: 0, root: f.root, ref, trigger: "main audit" },
  ]);
  expect(receipts().every((r) => r.outcome !== "error" && r.outcome !== "tampered")).toBe(true);
  expect(f.state()).toEqual(before);
});

test.each(["sha1", "sha256"])("checks a contributed rule on exact %s commits without enrolling a linked checkout", { timeout: 120_000 }, async (format) => {
  const f = fixture(format);
  const base = f.commit("enrolled");
  const { enrolled } = await enroll(f);
  const policy = join(enrolled.dir, "policy");
  const pack = join(policy, "packs", "fixture-pack");
  mkdirSync(pack, { recursive: true });
  writeFileSync(join(policy, "config.yaml"), config.replace("packs: []", "packs: [{ id: fixture-pack, paths: [\"**/*\"] }]"));
  writeFileSync(join(pack, "pack.yaml"), `id: fixture-pack
layer: 10
terms: []
practices:
  - id: fixture-layout
    statement: Tracked files must stay out of unclassified folders.
    terms: []
    paths: []
    conflictsWith: []
    guardrails:
      - id: fixture-source-layout
        kind: lint
        runs: [boundary]
        budgetMs: 5000
        version: 1
        implementation: "fs:fixture-pack/layout"
        scope: project
        mustPass: { "src/ok.js": "export {}" }
        mustFail: { "unexpected/bad.js": "export {}" }
`);
  writeFileSync(join(pack, "fs.js"), `export default {
    layout({ files }) {
      return files.filter((file) => file.startsWith("unexpected/")).map((file) => ({ file, message: "Unclassified source." }));
    }
  };`);
  await compileEnrollment(enrolled.dir, wardenRoot);
  signEnrollment(enrolled.dir, f.key);
  const good = f.commit("valid");
  mkdirSync(join(f.root, "unexpected"));
  writeFileSync(join(f.root, "unexpected", "bad.js"), "export {}");
  const bad = f.commit("invalid");
  const linked = join(scratch, "linked");
  f.git("worktree", "add", "--detach", linked, good);
  writeFileSync(join(linked, "example.txt"), "dirty linked checkout");
  const opts = { wardenRoot, signers: f.signers };
  const run = (candidate: string, rule = "fixture-source-layout") =>
    checkCandidate({ project: "sample", ref, base, candidate, rule }, linked, opts);
  const unrelated = join(enrolled.dir, "..", "unrelated");
  mkdirSync(unrelated);
  writeFileSync(join(unrelated, "enrollment.json"), '{"project":"unrelated"}');
  expect(await run(good)).toMatchObject({ version: 1, base, candidate: good, result: "pass" });
  expect(await checkCandidate({ project: "unrelated", ref, base, candidate: good, rule: "fixture-source-layout" }, linked, opts)).toMatchObject({ result: "error" });
  expect(await run(bad)).toMatchObject({ base, candidate: bad, result: "fail", findings: [{ file: "unexpected/bad.js" }] });
  expect(await run(bad, "unknown-rule")).toMatchObject({ result: "error" });
  expect(await run("HEAD")).toMatchObject({ result: "error" });
  expect(await checkCandidate({ project: "sample", ref, base, candidate: good, rule: "fixture-source-layout" }, scratch, opts)).toMatchObject({ result: "error" });
  expect(await checkCandidate({ project: "sample", ref, base, candidate: good, rule: "fixture-source-layout" }, linked, { ...opts, executable: "/missing-warden" })).toMatchObject({ result: "error" });
  expect(existsSync(join(enrolled.dir, "checkpoint.json"))).toBe(false);
  expect(existsSync(join(process.env.WARDEN_HOME as string, "evidence"))).toBe(false);
  expect(readFileSync(join(linked, "example.txt"), "utf8")).toBe("dirty linked checkout");
  expect(f.git("rev-parse", ref)).toBe(base);
  const bin = join(scratch, "bin");
  mkdirSync(bin);
  const keygen = execFileSync("sh", ["-c", "command -v ssh-keygen"], { encoding: "utf8" }).trim();
  const path = process.env.PATH;
  const mutation = join(bin, "ssh-keygen");
  writeFileSync(mutation, `#!/bin/sh
"${keygen}" "$@" || exit $?
if [ "$1 $2" = "-Y verify" ]; then
  printf '%s\n' 'export default { layout: () => [] };' > "${join(pack, "fs.js")}"
fi
`);
  chmodSync(mutation, 0o755);
  process.env.PATH = `${bin}:${path}`;
  try {
    expect(await run(bad)).toMatchObject({ result: "fail", findings: [{ file: "unexpected/bad.js" }] });
  } finally {
    process.env.PATH = path;
  }
  writeFileSync(join(pack, "fs.js"), "export default { layout: () => [] };");
  expect(await run(bad)).toMatchObject({ result: "error", message: expect.stringContaining("Invalid enrollment") });
  const externalPolicy = join(scratch, "external-policy");
  renameSync(policy, externalPolicy);
  symlinkSync(externalPolicy, policy);
  expect(await run(bad)).toMatchObject({ result: "error", message: expect.stringContaining("regular files and directories") });
});

test("reports a tampered enrollment instead of auditing it, and accepts a lowered baseline without a new signature", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  const { dir } = enrolled;
  const executable = fakeAudit(scratch);
  const opts = { wardenRoot, executable, signers: f.signers, once: true };
  f.git("update-ref", ref, f.commit("published"));
  expect(enrollmentTampering(dir, f.signers)).toMatchObject([{ detail: "unsigned" }]);
  expect(await auditEnrollment(enrolled, opts)).toBe(false);
  expect(receipts()).toMatchObject([
    { kind: "tampered", detail: "unsigned", ref },
    { kind: "cost", tier: "edit", outcome: "tampered", exit: 0, next: expect.stringContaining("warden enroll sign") },
    { kind: "cost", tier: "boundary", outcome: "tampered", exit: 0 },
  ]);
  expect(await auditEnrollment(enrolled, opts)).toBe(false);
  expect(receipts()).toHaveLength(3);

  const stranger = join(scratch, "stranger");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "stranger", "-f", stranger]);
  signEnrollment(dir, stranger);
  expect(enrollmentTampering(dir, f.signers)).toMatchObject([{ detail: "untrusted-signature" }]);

  signEnrollment(dir, f.key);
  expect(enrollmentTampering(dir, f.signers)).toEqual([]);
  const file = join(dir, "policy", "baseline.json");
  writeFileSync(file, JSON.stringify({ "warden-a": { "src/a.ts": 1 }, "warden-b": { "src/a.ts": 4 } }));
  expect(enrollmentTampering(dir, f.signers)).toEqual([]);
  expect(await auditEnrollment(enrolled, opts)).toBe(true);
  expect(receipts().slice(3)).toMatchObject([{ tier: "edit", outcome: "ran" }, { tier: "boundary", outcome: "ran" }]);
  f.git("update-ref", ref, f.commit("after the lowered baseline"));
  writeFileSync(file, JSON.stringify({ ...baseline, "warden-b": { "src/a.ts": 5 } }));
  expect(enrollmentTampering(dir, f.signers)).toEqual([{ file, detail: "loosened", guardrail: "warden-b" }]);
  writeFileSync(file, JSON.stringify({ ...baseline, "warden-c": { "src/c.ts": 1 } }));
  expect(enrollmentTampering(dir, f.signers)).toEqual([{ file, detail: "loosened", guardrail: "warden-c" }]);
  writeFileSync(file, JSON.stringify({ "warden-a": { "src/a.ts": "3" } }));
  expect(enrollmentTampering(dir, f.signers)).toEqual([{ file, detail: "changed" }]);
  writeFileSync(file, JSON.stringify(baseline));
  writeFileSync(join(dir, "policy", "config.yaml"), config.replace("packs: []", "packs: []\nmode: audit"));
  writeFileSync(join(dir, "data", "plugin", "extra.lock.json"), "{}");
  rmSync(join(dir, "data", "plugin", "contracts.lock.json"));
  expect(enrollmentTampering(dir, f.signers).map((t) => [t.file.slice(dir.length + 1), t.detail])).toEqual([
    ["data/plugin/contracts.lock.json", "removed"],
    ["data/plugin/extra.lock.json", "added"],
    ["policy/config.yaml", "changed"],
  ]);
  const enrollmentFile = join(dir, "enrollment.json");
  writeFileSync(enrollmentFile, JSON.stringify({ ...JSON.parse(readFileSync(enrollmentFile, "utf8")), data: [] }));
  expect(enrollmentTampering(dir, f.signers)[0]).toEqual({ file: enrollmentFile, detail: "changed" });
  expect(await auditEnrollment(readEnrollments().get("sample")!, opts)).toBe(false);
  expect(receipts().slice(5)[0]).toMatchObject({ kind: "tampered", detail: "changed", file: enrollmentFile });
  expect(receipts().filter((r) => r.outcome === "ran")).toHaveLength(2);
});

test("keeps repository files that differ from the enrolled paths only in case out of the checkout", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  signEnrollment(enrolled.dir, f.key);
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: f.root, input: "planted", encoding: "utf8" }).trim();
  for (const path of [".WARDEN/extra.txt", "Plugin/other.lock.json"]) f.git("update-index", "--add", "--cacheinfo", `100644,${blob},${path}`);
  f.git("commit", "--quiet", "-m", "case collisions");
  f.git("update-ref", ref, f.git("rev-parse", "HEAD"));
  expect(await auditEnrollment(enrolled, { wardenRoot, executable: fakeAudit(scratch), signers: f.signers, once: true })).toBe(true);
  expect(receipts()).toMatchObject([{ tier: "edit", leaked: [] }, { tier: "boundary", leaked: [] }]);
});

test("makes an executable failure visible for both tiers and keeps missed changes in a tier's comparison", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  signEnrollment(enrolled.dir, f.key);
  const base = f.git("rev-parse", "HEAD");
  const missed = f.commit("missed boundary");
  f.git("update-ref", ref, missed);
  const opts = { wardenRoot, executable: fakeAudit(scratch), signers: f.signers, once: true };
  process.env.WARDEN_TEST_FAILED_TIER = "boundary";
  try {
    expect(await auditEnrollment(enrolled, opts)).toBe(false);
  } finally {
    delete process.env.WARDEN_TEST_FAILED_TIER;
  }
  expect(receipts()).toMatchObject([
    { tier: "edit", exit: 0, outcome: "ran", base, commit: missed },
    { tier: "boundary", exit: 17, outcome: "error", next: "fixture refused", base, commit: missed },
  ]);
  const latest = f.commit("latest");
  f.git("update-ref", ref, latest);
  expect(await auditEnrollment(enrolled, opts)).toBe(true);
  expect(await auditEnrollment(enrolled, opts)).toBe(true);
  expect(receipts().slice(2)).toMatchObject([
    { tier: "boundary", exit: 0, base, commit: missed },
    { tier: "edit", exit: 0, base: missed, commit: latest },
    { tier: "boundary", exit: 0, base: missed, commit: latest },
  ]);
});

test("audits a policy signed under an older release with that release, installed once", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  lockedBy(enrolled.dir, "0.1.1");
  signEnrollment(enrolled.dir, f.key);
  const { repo, releases } = olderRelease("0.1.1");
  f.git("update-ref", ref, f.commit("published"));
  expect(await auditEnrollment(enrolled, { wardenRoot, releases, signers: f.signers })).toBe(true);
  expect(receipts()).toMatchObject([{ tier: "edit", outcome: "ran", exit: 0 }, { tier: "boundary", outcome: "ran", exit: 0 }]);
  const kept = join(process.env.WARDEN_HOME as string, "releases");
  expect(readdirSync(kept)).toEqual(["v0.1.1"]);
  expect(enrollmentTampering(enrolled.dir, f.signers)).toEqual([]);
  rmSync(repo, { recursive: true });
  f.git("update-ref", ref, f.commit("after the release is installed"));
  expect(await auditEnrollment(enrolled, { wardenRoot, releases, signers: f.signers })).toBe(true);
  expect(receipts()).toHaveLength(4);
});

test("names the signing release and the owner's steps when that release cannot be installed", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  lockedBy(enrolled.dir, "0.1.1");
  signEnrollment(enrolled.dir, f.key);
  f.git("update-ref", ref, f.commit("published"));
  const opts = { wardenRoot, releases: `git+file://${join(scratch, "missing")}`, signers: f.signers };
  await expect(auditEnrollment(enrolled, opts)).rejects.toThrow("Warden 0.1.1 compiled this signed policy and could not be installed");
  const { edit, boundary } = checkpointOf(enrolled.dir).tiers;
  const next = edit.failure.next;
  expect(boundary.failure.next).toEqual(next);
  const { failedAudit } = await import("../../src/runner/enrollment-checkpoint.js");
  expect(await failedAudit(enrolled)).toEqual(next);
  expect(next).toContain(`run warden enroll compile ${f.root} --ref ${ref}`);
  expect(next).toContain(`run warden enroll sign ${f.root} --ref ${ref}`);
  expect(next).not.toContain("run warden compile");
  expect(readdirSync(join(process.env.WARDEN_HOME as string, "releases"))).toEqual([]);
  expect(await auditEnrollment(enrolled, opts)).toBe(true);
  expect(checkpointOf(enrolled.dir).tiers.edit.failure.count).toBe(1);
});

test("waits longer after each repeat of a failure, and tries at once when the policy changes", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  signEnrollment(enrolled.dir, f.key);
  f.git("update-ref", ref, f.commit("published"));
  const opts = { wardenRoot, executable: fakeAudit(scratch), signers: f.signers };
  const start = Date.now();
  let minutes = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => start + minutes * 60_000);
  process.env.WARDEN_TEST_FAILED_TIER = "boundary";
  const attempts = async (): Promise<number> => {
    await auditEnrollment(enrolled, opts);
    return receipts().filter((receipt) => receipt.tier === "boundary").length;
  };
  try {
    const tried: number[] = [];
    for (; minutes <= 60; minutes++) {
      const before = tried.length;
      const now = await attempts();
      if (now > before) tried.push(minutes);
    }
    expect(tried).toEqual([0, 1, 3, 7, 15, 31]);
    const next = checkpointOf(enrolled.dir).tiers.boundary.failure.next;
    expect(next).toContain("fixture refused");
    const { failedAudit } = await import("../../src/runner/enrollment-checkpoint.js");
    expect(await failedAudit(enrolled)).toEqual(next);
    writeFileSync(join(enrolled.dir, "policy", "config.yaml"), `${readFileSync(join(enrolled.dir, "policy", "config.yaml"), "utf8")}# reviewed\n`);
    signEnrollment(enrolled.dir, f.key);
    expect(await attempts()).toBe(7);
    expect(await attempts()).toBe(7);
    f.git("update-ref", ref, f.commit("next"));
    expect(await attempts()).toBe(7);
    delete process.env.WARDEN_TEST_FAILED_TIER;
    minutes += 1;
    expect(await attempts()).toBe(8);
    expect(await failedAudit(enrolled)).toBeUndefined();
    expect(checkpointOf(enrolled.dir).tiers.boundary.failure).toBeUndefined();
  } finally {
    clock.mockRestore();
    delete process.env.WARDEN_TEST_FAILED_TIER;
  }
});

test("the daemon opens an alert while a main audit cannot run and closes it when one completes", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  signEnrollment(enrolled.dir, f.key);
  const published = f.commit("published");
  f.git("update-ref", "-d", ref);
  const runtime = join(scratch, "runtime");
  mkdirSync(runtime);
  for (const name of readdirSync(wardenRoot)) if (name !== "trust_signers" && name !== ".git") symlinkSync(join(wardenRoot, name), join(runtime, name));
  writeFileSync(join(runtime, "trust_signers"), readFileSync(f.signers));
  const dashboard = await serve(runtime, 0, { intervalMs: 100 });
  const read = async (path: string) => (await fetch(`http://127.0.0.1:${dashboard.port}${path}`)).json() as Promise<Record<string, any>>;
  const alerts = async () => (await read("/api/project-alerts?project=sample")).alerts;
  try {
    await vi.waitFor(async () => expect(await alerts()).toMatchObject([{ project: "sample", root: f.root, file: ref, detail: "main-audit-error", next: expect.stringContaining(ref) }]), { timeout: 20_000 });
    expect((await read("/api/projects?view=cards")).projects).toMatchObject([{ project: "sample", openAlerts: 1 }]);
    expect((await read("/api/overview")).tamper.open).toHaveLength(1);
    f.git("update-ref", ref, published);
    await vi.waitFor(async () => expect(await alerts()).toEqual([]), { timeout: 60_000, interval: 250 });
    expect(receipts().at(-1)).toMatchObject({ tier: "boundary", outcome: "ran", exit: 0, commit: published });
    expect((await read("/api/projects?view=cards")).projects).toMatchObject([{ project: "sample", openAlerts: 0 }]);
  } finally {
    await dashboard.close();
  }
});

test("the daemon audits each enrolled ref on its own", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  await enroll(f);
  f.git("update-ref", ref, f.commit("published"));
  const dashboard = await serve(wardenRoot, 0, { intervalMs: 60_000 });
  try {
    const evidence = join(process.env.WARDEN_HOME as string, "evidence", "sample.jsonl");
    for (let i = 0; i < 200 && !existsSync(evidence); i++) await new Promise((r) => setTimeout(r, 50));
    expect(receipts()).toMatchObject([{ kind: "tampered", detail: "unsigned", ref, root: f.root }, { tier: "edit", outcome: "tampered" }, { tier: "boundary", outcome: "tampered" }]);
    const projects = await (await fetch(`http://127.0.0.1:${dashboard.port}/api/projects`)).json() as { projects: unknown[] };
    expect(projects.projects).toMatchObject([{ project: "sample", roots: [], mode: "audit", lastMainAudit: { root: f.root, ref } }]);
  } finally {
    await dashboard.close();
  }
});

test("the daemon records an audit that cannot start as one error receipt per tier", { timeout: 120_000 }, async () => {
  const f = fixture();
  f.commit("enrolled");
  await enroll(f);
  f.git("update-ref", "-d", ref);
  const dashboard = await serve(wardenRoot, 0, { intervalMs: 100 });
  try {
    const evidence = join(process.env.WARDEN_HOME as string, "evidence", "sample.jsonl");
    for (let i = 0; i < 200 && !existsSync(evidence); i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 500));
    expect(receipts()).toMatchObject([
      { tier: "edit", outcome: "error", ref, root: f.root, next: expect.stringContaining(ref) },
      { tier: "boundary", outcome: "error", ref },
    ]);
  } finally {
    await dashboard.close();
  }
});

test("publishes validated ESLint evidence to the existing project and notifies its subscribers", async () => {
  const publisher = new URL("../../dist/src/cli/publish.js", import.meta.url).href;
  const { publishReport }: typeof import("../../src/cli/publish.js") = await import(publisher);
  const f = fixture();
  const oldCommit = f.commit("enrolled");
  const { enrolled } = await enroll(f);
  signEnrollment(enrolled.dir, f.key);
  const linked = join(scratch, "linked");
  f.git("worktree", "add", "--detach", linked, oldCommit);
  const report = join(scratch, "eslint.json");
  const entry = {
    filePath: join(linked, "example.txt"), errorCount: 1, warningCount: 0,
    messages: [{ severity: 2, ruleId: "checker/rule", line: 1, message: "Fix this." }],
  };
  const ignored = {
    filePath: join(linked, "plugin", "contracts.lock.json"), errorCount: 0, warningCount: 1,
    messages: [{ severity: 1, ruleId: null, message: "File ignored because no matching configuration was supplied." }],
  };
  writeFileSync(report, JSON.stringify([entry, ignored]));
  const signersRoot = join(scratch, "warden");
  mkdirSync(signersRoot);
  writeFileSync(join(signersRoot, "trust_signers"), readFileSync(f.signers));
  const served = await serve(wardenRoot, 0, { enrolledAudits: false });
  try {
    const base = `http://127.0.0.1:${served.port}`;
    const projects = async () => (await (await fetch(`${base}/api/projects`)).json()).projects;
    const watches = await projects();
    const before = f.state();
    const stream = await fetch(`${base}/api/events`, { signal: AbortSignal.timeout(4000) });
    const reader = stream.body?.pipeThrough(new TextDecoderStream()).getReader();
    if (reader === undefined) throw new Error("No event stream");
    try {
      const receipt = publishReport("eslint", "eslint", { project: "sample", report, snapshot: linked, wardenRoot: signersRoot });
      expect(receipt).toMatchObject({ commit: oldCommit, ref, result: "fail", scope: "partial", exit: 0, files: 1, report: { adapter: "eslint", warnings: 0 } });
      let events = "";
      while (!events.includes('data: {"project":"sample"}')) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Evidence stream closed early");
        events += chunk.value;
      }
      const detail = await (await fetch(`${base}/api/runs?project=sample&run=${receipt.run}`)).json();
      expect(detail.findings).toEqual([{ file: "example.txt", line: 1, guardrail: "checker/rule", practice: "eslint", doThis: "Fix this." }]);
      expect(await projects()).toMatchObject([{ ...watches[0], lastRun: { run: receipt.run }, mainReports: [{ run: receipt.run }] }]);
      expect(f.state()).toEqual(before);
      expect(publishReport("eslint", "eslint", { project: "sample", report, snapshot: linked, wardenRoot: signersRoot }).run).toBe(receipt.run);
      expect(receipts()).toHaveLength(1);

      writeFileSync(report, JSON.stringify([ignored]));
      expect(() => publishReport("eslint", "eslint", { project: "sample", report, snapshot: linked, wardenRoot: signersRoot })).toThrow("did not check any tracked files");
      writeFileSync(report, JSON.stringify([{ ...entry, errorCount: 0 }]));
      expect(() => publishReport("eslint", "eslint", { project: "sample", report, snapshot: linked, wardenRoot: signersRoot })).toThrow("counts disagree");
      writeFileSync(report, JSON.stringify([{ ...entry, filePath: join(linked, "..", "elsewhere") }]));
      expect(() => publishReport("eslint", "eslint", { project: "sample", report, snapshot: linked, wardenRoot: signersRoot })).toThrow("outside the checked commit");
      writeFileSync(report, JSON.stringify([entry]));
      const tip = f.commit("advanced");
      f.git("update-ref", ref, tip);
      expect(() => publishReport("eslint", "eslint", { project: "sample", report, snapshot: linked, wardenRoot: signersRoot })).toThrow("does not match");
      expect(receipts()).toHaveLength(1);
      appendEvidence("sample", { ...receipt, at: new Date().toISOString() });
      const runs = await (await fetch(`${base}/api/runs?project=sample`)).json();
      expect(runs.runs.map((run: Evidence) => run.run)).toEqual([receipt.run]);
    } finally {
      await reader.cancel();
    }
  } finally {
    await served.close();
  }
}, 120_000);


test("accepts only registered project adapters using the versioned report format", async () => {
  const { publishReport } = await import("../../src/cli/publish.js");
  const f = fixture();
  const commit = f.commit("enrolled");
  const { enrolled } = await enroll(f);
  const manifest = join(enrolled.dir, "enrollment.json");
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), reportAdapters: ["project-check"] }));
  signEnrollment(enrolled.dir, f.key);
  const signersRoot = join(scratch, "warden");
  mkdirSync(signersRoot);
  writeFileSync(join(signersRoot, "trust_signers"), readFileSync(f.signers));
  const report = join(scratch, "project-report.json");
  const output = { version: 1, commit, files: ["example.txt"], warnings: 0, findings: [
    { file: "example.txt", line: 1, rule: "project-rule", message: "Fix this." },
  ] };
  writeFileSync(report, JSON.stringify(output));
  const publish = (adapter: string) => publishReport("json", adapter, { project: "sample", report, snapshot: f.root, wardenRoot: signersRoot });
  expect(() => publish(" unregistered ")).toThrow("not registered");
  expect(publish("project-check")).toMatchObject({ commit, result: "fail", report: { adapter: "project-check", warnings: 0 } });
  writeFileSync(report, JSON.stringify({ ...output, files: ["plugin/contracts.lock.json"] }));
  expect(() => publish("project-check")).toThrow("Each finding needs a checked file");
  writeFileSync(report, JSON.stringify({ ...output, commit: "0".repeat(40) }));
  expect(() => publish("project-check")).toThrow("does not match the checked snapshot");
  writeFileSync(report, JSON.stringify({ ...output, files: [] }));
  expect(() => publish("project-check")).toThrow("version 1 Warden report");
});

test("keeps hooks active and audits each main commit across polls and restarts", async () => {
  const f = fixture();
  const base = f.commit("base");
  f.git("update-ref", ref, base);
  const migrated = await migrateEnrollment(f.root, { ref, from: ref, links: [], data: [], initialBase: base, keepLocal: true }, wardenRoot);
  signEnrollment(migrated.dir, f.key);
  const enrolled = readEnrollments().get("sample");
  if (!enrolled) throw new Error("Missing enrollment");
  const { isAuditOnlyCheckout } = await import("../../src/runner/daemon-state.js");
  expect(await isAuditOnlyCheckout(f.root)).toBe(false);
  const first = f.commit("first");
  const second = f.commit("second");
  f.git("update-ref", ref, second);
  const options = { wardenRoot, signers: f.signers };
  await auditEnrollment(enrolled, options);
  const { failedAudit } = await import("../../src/runner/enrollment-checkpoint.js");
  const checkpoint = checkpointOf(enrolled.dir);
  expect(checkpoint.queuedAt).toBeGreaterThan(0);
  checkpoint.queuedAt -= 120_000;
  writeFileSync(join(enrolled.dir, "checkpoint.json"), JSON.stringify(checkpoint));
  expect(await failedAudit(enrolled)).toContain("overdue");
  await auditEnrollment(enrolled, options);
  expect(await failedAudit(enrolled)).toBeUndefined();
  await auditEnrollment(enrolled, options);
  const rows = receipts().filter(r => r.trigger === "main audit");
  expect(rows.map(r => [r.commit, r.base, r.tier])).toEqual([
    [first, base, "edit"], [first, base, "boundary"], [second, first, "edit"], [second, first, "boundary"],
  ]);
  const { receiptFile } = await import("../../src/runner/audit-history.js");
  for (const row of rows) {
    const file = receiptFile(enrolled, String(row.commit), row.tier === "edit" ? "edit" : "boundary");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ run: row.run, ref, commit: row.commit });
  }
  const archive = receiptFile(enrolled, first, "boundary");
  const original = readFileSync(archive);
  unlinkSync(archive);
  expect(await failedAudit(enrolled)).toContain(first);
  writeFileSync(archive, original);
  expect(await failedAudit(enrolled)).toBeUndefined();
  unlinkSync(receiptFile(enrolled, second, "edit"));
  expect(await failedAudit(enrolled)).toContain(second);
});

test("reports a real review failure even when the next main commit is overdue", async () => {
  const f = fixture();
  writeFileSync(join(f.root, ".warden", "config.yaml"), config.replace("packs: []", 'packs: [{ id: review, paths: ["**/*"] }]'));
  f.commit("enrolled");
  const { enrolled } = await enroll(f, ["node_modules"]);
  signEnrollment(enrolled.dir, f.key);
  const first = f.commit("change without tests");
  f.git("update-ref", ref, f.commit("next change"));
  symlinkSync(join(wardenRoot, "node_modules"), join(f.root, "node_modules"));
  expect(await auditEnrollment(enrolled, { wardenRoot, signers: f.signers })).toBe(true);
  const checkpoint = checkpointOf(enrolled.dir);
  checkpoint.queuedAt -= 120_000;
  writeFileSync(join(enrolled.dir, "checkpoint.json"), JSON.stringify(checkpoint));
  const { failedAudit } = await import("../../src/runner/enrollment-checkpoint.js");
  const alert = await failedAudit(enrolled);
  expect(alert).toContain(first);
  expect(alert).toContain("overdue");
  expect(alert).toContain("review-candidate-tests");
  expect(alert).toContain("review-regression-witness");
});

test("audits immediately after signing and recovers a missing tier after interruption", async () => {
  const f = fixture();
  f.commit("enrolled");
  const { enrolled } = await enroll(f);
  const commit = f.commit("published");
  f.git("update-ref", ref, commit);
  const options = { wardenRoot, signers: f.signers };
  expect(await auditEnrollment(enrolled, options)).toBe(false);
  signEnrollment(enrolled.dir, f.key);
  expect(await auditEnrollment(enrolled, options)).toBe(true);
  const checkpoint = checkpointOf(enrolled.dir);
  expect(checkpoint.tiers.boundary.completed).toBe(commit);
  const { receiptFile } = await import("../../src/runner/audit-history.js");
  const { failedAudit } = await import("../../src/runner/enrollment-checkpoint.js");
  unlinkSync(receiptFile(enrolled, commit, "boundary"));
  const { base, at } = checkpoint.tiers.boundary;
  checkpoint.tiers.boundary = { base, at, commit };
  writeFileSync(join(enrolled.dir, "checkpoint.json"), JSON.stringify(checkpoint));
  expect(await failedAudit(enrolled)).toContain("Missing boundary audit");
  expect(await auditEnrollment(enrolled, options)).toBe(true);
  expect(await failedAudit(enrolled)).toBeUndefined();
  expect(receipts().filter(row => row.outcome === "ran").map(row => row.tier)).toEqual(["edit", "boundary", "boundary"]);
});
