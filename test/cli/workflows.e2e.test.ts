import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, type TestContext } from "vitest";
import { parse, stringify } from "yaml";
import { buildApplication, clean, projectIn, temporary } from "./browser-project.js";

let app: string;
beforeAll(() => {
  app = temporary();
  buildApplication(app);
}, 90_000);
afterAll(() => clean(app));

async function start(context: TestContext, packs = "core") {
  const scratch = temporary(packs.includes("change-video") ? "/tmp" : undefined);
  context.onTestFinished(() => clean(scratch));
  const project = projectIn(app, scratch, packs);
  context.onTestFinished(project.close);
  const url = await project.ready();
  const invoke = (code: number, ...args: string[]) => {
    const result = project.run(...args);
    expect(result.code, args.join(" ") + ": " + result.err + result.out).toBe(code);
    return result.out + result.err;
  };
  return { ...project, url, ok: (...args: string[]) => invoke(0, ...args), reject: (...args: string[]) => invoke(2, ...args) };
}

it("inspects the live project, audits core and reads the recorded checks", async (context) => {
  const { ok, url } = await start(context);
  expect(ok()).toContain("orchard · base main");
  expect(ok("doctor")).toContain("git pre-commit hook");
  expect(ok("resources", "--port", new URL(url).port, "--json")).toContain("status");
  expect(ok("packs", "--format", "json")).toContain("e2e-coverage");
  expect(ok("packs", "verify", "core")).toMatch(/warden-no-comments.*passed/);
  expect(ok("compile")).toContain(".warden/lock.json");
  expect(ok("explain", "no-comments")).toContain("Source files carry no comments.");
  expect(ok("skill", "render", "no-comments", "--rule", "--harness", "codex")).toContain('name: "no-comments"');
  expect(ok("audit", "--tier", "edit", "src/apple.ts")).toContain("0 findings");
  expect(ok("audit-packs", "--base", "main")).toContain("core");
  expect(ok("report", "--json")).toContain('"practice": "no-comments"');
  expect(JSON.parse(ok("runs", "--format", "json"))).toContainEqual(expect.objectContaining({ kind: "cost", guardrail: "run" }));
  expect(ok("bench", "--rule", "warden-no-comments")).toContain("warden-no-comments");
}, 60_000);

it("reports unsafe hook requests and unavailable integrations in an isolated home", async (context) => {
  const { input, ok, reject, url } = await start(context);
  const hook = input(JSON.stringify({ tool_name: "Bash", tool_input: { command: "git commit -n" } }), "guard");
  expect(hook.out + hook.err).toContain("skips the pre-commit hook");
  expect(input(JSON.stringify({ tool_name: "Bash", tool_input: { command: "npm test" } }), "command-rules")).toMatchObject({ code: 0, out: "" });
  const stop = JSON.stringify({ session_id: "orchard", last_assistant_message: "The orchard is ready." });
  expect(input(stop, "glossary", "claude")).toMatchObject({ code: 0, out: "" });
  expect(input(JSON.stringify({ session_id: "orchard", hook_event_name: "SessionEnd" }), "session-end")).toMatchObject({ code: 0, out: "" });
  expect(JSON.parse(ok("reviewers"))).toMatchObject({ ready: [], issues: [expect.stringContaining("No reviewer is configured")] });
  expect(reject("menubar", "install", "--port", "65536")).toContain("port");
  expect(reject("video", "record", "--url", url, "--steps", "steps.sh")).toContain("change-video pack is not enabled");
}, 45_000);

it("creates a pack and unit and compiles their rules and capabilities", async (context) => {
  const { root, ok } = await start(context);
  expect(ok("new", "pack", "fruit")).toContain(".warden/packs/fruit/pack.yaml");
  expect(ok("new", "unit", "orchard-guide", "guide", "--kind", "pack")).toContain("guide/README.md");
  expect(ok("where", "orchard-guide")).toContain("guide/README.md");
  const yaml = join(root, ".warden/config.yaml");
  const config = parse(readFileSync(yaml, "utf8"));
  config.packs.push({ id: "fruit", paths: ["**/*.ts"] });
  writeFileSync(yaml, stringify(config));
  const manifest = join(root, ".warden/packs/fruit/pack.yaml");
  const pack = parse(readFileSync(manifest, "utf8"));
  pack.terms = ["reporting", "checking"].map(id => ({ id, definition: "Orchard " + id, bans: [] }));
  writeFileSync(manifest, stringify(pack));
  writeFileSync(join(root, "examples.yaml"), stringify({ mustPass: "export const x = 1;", mustFail: "debugger;" }));
  ok("new", "rule", "no-debugger", "--pack", "fruit", "--implementation", "eslint:no-debugger", "--statement", "Remove debugger statements.", "--examples", "examples.yaml");
  ok("new", "skill", "fruit-report", "--pack", "fruit", "--serves", "reporting", "--purpose", "Report findings.", "--when", "After a check.", "--command", "warden report");
  ok("new", "tool", "fruit-check", "--pack", "fruit", "--serves", "checking", "--purpose", "Check fruit.", "--when", "Before harvest.", "--command", "warden check");
  expect(ok("compile")).toContain("lock.json");
  expect(ok("report", "--json")).toContain("no-debugger");
  expect(ok("skill", "render", "fruit-report", "--harness", "claude")).toContain("warden report");
  expect(readFileSync(manifest, "utf8")).toContain("fruit-check");
}, 45_000);

