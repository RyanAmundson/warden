import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, matchesGlob, relative, resolve } from "node:path";
import { expect, it } from "vitest";
import { eslintAdapter } from "../src/adapters/eslint.js";
import { readLock } from "../src/compiler/lock.js";
import { loadRecords, readBundledPacks } from "../src/records/load.js";
import { enabledOn, pathGroups } from "../src/records/paths.js";
import { runGuardrails } from "../src/runner/run.js";

const repo = resolve(import.meta.dirname, "..");
const config = [
  "warden: 0.1.0",
  "project: warden",
  "base: main",
  "packs:",
  "  - id: core",
  "    paths: [\"**/*.ts\"]",
  "tierBudgetMs: { edit: 1000, commit: 2000, boundary: 5000 }",
  "loopBreakerRepeats: 3",
  "",
].join("\n");

const holdsDeliberateViolations = (file: string): boolean =>
  file.startsWith("test/fixtures/") || /^packs\/[^/]+\/fixtures\//.test(file);

const sourceFiles = async (): Promise<string[]> => {
  const files: string[] = [];
  for (const dir of ["src", "eslint-plugin", "test"]) {
    for (const entry of await readdir(join(repo, dir), { recursive: true })) {
      const file = join(dir, entry);
      if (file.endsWith(".ts") && !holdsDeliberateViolations(file)) files.push(file);
    }
  }
  return files;
};

