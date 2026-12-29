import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, symlinkSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";

const cli = resolve(import.meta.dirname, "../../bin/warden.js");

function projectFixture() {
  const scratch = mkdtempSync(join(tmpdir(), "warden-audit-review-"));
  const root = join(scratch, "project");
  const runner = join(scratch, "reviewer");
  const home = join(scratch, "home");
  const calls = join(scratch, "calls");
  const env = { ...process.env, WARDEN_HOME: home, WARDEN_DAEMON: "off", WARDEN_REVIEW_RUNNER: runner };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8" }).trim();
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout + r.stderr;
  };
  const config = (requirements: string[]) => writeFileSync(join(root, ".warden/config.yaml"), JSON.stringify({
    project: "test", base: "main", packs: [{ id: "review", paths: ["**/*"], settings: {
      tests: ["test/**/*.test.mjs"], test: "node --test", ...(requirements.length ? { auditRequirements: requirements } : {}),
    } }], tierBudgetMs: { edit: 2000, commit: 10000, boundary: 120000 }, loopBreakerRepeats: 3,
  }));
  return { scratch, root, runner, home, calls, env, git, run, config };
}

type Fixture = ReturnType<typeof projectFixture>;

function initializeProject({ root, git, config, run }: Fixture) {
  mkdirSync(join(root, ".warden"), { recursive: true });
  mkdirSync(join(root, "test"));
  git("init", "-q", "-b", "main");
  config([]);
  run("compile");
  writeFileSync(join(root, "spec.md"), "Users need two results.\n");
  git("add", ".");
  git("commit", "-qm", "Record project requirements");
}

function enableReview({ root, git, config, run }: Fixture) {
  const beforeEnrollment = git("rev-parse", "HEAD");
  writeFileSync(join(root, "local-only.md"), "Requirements draft.");
  config(["local-only.md"]);
  expect(run("compile")).toContain("needs the committed requirement file local-only.md");
  rmSync(join(root, "local-only.md"));
  config(["spec.md"]);
  run("compile");
  git("add", ".");
  git("commit", "-qm", "Enable review");
  const enrollment = run("audit-packs", "--base", beforeEnrollment);
  expect(enrollment).toContain("unsigned");
  expect(enrollment).not.toContain("loosened");
  const base = git("rev-parse", "HEAD");
  return { base, beforeEnrollment };
}

function commitCandidate({ root, git }: Fixture) {
  writeFileSync(join(root, "fixture.bin"), Buffer.from([0, 1, 2]));
  writeFileSync(join(root, "result.mjs"), "export const result = 1;\n");
  writeFileSync(join(root, "test/result.test.mjs"), 'import {existsSync} from "node:fs";\nimport assert from "node:assert/strict";\nimport test from "node:test";\ntest("result exists", () => assert.ok(existsSync("result.mjs")));\n');
  git("add", ".");
  git("commit", "-qm", "Provide one résultat");
  git("config", "i18n.logOutputEncoding", "ISO-8859-1");
  const head = git("rev-parse", "HEAD");
  return head;
}

async function checkReviewerReplies({ runner, calls, run }: Fixture, head: string, base: string) {
  const report = ["Verdict: FAIL", "Reviewed head: " + head, "### Important 1. Missing second result", "- Where: result.mjs:1", "- Reproduces on: head", "- Spec: yes", "- Flaky: no", "- Correction condition: Return both results."].join("\n");
  writeFileSync(runner, "#!/usr/bin/env node\n" +
    `const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(calls)}, fs.readFileSync(0)); console.log(${JSON.stringify(JSON.stringify({ report, requirementsAssessment: "result.mjs supplies one value.", responsibilityAssessment: "result.mjs only exports the result." }))});`, { mode: 0o700 });
  expect(run("audit-packs", "--base", base)).toContain("JUDGMENT change-review · fail");
  const prompt = readFileSync(calls, "utf8");
  expect(prompt).toContain(JSON.stringify({ head, base, committed: true }));
  const { gatesCheckedComparison } = await import("../../src/cli/audit-packs.js");
  const checked = { status: "pass" as const, comparison: { head, base, committed: true } };
  const gates = { "review-regression-witness": checked, "review-candidate-tests": checked };
  expect(gatesCheckedComparison(gates, head, base)).toBe(true);
  expect(gatesCheckedComparison(gates, base, base)).toBe(false);
  const self = { ...checked, comparison: { head, base: head, committed: true } };
  expect(gatesCheckedComparison({ "review-regression-witness": self, "review-candidate-tests": self }, head, head)).toBe(false);
  expect(gatesCheckedComparison({ ...gates, "review-candidate-tests": { ...checked, comparison: { head, base, committed: false } } }, head, base)).toBe(false);
  expect(prompt).toContain("Users need two results.");
  expect(prompt).toContain("Provide one résultat");
  expect(prompt).toContain("export const result = 1;");
  expect(prompt).toContain("GIT binary patch");
  const cleanReport = { report: "Verdict: PASS\nReviewed head: " + head, requirementsAssessment: "Verified against spec.md.", responsibilityAssessment: "Reviewed result.mjs." };
  const answer = (value: object) => writeFileSync(runner, "#!/usr/bin/env node\nconsole.log(" + JSON.stringify(JSON.stringify(value)) + ");\n");
  answer(cleanReport);
  expect(run("audit-packs", "--base", base)).toContain("JUDGMENT change-review · pass");
  answer({ ...cleanReport, report: "Verdict: PASS\nReviewed head: " + base });
  expect(run("audit-packs", "--base", base)).toContain("JUDGMENT change-review · error");
  writeFileSync(runner, "#!/bin/sh\necho '{}'\n");
  expect(run("audit-packs", "--base", base)).toContain("JUDGMENT change-review · error");
}

