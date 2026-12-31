import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { fsAdapter } from "../src/adapters/tree.js";
import { loadRecords, readBundledPacks } from "../src/records/load.js";
import { runGuardrails } from "../src/runner/run.js";

const repo = resolve(import.meta.dirname, "..");
const config = `project: behaviors
base: main
packs:
  - id: behaviors
    paths: ["**/*"]
    settings: { skipFolders: [archive] }
tierBudgetMs: { edit: 2000, commit: 10000, boundary: 120000 }
loopBreakerRepeats: 3
`;

async function check(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "warden-behaviors-"));
  const put = async (path: string, content: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  try {
    await put(".warden/config.yaml", config);
    const set = await loadRecords(root, repo);
    const rules = set.packs.flatMap(pack => pack.practices.flatMap(p => p.guardrails));
    for (const [path, content] of Object.entries({ ...files, ...fsAdapter.emit(rules, set) })) await put(path, content);
    const results = await runGuardrails(set, rules, Object.keys(files), { root, generatedDir: join(root, ".warden/generated") });
    for (const result of results) expect(result.problem).toBeUndefined();
    return results.flatMap(result => result.violations);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const findings = async (files: Record<string, string>) =>
  (await check(files)).map(({ file, line, message }) => `${file}:${String(line)} ${message}`);

const record = (...behaviors: object[]) => JSON.stringify({ behaviors }, null, 2);
const tested = (id: string, testRef?: string) => ({ id, status: "tested", ...(testRef === undefined ? {} : { testRef }) });

it("ships the behaviors pack", async () => {
  expect((await readBundledPacks(repo)).map(pack => pack.id)).toContain("behaviors");
});

it("reports only the claims that no test names", async () => {
  expect(await findings({
    "cart/.feature.json": record(tested("total"), tested("tax"), { id: "ship", status: "implemented" }, { id: "gift", status: "verified" }),
    "cart/cart.test.ts": 'it("adds up [bhv:total]", () => {});',
  })).toEqual([
    'cart/.feature.json:8 tax says "tested", but no test names it.',
    'cart/.feature.json:16 gift says "verified", but no test names it.',
  ]);
});

it("does not count a skipped test, a test in a skipped group, or a marker inside a test's body", async () => {
  expect(await findings({
    "cart/.feature.json": record(tested("a"), tested("b"), tested("c"), tested("d")),
    "cart/cart.test.ts": `it.skip("one [bhv:a]", () => {});
describe.skip("off", () => { it("two [bhv:b]", () => {}); });
it("three", () => { expect(name).toBe("[bhv:c]"); });
xit("four [bhv:d]", () => {});`,
  })).toEqual([
    'cart/.feature.json:4 a says "tested", but the only test that names it is skipped: cart/cart.test.ts:1.',
    'cart/.feature.json:8 b says "tested", but the only test that names it is skipped: cart/cart.test.ts:2.',
    'cart/.feature.json:12 c says "tested", but no test names it.',
    'cart/.feature.json:16 d says "tested", but the only test that names it is skipped: cart/cart.test.ts:4.',
  ]);
});

it("finds names in groups, tables, templates and comments", async () => {
  expect(await findings({
    "cart/.feature.json": record(tested("group"), tested("table"), tested("each"), tested("template"), tested("comment"), tested("when")),
    "cart/cart.test.tsx": `describe("cart [bhv:group]", () => { it("works", () => {}); });
for (const [title, value] of [["adds [bhv:table]", 1]] as const) it(title, () => { expect(value).toBe(1); });
it.each([1, 2])("each %s [bhv:each]", () => {});
it(\`shows \${count} items [bhv:template]\`, () => {});
// @behavior comment
test("says so", async () => {});
it.skipIf(slow)("sometimes [bhv:when]", () => {});`,
  })).toEqual([]);
});

it("reports a test reference to the wrong file or to no file", async () => {
  expect(await findings({
    "cart/.feature.json": record(tested("moved", "cart/old.test.ts#moved"), tested("other", "cart/b.test.ts#other"), tested("right", "cart/a.test.ts:3")),
    "cart/a.test.ts": 'it("x [bhv:moved] [bhv:other] [bhv:right]", () => {});',
    "cart/b.test.ts": 'it("y", () => {});',
  })).toEqual([
    "cart/.feature.json:4 moved gives cart/old.test.ts as its test, but that file does not exist.",
    "cart/.feature.json:9 other gives cart/b.test.ts as its test, but that file does not name it.",
  ]);
});

it("reads an id as the nearest feature's, and reports names that are unknown or shared", async () => {
  expect(await findings({
    "a/.feature.json": record(tested("same")),
    "b/.feature.json": record({ id: "same", status: "implemented" }),
    "a/x.test.ts": 'it("in a [bhv:same]", () => {});',
    "c/x.test.ts": 'it("far away [bhv:same] [bhv:gone]", () => {});',
  })).toEqual([
    "c/x.test.ts:1 This test names the behavior same, which more than one record has, so it counts for none.",
    "c/x.test.ts:1 This test names the behavior gone, which no record has.",
  ]);
});

it("says so when a claim shares its id with another record", async () => {
  expect(await findings({
    "cart/.feature.json": record(tested("same")),
    "cart/list/.feature.json": record({ id: "same", status: "implemented" }),
    "cart/list/x.test.ts": 'it("in the list [bhv:same]", () => {});',
  })).toEqual(['cart/.feature.json:4 same says "tested", but the tests that name it mean another record with the same id, or could mean either.']);
});

it("reads a shared behaviors folder, and leaves out skipped folders", async () => {
  expect(await findings({
    "e2e/behaviors/cart.json": JSON.stringify({ groups: [{ behaviors: [{ id: "cart.total" }] }] }),
    "e2e/cart.spec.ts": "/**\n * @behavior cart.total\n * @behavior cart.gone\n */\ntest('adds up', async () => {});",
    "archive/.feature.json": record(tested("old")),
  })).toEqual(["e2e/cart.spec.ts:3 This test names the behavior cart.gone, which no record has."]);
});

it("reports a record that does not parse, and still checks the others", async () => {
  expect(await findings({ "a/.feature.json": "{", "b/.feature.json": record(tested("x")) })).toEqual([
    expect.stringContaining("a/.feature.json:1 This file does not parse"),
    'b/.feature.json:4 x says "tested", but no test names it.',
  ]);
});

it("reads Playwright groups, fixme, todo, and a comment above a skipped test", async () => {
  expect(await findings({
    "cart/.feature.json": record(tested("ok"), tested("fix"), tested("later"), tested("note")),
    "cart/a.e2e.ts": `test.describe("cart", () => { test("adds [bhv:ok]", async () => {}); });
test.fixme("fix [bhv:fix]", async () => {});
it.todo("later [bhv:later]");
// @behavior note
it.skip("note", () => {});`,
  })).toEqual([["8 fix", 2], ["12 later", 3], ["16 note", 4]].map(([at, line]) =>
    `cart/.feature.json:${String(at)} says "tested", but the only test that names it is skipped: cart/a.e2e.ts:${String(line)}.`));
});

it("accepts a running test beside a skipped one, and a reference to any test that names the behavior", async () => {
  expect(await findings({
    "cart/.feature.json": record(tested("x", "cart/b.test.ts#x")),
    "cart/a.test.ts": 'it.skip("old [bhv:x]", () => {}); it("one [bhv:x]", () => {});',
    "cart/b.test.ts": 'it("two [bhv:x]", () => {});',
  })).toEqual([]);
});

it("does not take a folder for another whose name starts the same", async () => {
  expect(await findings({
    "cart/.feature.json": record(tested("x")),
    "b/.feature.json": record({ id: "x", status: "implemented" }),
    "cart-old/a.test.ts": 'it("t [bhv:x]", () => {});',
  })).toEqual([expect.stringContaining("cart/.feature.json:4 x says"), expect.stringContaining("which more than one record has")]);
});

it("leaves out installed packages and schemas", async () => {
  expect(await findings({ "node_modules/p/.feature.json": record(tested("x")), "behaviors/cart.schema.json": record(tested("y")) })).toEqual([]);
});

it("advises the file whose test names the behavior", async () => {
  expect((await check({
    "cart/.feature.json": record(tested("x", "cart/old.test.ts#x")),
    "cart/a.test.ts": 'it("t [bhv:x]", () => {});',
  })).map(({ doThis }) => doThis)).toEqual(["Set testRef to cart/a.test.ts#x."]);
});

it("prefers a one-letter folder to the project's root record", async () => {
  expect(await findings({
    ".feature.json": record({ id: "x", status: "implemented" }),
    "a/.feature.json": record(tested("x")),
    "a/a.test.ts": 'it("t [bhv:x]", () => {});',
  })).toEqual([]);
});

it("notices when only the referenced file is gone", async () => {
  const same = { "cart/.feature.json": record(tested("x", "cart/notes.txt")), "cart/a.test.ts": 'it("t [bhv:x]", () => {});' };
  expect(await findings({ ...same, "cart/notes.txt": "" })).toEqual([expect.stringContaining("does not name it")]);
  expect(await findings(same)).toEqual([expect.stringContaining("does not exist")]);
});

it.for([
  ["a title with no body", 'it("t [bhv:x]");'],
  ["the skip option", 'it("t [bhv:x]", { skip: true }, () => {});'],
  ["a skip inside the body", 'test("t [bhv:x]", () => { test.skip(true, "why"); });'],
  ["a group whose tests are all skipped", 'describe("g [bhv:x]", () => { it.skip("t", () => {}); });'],
  ["an empty group", 'describe("g [bhv:x]", () => {});'],
] as const)("does not count %s as proof", async ([, source]) => {
  expect(await findings({ "cart/.feature.json": record(tested("x")), "cart/a.test.ts": source })).toEqual([
    'cart/.feature.json:4 x says "tested", but the only test that names it is skipped: cart/a.test.ts:1.',
  ]);
});

it.for([
  ["a skip that depends on a condition", 'test("t [bhv:x]", () => { test.skip(isWindows, "why"); });'],
  ["a skip option that depends on a condition", 'it("t [bhv:x]", { skip: isWindows }, () => {});'],
  ["a group with one running test", 'describe("g [bhv:x]", () => { it.skip("a", () => {}); it("b", () => {}); });'],
  ["a group whose tests come from a helper", 'describe("g [bhv:x]", () => { test.skip(isWindows, "why"); addTests(); });'],
  ["a group with a table of tests", 'describe("g [bhv:x]", () => { it.each([1])("n %s", () => {}); });'],
  ["a comment that ends a sentence", '// Proves @behavior x.\nit("t", () => {});'],
] as const)("counts %s as proof", async ([, source]) => {
  expect(await findings({ "cart/.feature.json": record(tested("x")), "cart/a.test.ts": source })).toEqual([]);
});