it("Warden source passes its own core pack", async () => {
  const project = await mkdtemp(join(tmpdir(), "warden-self-"));
  try {
    await mkdir(join(project, ".warden/generated"), { recursive: true });
    await writeFile(join(project, ".warden/config.yaml"), config);
    const set = await loadRecords(project, repo);
    const guardrails = set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails));
    for (const [file, content] of Object.entries(eslintAdapter.emit(guardrails, set))) {
      await writeFile(join(project, file), content);
    }
    const files = await sourceFiles();
    expect(files.length).toBeGreaterThan(10);
    const results = await runGuardrails(set, guardrails, files, {
      root: repo,
      generatedDir: join(project, ".warden/generated"),
    });
    expect(results.map((r) => r.guardrail)).toEqual(guardrails.map((g) => g.id));
    const violations = results.flatMap((r) => r.violations.map((v) => `${relative(repo, join(repo, v.file))}:${v.line} ${v.message}`));
    expect(violations).toEqual([]);
    expect(results.map((r) => r.status)).toEqual(guardrails.map(() => "pass"));
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

it("ships SDK checks separately and compiles exactly the packs selected for Warden", async () => {
  const bundled = await readBundledPacks(repo);
  const records = await loadRecords(repo, repo);
  expect(bundled.map((pack) => pack.id)).toContain("plugin-compliance");
  const selected = records.config.packs.map((pack) => pack.id);
  expect(selected).not.toContain("plugin-compliance");
  expect(records.packs.map((pack) => pack.id).sort()).toEqual(selected.sort());
  const lock = readLock(repo);
  const manifests = Object.keys(lock.sources).filter((file) => file.endsWith("/pack.yaml"));
  expect(manifests.sort()).toEqual(records.packs.map((pack) => relative(repo, pack.file)).sort());
  const rules = records.packs.flatMap((pack) => pack.practices.flatMap((practice) => practice.guardrails));
  expect(Object.keys(lock.guardrails).sort()).toEqual(rules.map((rule) => rule.id).sort());
  const usesModules = rules.some((rule) => rule.implementation.startsWith("module:"));
  expect(Object.hasOwn(lock.generated, ".warden/generated/module.rules.json")).toBe(usesModules);
  expect((await readdir(join(repo, ".warden/generated"))).includes("module.rules.json")).toBe(usesModules);
  for (const rule of Object.values(lock.guardrails)) {
    const settings = rule.settings ?? {};
    if (settings.compositionRoots !== undefined) expect(settings.compositionRoots).toEqual(["src/runner/check-adapters.ts"]);
    expect(settings.filesystemWritesOnly).toBeFalsy();
    expect(settings.generatedPaths ?? []).toEqual([]);
    expect(settings.impeccableDocuments ?? []).toEqual([]);
  }
});

it("accepts a bundled font and flags a source file misplaced in Warden's font collection", async () => {
  const records = await loadRecords(repo, repo);
  const rules = records.packs.flatMap((pack) => pack.practices.flatMap((practice) => practice.guardrails))
    .filter((rule) => rule.id === "warden-unit-allowed-paths");
  const misplaced = "web/fonts/renderer.ts";
  const results = await runGuardrails(records, rules, ["web/fonts/Archivo.woff2", misplaced], { root: repo, generatedDir: join(repo, ".warden/generated") });
  expect(results.map((result) => result.violations.map((finding) => finding.file))).toEqual([[misplaced]]);
});

it("Warden checks its CLI, daemon and browser journeys with the E2E pack", async () => {
  const records = await loadRecords(repo, repo);
  const pack = records.config.packs.find(({ id }) => id === "e2e-integrity");
  const practice = records.packs.find(({ id }) => id === pack?.id)?.practices.find(({ id }) => id === "e2e-journeys");
  if (!pack || !practice) throw new Error("Missing E2E journey checks");
  const coverage = records.config.packs.find(({ id }) => id === "e2e-coverage");
  expect(coverage?.settings).toMatchObject({
    inventory: "test/cli/surfaces.mjs",
    runner: "vitest",
    suites: expect.arrayContaining(["test/cli/dashboard.e2e.test.ts", "test/cli/workflows.e2e.test.ts"]),
  });
  const groups = pathGroups(practice.paths, pack.paths);
  const journeys = (await sourceFiles()).filter((file) => enabledOn(file, groups));
  for (const suite of ["cli", "daemon", "dashboard", "workflows"]) {
    expect(journeys).toContain(`test/cli/${suite}.e2e.test.ts`);
  }
  const results = await runGuardrails(records, practice.guardrails, journeys, { root: repo, generatedDir: join(repo, ".warden/generated") });
  expect(results).toHaveLength(5);
  for (const result of results) expect(result, result.guardrail).toMatchObject({ status: "pass", violations: [] });
});

it("both review checks discover adapter contracts and conventional tests", async () => {
  const { guardrails } = readLock(repo);
  const files = (await sourceFiles()).filter((file) => file.endsWith(".test.ts"));
  expect(files.some((file) => file.startsWith("src/checks/"))).toBe(true);
  for (const id of ["review-candidate-tests", "review-regression-witness"]) {
    const patterns = guardrails[id]?.settings?.tests;
    if (!Array.isArray(patterns)) throw new Error(`Missing test paths for ${id}`);
    expect(files.filter((file) => !patterns.some((pattern) => matchesGlob(file, pattern))), id).toEqual([]);
  }
});


it("checks the wiring module for world access, store writes and untyped factory imports", async () => {
  const records = await loadRecords(repo, repo);
  const ids = ["architecture-world-modules", "architecture-world-globals", "architecture-store-writes", "architecture-group-boundaries"];
  const rules = records.packs.flatMap((pack) => pack.practices.flatMap((practice) => practice.guardrails))
    .filter((rule) => ids.includes(rule.id));
  const file = "src/runner/check-adapters.ts";
  const project = await mkdtemp(join(tmpdir(), "warden-wiring-"));
  try {
    await mkdir(join(project, "src/runner"), { recursive: true });
    await writeFile(join(project, file), [
      'import { writeFile } from "node:fs";',
      'import { create } from "../checks/system-one-adapter/create.js";',
      'export const run = () => { create(); fetch("/"); writeFile("out", "", () => {}); };',
    ].join("\n"));
    const results = await runGuardrails(records, rules, [file], { root: project, generatedDir: join(repo, ".warden/generated") });
    expect(results.filter((r) => r.status === "fail").map((r) => r.guardrail).sort()).toEqual(ids.sort());
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});
