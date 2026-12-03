import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { prepareReviewers, reviewWithStandby } from "../src/glossary/readiness.js";

const fixture = mkdtempSync(join(tmpdir(), "warden-readiness-"));
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(fixture, { recursive: true, force: true });
});

it("prepares once across concurrent starts and skips a failed primary on later reviews", async () => {
  const log = join(fixture, "calls");
  const pool = join(fixture, "agent-pool");
  writeFileSync(pool, `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const record = line => fs.appendFileSync(process.env.CALL_LOG, line + "\\n");
if (args[0] === "status") {
  record("discover");
  const routes = ["first", "second"].map(account => ({ account, provider: "claude" }));
  console.log(JSON.stringify({ routing: { routes } }));
} else {
  const account = args[args.indexOf("--account") + 1];
  const probe = fs.readFileSync(0, "utf8").includes("Our official name");
  record(account + (probe ? " probe" : " review"));
  if (!probe && account === "first") process.exit(1);
  const findings = probe ? [{ kind: "invented-term", term: "receipt", phrase: "verdict tile", reason: "Use receipt." }] : [];
  console.log(JSON.stringify({ structured_output: { findings } }));
}
`);
  chmodSync(pool, 0o755);
  vi.stubEnv("WARDEN_REVIEW_RUNNER", "");
  vi.stubEnv("WARDEN_HOME", fixture);
  vi.stubEnv("CALL_LOG", log);
  vi.stubEnv("PATH", fixture + ":" + process.env.PATH);
  const [first, second] = await Promise.all([prepareReviewers(), prepareReviewers()]);
  expect(first.generation).toBe(second.generation);
  expect(first.ready.map(route => route.account)).toEqual(["first", "second"]);
  const input = { prose: "The receipt is ready.", terms: [], prompt: "" };
  for (let i = 0; i < 2; i++) expect(await reviewWithStandby(input)).toEqual({ findings: [], reviewer: "second" });
  const lines = readFileSync(log, "utf8").trim().split("\n");
  expect(lines.slice(0, 3).sort()).toEqual(["discover", "first probe", "second probe"]);
  expect(lines.slice(3)).toEqual(["first review", "second review", "second review"]);
  expect((await prepareReviewers()).ready.map(route => route.account)).toEqual(["second"]);
});
