import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { afterEach, beforeEach, expect, it } from "vitest";

const bin = resolve(import.meta.dirname, "../../bin/warden.js");
let root: string;
const run = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: "utf8", env: { ...process.env, WARDEN_HOME: join(root, "state") } });
const rule = (id: string, ...extra: string[]) => run("new", "rule", id, "--pack", "team", "--implementation", "eslint:no-debugger", "--examples", "examples.yaml", ...extra);
const manifest = () => readFileSync(join(root, ".warden/packs/team/pack.yaml"), "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "warden-rule-"));
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "Fixture"], { cwd: root });
  expect(run("new", "pack", "team").status).toBe(0);
  writeFileSync(join(root, "examples.yaml"), stringify({ mustPass: "export const ready = true;", mustFail: "debugger;" }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("creates an enforceable Practice and appends a Guardrail to an existing Practice", () => {
  expect(rule("check-debugger", "--statement", "Remove debugger statements.").status).toBe(0);
  const init = run("init", "--packs", "core,team");
  expect(init.status, init.stdout + init.stderr).toBe(0);
  writeFileSync(join(root, "examples.yaml"), stringify({ mustPass: "export const ready = true;", mustFail: "eval('ready');" }));
  expect(rule("check-eval", "--practice", "check-debugger-practice", "--implementation", "eslint:no-eval").status).toBe(0);
  const compiled = run("compile");
  expect(compiled.status, compiled.stdout + compiled.stderr).toBe(0);
  const [practice] = parse(manifest()).practices;
  expect(practice.guardrails.map((r: { id: string }) => r.id)).toEqual(["check-debugger", "check-eval"]);
  expect(practice.guardrails[0]).toMatchObject({ kind: "lint", runs: ["edit"], budgetMs: 5000, version: 1 });
});

it("preserves the pack after duplicate, invalid schema, and unknown adapter input", () => {
  expect(rule("first", "--statement", "Policy.").status).toBe(0);
  const original = manifest();
  for (const options of [["--kind", "invalid"], ["--budget-ms", "zero"], ["--implementation", "oops:rule"], ["--runs", "never"]]) {
    expect(rule("bad", "--statement", "Policy.", ...options).status).toBe(2);
  }
  expect(rule("first", "--statement", "Policy.").status).toBe(2);
  writeFileSync(join(root, "examples.yaml"), "mustPass: valid\n");
  expect(rule("missing-example", "--statement", "Policy.").status).toBe(2);
  expect(manifest()).toBe(original);
});