it("enrolls a branch and refuses unsigned publication, trust and candidate results", async (context) => {
  const { ok, reject, git, root } = await start(context);
  const ref = "refs/heads/main";
  expect(ok("enroll", "migrate", root, "--ref", ref)).toContain("Enrolled orchard");
  expect(ok("enroll", "compile", root, "--ref", ref)).toContain("Compiled the enrolled policy");
  expect(reject("enroll", "sign", root, "--ref", ref, "--key", "absent")).toContain("absent.pub is missing");
  expect(reject("trust", "HEAD", "--key", "absent", "--reason", "Review import")).toContain("absent.pub is missing");
  const base = git("rev-parse", "HEAD^");
  const head = git("rev-parse", "HEAD");
  expect(JSON.parse(ok("candidate", "orchard", ref, base, head, "--rule", "warden-no-comments"))).toMatchObject({ candidate: head, result: "error", message: expect.stringMatching(/sign|enroll/i) });
  expect(ok("publish", "eslint", "orchard", "findings.json")).toMatch(/cannot verify the enrollment for orchard: unsigned[\s\S]*verdict 2/);
}, 60_000);

const attribution = ["--role", "independent-reviewer", "--actor", "Orchard reviewer", "--reason", "Harvest requirements", "--evidence", "requirements.md"];

it("records a dispute and reads back the ruling in the learning report", async (context) => {
  const { ok } = await start(context);
  const filed = ok("dispute", "warden-no-comments", "src/apple.ts", "--reason", "License notice", "--attempt", "Move to LICENSE");
  const id = filed.split(" ")[2]!;
  expect(JSON.parse(ok("review", "dispute", id, "--status", "rejected", ...attribution))).toMatchObject({ dispute: id, status: "rejected" });
  expect(ok("report", "--learning", "--json")).toContain("warden-no-comments");
}, 45_000);

it("briefs and records a review, then attributes two distinct findings", async (context) => {
  const { git, root, run, ok } = await start(context, "core,review");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(root, "requirements.md"), "Export two apples.\n");
  writeFileSync(join(root, "src/apple.ts"), "export const apple = 3;\n");
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "test/apple.test.ts"), [
    'import { expect, it } from "vitest";',
    'import { apple } from "../src/apple";',
    'it("supplies more than one apple", () => { expect(apple).toBeGreaterThan(1); });',
    "",
  ].join("\n"));
  git("add", "requirements.md", "src/apple.ts", "test");
  git("commit", "-qm", "Change the apple count");
  const head = git("rev-parse", "HEAD");
  const scope = ["--capability", "change-review", "--base", base, "--head", head, "--requirements", "requirements.md"];
  const series = ["--series", "apple-count", "--target", "Orchard"];
  const history = [...series, "--capability", "change-review"];
  expect(ok("review", "brief", ...scope)).toContain(head);
  const finding = (number: number, title: string) => [
    "### Minor " + number + ". " + title, "- Where: src/apple.ts:1", "- Reproduces on: head", "- Spec: yes",
    "- Correction condition: Export the requested number of apples.", "",
  ].join("\n");
  const report = join(root, "../review.txt");
  writeFileSync(report, "Verdict: FAIL\nReviewed head: " + head + "\n\n" + finding(1, "Exports three instead of two") + "\n" + finding(2, "Missing apple export"));
  const triage = run("review", "triage", ...scope, "--report", report, "--format", "json");
  expect(triage.code, triage.err).toBe(1);
  expect(triage.out).toContain("Exports three instead of two");
  const saved = run("review", "record", ...scope, ...series, "--report", report);
  expect(saved.code, saved.err).toBe(1);
  const round = JSON.parse(saved.out).id;
  expect(ok("review", "history", ...history)).toContain(round);
  const decision = [...history, "--round", round, ...attribution];
  expect(ok("review", "rule", ...decision, "--finding", "2")).toContain(round);
  expect(ok("review", "confirm", ...decision, "--finding", "1", "--practice", "no-comments")).toContain(round);
  expect(JSON.parse(ok("review", "proposals"))).toBeInstanceOf(Array);
  expect(JSON.parse(ok("review", "mutations", "--base", "main", "--format", "json"))).toBeInstanceOf(Array);
  const verification = run("review", "verify", "--base", base);
  expect(verification.code, verification.err).toBe(0);
  const verified = JSON.parse(verification.out);
  expect(verified.head).toBe(head);
  expect(verified.outcome, verified.detail).toBe("passed");
}, 60_000);

it("records the live project directory and attaches the video to its checked run", async (context) => {
  const { ok, url, root } = await start(context, "core,change-video");
  ok("check", "--base", "main", "src/apple.ts");
  const steps = join(root, "../steps.sh");
  writeFileSync(steps, [
    'ab wait ".project-list"',
    'ab get text ".project-list" | grep -F orchard',
    'ab screenshot "$OUT/01-projects.jpg"',
    "",
  ].join("\n"));
  const output = ok("video", "record", "--url", url + "/projects", "--steps", steps);
  expect(output).toContain("Recorded run");
  const run = output.match(/Recorded run (\S+) of orchard/)?.[1];
  expect(run).toBeTruthy();
  const receipt = await fetch(url + "/api/runs?project=orchard&view=receipt&run=" + run);
  expect(await receipt.json()).toMatchObject({ runs: [{ run, video: { file: "change.webm", keyframes: ["01-projects.jpg"] } }] });
}, 60_000);
