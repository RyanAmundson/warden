import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const cli = resolve(import.meta.dirname, "../../bin/warden.js");

it("runs the independent reviewer after the test gate and records findings, errors and missing input", async () => {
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
  try {
    mkdirSync(join(root, ".warden"), { recursive: true });
    mkdirSync(join(root, "test"));
    git("init", "-q", "-b", "main");
    config([]);
    run("compile");
    writeFileSync(join(root, "spec.md"), "Users need two results.\n");
    git("add", ".");
    git("commit", "-qm", "Record project requirements");
    expect(run("audit-packs", "--base", "HEAD")).toContain("needs-input");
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
    writeFileSync(join(root, "result.mjs"), "export const result = 1;\n");
    writeFileSync(join(root, "test/result.test.mjs"), 'import {existsSync} from "node:fs";\nimport assert from "node:assert/strict";\nimport test from "node:test";\ntest("result exists", () => assert.ok(existsSync("result.mjs")));\n');
    git("add", ".");
    git("commit", "-qm", "Provide one result");
    const head = git("rev-parse", "HEAD");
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
    expect(gatesCheckedComparison({ ...gates, "review-candidate-tests": { ...checked, comparison: { head, base, committed: false } } }, head, base)).toBe(false);
    expect(prompt).toContain("Users need two results.");
    expect(prompt).toContain("export const result = 1;");
    const cleanReport = { report: "Verdict: PASS\nReviewed head: " + head, requirementsAssessment: "Verified against spec.md.", responsibilityAssessment: "Reviewed result.mjs." };
    const answer = (value: object) => writeFileSync(runner, "#!/usr/bin/env node\nconsole.log(" + JSON.stringify(JSON.stringify(value)) + ");\n");
    answer(cleanReport);
    expect(run("audit-packs", "--base", base)).toContain("JUDGMENT change-review · pass");
    answer({ ...cleanReport, report: "Verdict: PASS\nReviewed head: " + base });
    expect(run("audit-packs", "--base", base)).toContain("JUDGMENT change-review · error");
    writeFileSync(runner, "#!/bin/sh\necho '{}'\n");
    expect(run("audit-packs", "--base", base)).toContain("JUDGMENT change-review · error");
    const evidence = readFileSync(join(home, "evidence/test.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l)).filter(r => r.kind === "audit-review");
    expect(evidence.map(r => r.status)).toEqual(["needs-input", "incomplete", "fail", "pass", "error", "error"]);
    expect(evidence[1]).toMatchObject({ commit: base, base: beforeEnrollment, status: "incomplete" });
    expect(evidence[2]).toMatchObject({ commit: head, base, detail: expect.stringContaining("Missing second result") });
    expect(JSON.parse(evidence[5].detail)).toMatchObject({ input: expect.stringMatching(/^[a-f0-9]{64}$/), attempts: [{ reviewer: runner, reason: expect.any(String) }] });
    expect(run("audit-packs", "--base", "missing-revision")).toContain("incomplete");
    const latest = readFileSync(join(home, "evidence/test.jsonl"), "utf8").trim().split("\n").at(-1)!;
    expect(JSON.parse(latest)).toMatchObject({ kind: "audit-review", commit: head, status: "incomplete" });
    const file = join(root, ".warden/config.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace("node --test", "node --version"));
    run("compile");
    git("add", ".");
    git("commit", "-qm", "Change the test command");
    expect(run("audit-packs", "--base", base)).toContain("loosened review-candidate-tests");

  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120000);
