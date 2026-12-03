import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { authoredProse } from "../src/glossary/prose.js";
import { validatedFindings } from "../src/glossary/reviewer.js";
import { readReply } from "../src/glossary/turn.js";
import { bansIn } from "../src/records/terms.js";

const scratch = mkdtempSync(join(tmpdir(), "warden-glossary-test-"));
const app = join(scratch, "app");
const bin = join(scratch, "bin");
const repo = resolve(import.meta.dirname, "..");
const policy = join(app, ".warden/config.yaml");
const compiled = join(app, ".warden/generated/hooks/glossary.json");
const term = { id: "receipt", definition: "The review record.", bans: ["review-slip", "slip++", ""] };
const event = { hook_event_name: "Stop", session_id: "session", turn_id: "one", last_assistant_message: "A review-slip and an ink tile." };
const env = { ...process.env, WARDEN_HOME: scratch, WARDEN_REVIEW_RUNNER: join(bin, "fixture-reviewer") };
const run = (args: string[], input = "") => spawnSync(process.execPath, [join(repo, "bin/warden.js"), ...args], { cwd: app, input, env, encoding: "utf8" });
const config = (enabled: boolean) => writeFileSync(policy, JSON.stringify({
  project: "fixture", base: "main", packs: [{ id: "core", paths: [] }, { id: "glossary", paths: [], enabled }, { id: "local", paths: [] }],
  tierBudgetMs: { edit: 2000, commit: 10000, boundary: 120000 }, loopBreakerRepeats: 3,
}));
beforeAll(() => {
  mkdirSync(join(app, ".warden/packs/local"), { recursive: true });
  mkdirSync(bin);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: app });
  writeFileSync(join(app, ".warden/packs/local/pack.yaml"), JSON.stringify({ id: "local", layer: 100, terms: [term], practices: [] }));
  config(true);
  const result = run(["compile"]);
  expect(result.status, result.stderr).toBe(0);
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

it("checks literal banned phrases in authored prose, including headings and table cells", () => {
  const markdown = '# REVIEW-SLIP\n\n> review-slip\n\n`review-slip` and **slip++**\n\n```\nreview-slip\n```\n\n|col|\n|---|\n|result|\n\n“the old name”';
  const prose = authoredProse([markdown], "I used the old name");
  expect(prose.match(/review-slip/ig)).toHaveLength(1);
  expect(prose).toContain("result");
  expect(prose).not.toContain("old name");
  expect(bansIn(prose, term)).toEqual(["review-slip", "slip++"]);
  expect(bansIn("review-slips and éreview-slip", term)).toEqual([]);
});

it.each(["claude", "codex"] as const)("reads only the current %s exchange and excludes tool and reasoning content", async harness => {
  const transcript = join(scratch, harness + ".jsonl");
  const rows = harness === "claude" ? [
    ...["previous prompt", "current prompt"].map(content => ({ type: "user", sessionId: "session", uuid: "user", message: { content } })),
    { type: "assistant", sessionId: "session", message: { content: [{ type: "text", text: "progress" }, { type: "thinking", thinking: "private" }] } },
    { type: "user", sessionId: "session", message: { content: [{ type: "tool_result", content: "raw output" }] } },
    { type: "assistant", sessionId: "session", message: { content: [{ type: "text", text: event.last_assistant_message }] } },
  ] : [["UserMessage", "current prompt"], ["AgentMessage", "progress"], ["CommandExecution", "raw output"], ["AgentMessage", event.last_assistant_message]]
    .map(([type, text]) => ({ type: "event_msg", payload: { type: "item_completed", turn_id: "one", item: { type, content: [{ type: "text", text }] } } }));
  writeFileSync(transcript, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  expect(await readReply(JSON.stringify({ ...event, transcript_path: transcript }), harness)).toMatchObject({ prompt: "current prompt", messages: ["progress", event.last_assistant_message] });
});

it("rejects model findings about other text or undefined concepts", () => {
  const input = { prose: "ink tile", prompt: "", terms: [term] };
  const item = { kind: "invented-term", phrase: "ink tile", term: "receipt", reason: "Both name the review record." };
  for (const fields of [{ phrase: "unwritten" }, { term: "undeclared" }, { kind: "other" }]) {
    expect(() => validatedFindings(JSON.stringify({ findings: [{ ...item, ...fields }] }), input)).toThrow();
  }
  expect(validatedFindings(JSON.stringify({ findings: [item] }), input)).toEqual([item]);
});

it("returns zero, keeps deterministic matches on reviewer failure, and delivers feedback only to its chat", async () => {
  writeFileSync(join(bin, "fixture-reviewer"), `#!/bin/sh
if grep -q 'Our official name' ; then
  echo '{"findings":[{"kind":"invented-term","phrase":"verdict tile","term":"receipt","reason":"The definition names a receipt."}]}'
else
  exit 1
fi
`);
  chmodSync(join(bin, "fixture-reviewer"), 0o755);
  const result = run(["glossary", "codex"], JSON.stringify(event));
  expect(result.status, result.stderr).toBe(0);
  const path = JSON.parse(result.stdout).systemMessage.split("Glossary review: ")[1];
  await expect.poll(() => JSON.parse(readFileSync(path, "utf8")).status).toBe("review-error");
  expect(JSON.parse(readFileSync(path, "utf8")).synonyms).toEqual([{ phrase: "review-slip", term: "receipt" }]);
  const feedback = (session_id: string) => run(["glossary", "codex", "--feedback"], JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id }));
  expect(feedback("different").stdout).toBe("");
  expect(feedback("session").stdout).toContain("reviewer failed");
  expect(feedback("session").stdout).toBe("");
  expect(run(["glossary", "codex"], "invalid").status).toBe(0);
});

it("retires the compiled hook when disabled and ignores further events", () => {
  expect(existsSync(compiled)).toBe(true);
  config(false);
  const result = run(["compile"]);
  expect(result.status, result.stderr).toBe(0);
  expect(existsSync(compiled)).toBe(false);
  expect(run(["glossary", "claude"], "invalid")).toMatchObject({ status: 0, stdout: "", stderr: "" });
});
