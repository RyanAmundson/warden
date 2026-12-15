import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { fsAdapter } from "../src/adapters/tree.js";
import { loadRecords, readBundledPacks } from "../src/records/load.js";
import { runGuardrails } from "../src/runner/run.js";

const repo = resolve(import.meta.dirname, "..");
const config = `project: journey
base: main
packs:
  - id: e2e-integrity
    paths: ["**/*"]
tierBudgetMs: { edit: 2000, commit: 10000, boundary: 120000 }
loopBreakerRepeats: 3
`;

async function inspect(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "warden-journeys-"));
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
    expect(results).toHaveLength(5);
    return results;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function violations(files: Record<string, string>) {
  const results = await inspect(files);
  for (const result of results) expect(["pass", "not-applicable", "fail"]).toContain(result.status);
  return results.flatMap(result => result.violations);
}

it("ships the integrity pack", async () => {
  expect((await readBundledPacks(repo)).map(pack => pack.id)).toContain("e2e-integrity");
});

it("locates only the repeated middle of two journeys across files", async () => {
  const found = await violations({
    "e2e/b.spec.ts": `test("remove", async ({ page }) => {
  await page.goto("/other");
  await page.goto('/shop')
  await page.getByRole('link', {name:'Cart'}).click()
  await page.click("#remove");
  await expect(page).toHaveTitle("Empty");
});`,
    "e2e/a.spec.ts": `test("total", async ({ page }) => {
  await page.goto("/first");
  await test.step("cart", async () => {
    await page.goto("/shop");
    // Open the cart.
    await page.getByRole("link", { name: "Cart" }).click();
  });
  await expect(page).toHaveTitle("Cart");
});`,
  });
  expect(found).toMatchObject([{
    guardrail: "e2e-shared-steps", file: "e2e/b.spec.ts", line: 3, endLine: 4,
    message: "2 browser actions repeat at e2e/a.spec.ts:4-6 and e2e/b.spec.ts:3-4.",
    doThis: expect.stringContaining("only these actions"),
  }]);
});

it("groups a long run once and separates repeated portions at a different action", async () => {
  const journey = (action: string) => `it("${action}", () => {
  cy.visit("/shop");
  cy.get("#cart").click();
  cy.get("#item").check();
  cy.get("#${action}").click();
  cy.get("#done").click();
  cy.visit("/orders");
  cy.get("h1").should("be.visible");
});`;
  const found = await violations({ "cart.cy.js": [journey("save"), journey("remove")].join("\n") });
  expect(found.map(v => [v.guardrail, v.line, v.endLine])).toEqual([
    ["e2e-shared-steps", 11, 13], ["e2e-shared-steps", 15, 16],
  ]);
});

it("accepts shared helpers, distinct assertions, passive observers, and propagated failures", async () => {
  const results = await inspect({
    "apps/client/e2e/shop.spec.ts": `
      async function open(page) { await page.goto("/shop"); await page.click("#cart"); }
      test("save", async ({ page }) => {
        await page.route("**/api", r => r.continue());
        await open(page);
        await test.step("save", async () => { await expect(page).toHaveTitle("Save"); });
      });
      test("remove", async ({ page }) => {
        try { await open(page); } catch (error) { throw error; }
        await page.click("#remove");
        await expect(page).toHaveTitle("Empty");
      });`,
    "orders.cy.js": `it("orders", () => {
      cy.intercept("GET", "/orders").as("orders");
      cy.intercept("/cart", req => req.continue());
      cy.visit("/orders");
      cy.get("h1").should("be.visible");
    });
    it("title", () => cy.then(() => expect(document.title).to.equal("Orders")));`,
    "src/unit.spec.ts": 'test.only("unit", () => {});',
    "e2e/data.json": "invalid syntax",
  });
  expect(results.map(result => result.status)).toEqual(Array(5).fill("pass"));
});

it("reports focused suites, aliases, skipped tests, and pending tests", async () => {
  const found = await violations({ "shop.e2e.ts": `import { test as run } from "@playwright/test";
run.describe.only("suite", () => {});
run["skip"]("skipped", () => {});
run.fixme("broken", () => {});
it("pending");
run("sample", async () => { run.fail(); expect(result).toBe(1); });
other.skip();
` });
  expect(found.map(v => [v.guardrail, v.line])).toEqual([2, 3, 4, 5, 6].map(line => ["e2e-execution", line]));
});

it("keeps assertions local to a test and ignores unused functions, strings, and trivial comparisons", async () => {
  const found = await violations({ "tests/playwright/shop.ts": `import { test as run, expect as verify } from "./fixtures";
run("empty", () => {});
run("action", async ({page}) => { await page.goto("/"); });
run("text", () => "expect(value).toBe(true)");
run("constant", () => verify(true).toBe(true));
run("same", () => verify(value).toEqual(value));
run("dead", () => { function unused() { verify(result).toBe(1); } });
run("real", () => verify(result).toBe(1));
it("assert", () => assert.equal(actual, 2));
` });
  expect(found.map(v => [v.guardrail, v.line])).toEqual([2, 3, 4, 5, 6, 7].map(line => ["e2e-outcome", line]));
});

it("flags hidden failures and substituted responses, including setup outside tests", async () => {
  const found = await violations({ "shop.e2e.spec.ts": `test.beforeEach(async ({ page }) => {
  await page.route("**/cart", r => r.fulfill({ json: [] }));
  await page.routeFromHAR("recording.har");
});
test("shop", async ({page}) => {
  try { await page.goto("/shop"); } catch {}
  await expect(page).toHaveTitle("Shop").catch(() => false);
  await page.click("#buy").catch(err => console.warn(err));
});
cy.intercept("GET", "/orders", { fixture: "orders" });
cy.intercept("/orders", req => req.reply({ body: [] }));
cy.stub(window, "fetch");
await page.setContent("<h1>Fake cart</h1>");
` });
  expect(found.filter(v => v.guardrail === "e2e-hidden-failure").map(v => v.line)).toEqual([6, 7, 8]);
  expect(found.filter(v => v.guardrail === "e2e-mock").map(v => v.line)).toEqual([2, 3, 10, 11, 12, 13]);
});

it("does not compare a journey with itself or join actions across assertions", async () => {
  const found = await violations({ "e2e/cart.js": `
    test("one", async () => {
      await page.goto("/"); await page.click("a");
      await page.goto("/"); await page.click("a");
      await expect(page).toHaveTitle("A");
    });
    test("two", async () => {
      await page.goto("/");
      await expect(page).toHaveTitle("B");
      await page.click("a");
    });` });
  expect(found).toEqual([]);
});

it("reports incomplete coverage for malformed source", async () => {
  const results = await inspect({ "e2e/broken.ts": "test(" });
  for (const result of results) expect(result).toMatchObject({ status: "error", problem: expect.stringContaining("e2e/broken.ts") });
});