function checkReceipts({ home, runner, run }: Fixture, head: string, base: string, beforeEnrollment: string) {
  const evidence = readFileSync(join(home, "evidence/test.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l)).filter(r => r.kind === "audit-review");
  expect(evidence.map(r => r.status)).toEqual(["needs-input", "incomplete", "fail", "pass", "error", "error"]);
  expect(evidence[1]).toMatchObject({ commit: base, base: beforeEnrollment, status: "incomplete" });
  expect(evidence[2]).toMatchObject({ commit: head, base, detail: expect.stringContaining("Missing second result") });
  expect(JSON.parse(evidence[5].detail)).toMatchObject({ input: expect.stringMatching(/^[a-f0-9]{64}$/), attempts: [{ reviewer: runner, provider: "custom", reason: expect.any(String) }] });
  expect(run("audit-packs", "--base", "missing-revision")).toContain("incomplete");
  const latest = readFileSync(join(home, "evidence/test.jsonl"), "utf8").trim().split("\n").at(-1)!;
  expect(JSON.parse(latest)).toMatchObject({ kind: "audit-review", commit: head, status: "incomplete" });
}

function checkChangedCommand({ root, git, run }: Fixture, base: string) {
  const file = join(root, ".warden/config.yaml");
  git("mv", "spec.md", "revised.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("spec.md", "revised.md"));
  run("compile");
  git("add", ".");
  git("commit", "-qm", "Rename reviewer requirements");
  expect(run("audit-packs", "--base", base)).not.toContain("loosened review-");
  writeFileSync(file, readFileSync(file, "utf8").replace("node --test", "node --version"));
  run("compile");
  git("add", ".");
  git("commit", "-qm", "Change the test command");
  expect(run("audit-packs", "--base", base)).toContain("loosened review-candidate-tests");
}

function checkLocalInstall({ root, runner, env }: Fixture, head: string, base: string) {
  const source = resolve(import.meta.dirname, "../..");
  const installed = join(root, "node_modules/warden");
  writeFileSync(join(root, ".git/info/exclude"), "/node_modules/\n");
  mkdirSync(join(installed, "dist"), { recursive: true });
  for (const path of ["bin", "package.json", "dist/src"]) cpSync(join(source, path), join(installed, path), { recursive: true });
  for (const path of ["node_modules", "packs", "dist/schema", "dist/eslint-plugin", "allowed_signers"]) symlinkSync(join(source, path), join(installed, path));
  const answer = { report: "Verdict: PASS\nReviewed head: " + head, requirementsAssessment: "Read spec.md.", responsibilityAssessment: "Read result.mjs." };
  writeFileSync(runner, "#!/usr/bin/env node\nconsole.log(" + JSON.stringify(JSON.stringify(answer)) + ");\n");
  const result = spawnSync(process.execPath, [join(installed, "bin/warden.js"), "audit-packs", "--base", base], { cwd: root, env, encoding: "utf8" });
  expect(result.status).toBe(0);
  expect(result.stdout + result.stderr).toContain("JUDGMENT change-review · pass");
}

function checkInvalidPatch({ root, git, run, calls }: Fixture, base: string) {
  writeFileSync(join(root, ".gitattributes"), "forced.txt diff\n");
  writeFileSync(join(root, "forced.txt"), Buffer.from([0xff, 0x0a]));
  git("add", ".gitattributes", "forced.txt");
  git("commit", "-qm", "Add text that cannot be decoded as UTF-8");
  const output = run("audit-packs", "--base", base);
  expect(output).toContain("JUDGMENT change-review · error");
  expect(output).toContain("Git evidence contains invalid UTF-8");
  expect(existsSync(calls)).toBe(false);
}

function checkFailedGate({ root, git, run, runner, calls }: Fixture, base: string) {
  writeFileSync(runner, "#!/usr/bin/env node\nrequire('node:fs').writeFileSync(" + JSON.stringify(calls) + ", 'called');\n");
  writeFileSync(join(root, "test/result.test.mjs"), "import assert from 'node:assert/strict'; assert.fail('candidate regression');\n");
  git("add", "test/result.test.mjs");
  git("commit", "-qm", "Introduce a failing candidate test");
  expect(run("audit-packs", "--base", base)).toContain("JUDGMENT change-review · incomplete");
  expect(existsSync(calls)).toBe(false);
}

async function checkInputLimit({ runner, calls }: Fixture, head: string, base: string) {
  const { requestAssessment } = await import("../../src/review/audit-request.js");
  const scope = { head, base, requirements: ["spec.md"], upholds: [] };
  const response = { report: "Verdict: PASS\nReviewed head: " + head, requirementsAssessment: "Read the input.", responsibilityAssessment: "Read the change." };
  writeFileSync(runner, "#!/usr/bin/env node\nconst fs = require('node:fs'); fs.writeFileSync(" + JSON.stringify(calls) + ", fs.readFileSync(0)); console.log(" + JSON.stringify(JSON.stringify(response)) + ");\n");
  vi.stubEnv("WARDEN_REVIEW_RUNNER", runner);
  try {
    const payload = "x".repeat(384 * 1024 - 2);
    const request = { instructions: "i", payload };
    expect((await requestAssessment(request, scope)).status).toBe("pass");
    expect(readFileSync(calls, "utf8")).toBe("i\n" + payload);
    rmSync(calls);
    const over = await requestAssessment({ ...request, payload: payload + "x" }, scope);
    expect(over.status).toBe("error");
    expect(JSON.parse(over.detail)).toMatchObject({ input: createHash("sha256").update("i\n" + payload + "x").digest("hex"), bytes: 384 * 1024 + 1, attempts: [] });
    expect(existsSync(calls)).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
}

async function checkLateFailure({ root, home, runner, calls }: Fixture, base: string) {
  const { auditPacks } = await import("../../src/cli/audit-packs.js");
  const resolutions = await import("../../src/runner/resolutions.js");
  const failed = vi.spyOn(resolutions, "recordResolutions").mockImplementation(() => { throw new Error("Could not record resolutions"); });
  rmSync(calls, { force: true });
  writeFileSync(runner, "#!/usr/bin/env node\nrequire('node:fs').writeFileSync(" + JSON.stringify(calls) + ", 'called');\n");
  vi.stubEnv("WARDEN_REVIEW_RUNNER", runner);
  vi.stubEnv("WARDEN_HOME", home);
  try {
    expect(await auditPacks(root, resolve(import.meta.dirname, "../.."), base)).toBeGreaterThan(0);
    expect(failed).toHaveBeenCalled();
    expect(existsSync(calls)).toBe(false);
    const latest = readFileSync(join(home, "evidence/test.jsonl"), "utf8").trim().split("\n").at(-1)!;
    expect(JSON.parse(latest)).toMatchObject({ kind: "audit-review", status: "incomplete" });
  } finally {
    failed.mockRestore();
    vi.unstubAllEnvs();
  }
}

it("runs the independent reviewer after the test gate and records findings, errors and missing input", async () => {
  const fixture = projectFixture();
  try {
    initializeProject(fixture);
    expect(fixture.run("audit-packs", "--base", "main")).toContain("JUDGMENT change-review · needs-input");
    const { base, beforeEnrollment } = enableReview(fixture);
    const head = commitCandidate(fixture);
    await checkReviewerReplies(fixture, head, base);
    checkReceipts(fixture, head, base, beforeEnrollment);
    checkLocalInstall(fixture, head, base);
    await checkInputLimit(fixture, head, base);
    await checkLateFailure(fixture, base);
    checkInvalidPatch(fixture, base);
    checkFailedGate(fixture, base);
    checkChangedCommand(fixture, base);
    fixture.git("rm", "--cached", ".warden/config.yaml");
    writeFileSync(join(fixture.root, ".git/info/exclude"), "/node_modules/\n/.warden/config.yaml\n");
    fixture.git("commit", "-qm", "Keep policy local");
    const local = fixture.run("audit-packs", "--base", "main");
    expect(local).toContain("review · boundary");
    expect(local).toContain("Independent review needs these policy files committed: .warden/config.yaml");
  } finally {
    rmSync(fixture.scratch, { recursive: true, force: true });
  }
}, 120000);

it("audits clean main from its parent and retains a distinct upstream comparison", () => {
  const fixture = projectFixture();
  const { git, root, run } = fixture;
  const audit = () => run("audit-packs", "--base", "main");
  try {
    initializeProject(fixture);
    const base = git("rev-parse", "HEAD");
    commitCandidate(fixture);
    expect(audit()).toContain("Warden audit reported 0 findings");
    writeFileSync(join(root, "other.mjs"), "export const other = true;\n");
    expect(audit()).toContain("no changed test files");
    git("add", ".");
    git("commit", "-qm", "Change without a test");
    expect(audit()).toContain("no changed test files");
    git("update-ref", "refs/remotes/origin/main", base);
    expect(audit()).toContain("Warden audit reported 0 findings");
  } finally {
    rmSync(fixture.scratch, { recursive: true, force: true });
  }
}, 60000);
