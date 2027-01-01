import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { benchKey, subjectsOf } from "../../src/compiler/bench.js";
import { canonicalJson, sha256 } from "../../src/compiler/lock.js";
import { loadRecords } from "../../src/records/load.js";
import { BENCH_DEFAULTS } from "../../src/records/types.js";

let root: string;

const pack = (word: string): string =>
  [
    "id: local",
    "layer: 1",
    "terms: []",
    "settings:",
    "  type: object",
    "  properties: { word: { type: string } }",
    `  examples: [{ word: ${word} }]`,
    "practices:",
    "  - { id: p, statement: s, terms: [], paths: [], conflictsWith: [], guardrails: [{ id: g, kind: lint, runs: [commit], budgetMs: 100, version: 1, implementation: \"fs:local/c\", mustFail: { a.ts: x }, mustPass: { a.ts: y } }] }",
    "",
  ].join("\n");

const key = async (): Promise<string> => {
  const set = await loadRecords(root, ".");
  const [subject] = subjectsOf(set, set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails)));
  return benchKey(subject as never, "0.0.0", BENCH_DEFAULTS);
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "warden-bench-key-"));
  await mkdir(join(root, ".warden/packs/local"), { recursive: true });
  await writeFile(join(root, ".warden/config.yaml"), "project: p\nbase: main\npacks:\n  - { id: local, paths: [] }\ntierBudgetMs: { edit: 1, commit: 1, boundary: 1 }\nloopBreakerRepeats: 3\n");
  await writeFile(join(root, ".warden/packs/local/pack.yaml"), pack("a"));
  await writeFile(join(root, ".warden/packs/local/fs.js"), "export default { c: () => [] };\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("an edit to a pack's shipped code makes compile bench its Guardrails again", async () => {
  const before = await key();
  await writeFile(join(root, ".warden/packs/local/fs.js"), "export default { c: ({ files }) => files.flatMap(() => []) };\n");
  expect(await key()).not.toBe(before);
});

it("a change to a pack's example settings makes compile bench its Guardrails again", async () => {
  const before = await key();
  await writeFile(join(root, ".warden/packs/local/pack.yaml"), pack("b"));
  expect(await key()).not.toBe(before);
});

it("a link in a pack folder fails the load with one next action, so retargeting it cannot swap code past the lock", async () => {
  await rename(join(root, ".warden/packs/local/fs.js"), join(root, ".warden/packs/local/strict.js"));
  await symlink("strict.js", join(root, ".warden/packs/local/fs.js"));
  const link = join(root, ".warden/packs/local/fs.js");
  await expect(key()).rejects.toMatchObject({ name: "RecordError", message: `is a symbolic link in a pack folder, so the lock cannot hash what it points to. Next action: replace ${link} with a copy of what it points to, then run warden compile.` });
});

it("only a command measured in rounds leaves the scores of the earlier method behind", async () => {
  const set = await loadRecords(root, ".");
  const [subject] = subjectsOf(set, set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails)));
  if (subject === undefined) throw new Error("the pack has no Guardrail");
  const earlier = ({ g, groups }: typeof subject): string =>
    sha256(canonicalJson(["bench", g.id, g.version, g.implementation, g.options ?? null, "0.0.0", BENCH_DEFAULTS, groups, [], ...(g.benchmark === undefined ? [] : [g.benchmark])]));
  const { packDir: _, ...g } = subject.g;
  const lint = { ...subject, g };
  const command = { ...subject, g: { ...g, implementation: "cmd:true" } };
  const fixed = { ...subject, g: { ...g, implementation: "cmd:true", benchmark: "fixed-input" as const } };
  expect(await benchKey(lint, "0.0.0", BENCH_DEFAULTS)).toBe(earlier(lint));
  expect(await benchKey(fixed, "0.0.0", BENCH_DEFAULTS)).toBe(earlier(fixed));
  expect(await benchKey(command, "0.0.0", BENCH_DEFAULTS)).not.toBe(earlier(command));
});
