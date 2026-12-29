import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";
import { buildApplication, clean, projectIn, temporary } from "./browser-project.js";

let app: string;
let browser: Browser;
let page: Page;
let project: ReturnType<typeof projectIn>;
let url: string;

beforeAll(async () => {
  app = temporary();
  buildApplication(app);
  browser = await chromium.launch();
}, 120_000);

beforeEach(async ({ onTestFinished }) => {
  const scratch = temporary();
  onTestFinished(() => clean(scratch));
  project = projectIn(app, scratch);
  onTestFinished(project.close);
  url = await project.ready();
  page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  onTestFinished(() => page.close());
  const errors: string[] = [];
  onTestFinished(() => { expect(errors).toEqual([]); });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
}, 45_000);

afterAll(async () => {
  try { await browser?.close(); } finally { clean(app); }
});

const openProject = async () => {
  await page.goto(url + "/projects");
  await page.locator(".project-list").getByRole("link", { name: /orchard/ }).click();
  await page.getByRole("heading", { name: "orchard", exact: true }).waitFor();
};

it("opens the watched project from the dashboard ring and lists its active checks", async () => {
  await page.goto(url);
  await page.getByRole("region", { name: "Warden is starting" }).waitFor({ state: "hidden" });
  const key = page.getByRole("link", { name: "orchard: no open alerts" });
  await key.press("Enter");
  await page.getByRole("heading", { name: "orchard", exact: true }).waitFor();
  expect(new URL(page.url()).searchParams.get("project")).toBe("orchard");
  await page.getByRole("heading", { name: "core", exact: true }).waitFor();
  await page.getByText("No open tamper detections.").waitFor();
  expect(await page.getByText("Source files carry no comments.", { exact: true }).isVisible()).toBe(true);
}, 45_000);

it("streams a real failing check and its correction into the open run list", async () => {
  await openProject();
  await page.getByRole("link", { name: "Runs", exact: true }).click();
  const search = page.getByRole("searchbox");
  await search.fill("peach.ts");
  await page.getByText("No run matches these filters.").waitFor();
  const navigations: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) navigations.push(request.url());
  });
  const file = join(project.root, "src/peach.ts");
  writeFileSync(file, "// Unwanted comment\nexport const peach = 1;\n");
  const failed = project.run("check", "--base", "main");
  expect(failed.code, failed.err + failed.out).toBe(1);
  expect(failed.out).toMatch(/FAIL src\/peach\.ts:1\s+no-comments/);
  const row = page.locator("tbody tr").first();
  await row.getByText("Failed", { exact: true }).waitFor();
  expect(await search.inputValue()).toBe("peach.ts");
  await search.clear();
  writeFileSync(file, "export const peach = 1;\n");
  const fixed = project.run("check", "--base", "main");
  expect(fixed.code, fixed.err + fixed.out).toBe(0);
  await row.getByText("Pass", { exact: true }).waitFor();
  expect(await page.locator("tbody tr").nth(1).innerText()).toContain("Failed");
  expect(navigations).toEqual([]);
}, 45_000);

it("shows the specific unchecked commit and clears its alert after the requested check", async () => {
  await openProject();
  const clear = page.getByText("No open tamper detections.");
  await clear.waitFor();
  const { git } = project;
  writeFileSync(join(project.root, "src/pear.ts"), "export const pear = 2;\n");
  git("add", "src/pear.ts");
  const sha = git("commit-tree", git("write-tree"), "-p", "HEAD", "-m", "Import pear");
  git("update-ref", "HEAD", sha, git("rev-parse", "HEAD"));
  const alert = page.getByRole("listitem").filter({ hasText: sha });
  await alert.getByText("Unchecked commit", { exact: true }).waitFor();
  expect(await alert.innerText()).toContain(`warden check --base ${sha.slice(0, 12)}^`);
  const result = project.run("check", "--base", sha + "^");
  expect(result.code, result.err).toBe(0);
  await clear.waitFor();
  expect(await alert.count()).toBe(0);
}, 60_000);

it("saves project pack configuration and restores the saved selection after reload", async () => {
  await openProject();
  await page.getByRole("link", { name: "Checks", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "performance pack", exact: true });
  expect(await toggle.isChecked()).toBe(false);
  await toggle.check();
  await page.getByRole("button", { name: "Save pack changes" }).click();
  await page.getByText(/Pack settings saved/).waitFor();
  const config: { packs: unknown[] } = parse(readFileSync(join(project.root, ".warden/config.yaml"), "utf8"));
  expect(config.packs).toContainEqual(expect.objectContaining({ id: "performance" }));
  await page.reload();
  expect(await toggle.isChecked()).toBe(true);
}, 45_000);
