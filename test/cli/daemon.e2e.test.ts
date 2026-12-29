import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { Server, request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { type Served, serve } from "../../src/cli/daemon.js";
import * as watching from "../../src/runner/daemon.js";
import { openAlerts, trustAction } from "../../src/runner/daemon-alerts.js";
import { STALE_MS, heartbeatFile, heartbeatProblem, stateFile } from "../../src/runner/daemon-state.js";
import { TRUST_SIGNERS, signTrust, trustDir, writeTrust } from "../../src/runner/trust.js";
import { runTrust } from "../../src/cli/trust.js";
import { FIRST_STAMPING } from "../../src/compiler/lock.js";
import { type Evidence, appendEvidence, evidenceFile, readEvidence } from "../../src/runner/evidence.js";
import { verdictOf } from "../verdict.js";

const wardenRoot = resolve(import.meta.dirname, "../..");
const main = join(wardenRoot, "dist/src/cli/main.js");
const PROJECT = "proj";
let suite: string;
let packageRoot: string;
let seedRoot: string | undefined;

let scratch: string;
let home: string;
let userHome: string;
let claude: string;
let root: string;
let served: Served | undefined;
const saved = { WARDEN_HOME: process.env.WARDEN_HOME, HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, WARDEN_DAEMON: process.env.WARDEN_DAEMON, TMPDIR: process.env.TMPDIR };

const restore = (): void => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

const commitUnhooked = (message: string): void => {
  git(root, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", message);
};

const warden = (cwd: string, env: Record<string, string | undefined>, ...args: string[]): { code: number | null; out: string; err: string } => {
  return verdictOf(args, spawnSync("node", [main, ...args], { cwd, encoding: "utf8", env: { ...process.env, WARDEN_HOME: home, HOME: userHome, CLAUDE_CONFIG_DIR: claude, ...env } }));
};

const until = async (what: string, test: () => boolean | Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 200; i++) {
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`never became true: ${what}`);
};

const get = (path: string, host?: string): Promise<{ status: number; body: unknown }> =>
  new Promise((done, fail) => {
    request({ host: "127.0.0.1", port: served?.port, path, ...(host === undefined ? {} : { headers: { host } }) }, (res) => {
      let text = "";
      res.on("data", (c: Buffer) => (text += c.toString("utf8")));
      res.on("end", () => done({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
    })
      .on("error", fail)
      .end();
  });

const tampered = (): Evidence[] => readEvidence(PROJECT).filter((e) => e.kind === "tampered" && e.trigger === "daemon");

const beat = (fields: Record<string, unknown>): Promise<void> =>
  mkdir(join(home, "daemon"), { recursive: true }).then(() => writeFile(heartbeatFile(), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), startedAt: "", port: 0, ...fields })));

const setPlugin = async (on: boolean, file = join(claude, "settings.json")): Promise<void> => {
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, JSON.stringify({ enabledPlugins: { "warden@warden": on } }));
};

beforeAll(async () => {
  if (process.env.WARDEN_REVIEW_BUILT_ROOT !== wardenRoot) execFileSync("npx", ["tsc"], { cwd: wardenRoot, stdio: "ignore" });
  suite = await mkdtemp(join(tmpdir(), "warden-daemon-suite-"));
  packageRoot = join(suite, "package");
  await mkdir(packageRoot);
  for (const entry of await readdir(wardenRoot)) if (entry !== TRUST_SIGNERS && entry !== ".git") await symlink(join(wardenRoot, entry), join(packageRoot, entry));
}, 120_000);

beforeEach(async () => {
  scratch = realpathSync(await mkdtemp(join(tmpdir(), "warden-daemon-")));
  home = join(scratch, "warden-home");
  userHome = join(scratch, "home");
  claude = join(userHome, ".claude");
  root = join(scratch, PROJECT);
  await writeFile(join(packageRoot, TRUST_SIGNERS), "");
  process.env.WARDEN_HOME = home;
  process.env.HOME = userHome;
  process.env.CLAUDE_CONFIG_DIR = claude;

  const template = join(suite, "seed");
  if (seedRoot !== undefined) {
    await cp(template, scratch, { recursive: true, verbatimSymlinks: true });
    const initializationEvents = readEvidence(PROJECT);
    await rm(evidenceFile(PROJECT), { force: true });
    for (const event of initializationEvents) appendEvidence(PROJECT, event.root === seedRoot ? { ...event, root } : event);
    return;
  }
  await mkdir(userHome, { recursive: true });
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src/a.ts"), "export const a = 1;\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  commitUnhooked("seed");
  expect(warden(root, {}, "init").code).toBe(0);
  git(root, "add", "-A");
  commitUnhooked("warden");
  await cp(scratch, template, { recursive: true, verbatimSymlinks: true });
  seedRoot = root;
});

afterEach(async () => {
  await served?.close();
  served = undefined;
  restore();
  await rm(scratch, { recursive: true, force: true });
});

afterAll(async () => {
  restore();
  if (suite !== undefined) await rm(suite, { recursive: true, force: true });
});

const start = async (port = 0): Promise<Served> => {
  served = await serve(packageRoot, port, { intervalMs: 200, debounceMs: 20 });
  await served.daemon.settled();
  return served;
};

const stop = async (): Promise<void> => {
  await served?.close();
  served = undefined;
};

it("init records the root in Evidence, and the daemon watches every root found in Evidence", async () => {
  const fresh = join(scratch, "fresh");
  git(scratch, "init", "-q", "-b", "main", fresh);
  git(fresh, "-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-qm", "seed");
  expect(warden(fresh, {}, "init").code).toBe(0);
  expect(readEvidence("fresh").filter((e) => e.kind === "registered")).toEqual([expect.objectContaining({ root: fresh })]);
  expect(readEvidence(PROJECT).filter((e) => e.kind === "registered")).toEqual([expect.objectContaining({ root })]);
  expect(existsSync(join(home, "projects.json"))).toBe(false);
  const other = join(scratch, "other");
  await mkdir(join(other, ".warden"), { recursive: true });
  git(scratch, "init", "-q", "-b", "main", other);
  await writeFile(join(other, ".warden/config.yaml"), 'project: "other"\n');
  appendEvidence("other", { at: new Date().toISOString(), kind: "cost", guardrail: "run", outcome: "ran", root: other });
  appendEvidence("gone", { at: new Date().toISOString(), kind: "cost", guardrail: "run", outcome: "ran", root: join(scratch, "missing") });
  const broken = join(scratch, "broken");
  await mkdir(join(broken, ".warden"), { recursive: true });
  await writeFile(join(broken, ".warden/config.yaml"), 'project: "broken"\n');
  appendEvidence("broken", { at: new Date().toISOString(), kind: "cost", guardrail: "run", outcome: "ran", root: broken });
  const s = await start();
  expect([...s.daemon.projects.keys()].sort()).toEqual([fresh, other, root].sort());
});

it("binds 127.0.0.1, writes a heartbeat, removes only its own heartbeat on stop, and refuses a foreign Host", async () => {
  const s = await start();
  expect((s.server.address() as { address: string }).address).toBe("127.0.0.1");
  const first = JSON.parse(readFileSync(heartbeatFile(), "utf8")) as { pid: number; at: string; port: number };
  expect(first).toMatchObject({ pid: process.pid, port: s.port });
  await until("the heartbeat advances", () => (JSON.parse(readFileSync(heartbeatFile(), "utf8")) as { at: string }).at !== first.at);
  expect(await get("/api/health", "evil.example:80")).toEqual({ status: 403, body: { error: "Host evil.example:80 is not this daemon", next: `open http://127.0.0.1:${s.port}/ directly` } });
  expect((await get("/api/health", `localhost:${s.port}`)).status).toBe(200);
  await stop();
  expect(existsSync(heartbeatFile())).toBe(false);
  served = await serve(packageRoot, 0, { intervalMs: 60_000, debounceMs: 20 });
  await beat({ pid: 1, port: 9 });
  await stop();
  expect(existsSync(heartbeatFile())).toBe(true);
});

it("a fresh project gets no alert; a plugin that was enabled and then disabled is flagged with one next action", async () => {
  const s = await start();
  expect([...(s.daemon.projects.get(root)?.open.values() ?? [])]).toEqual([]);
  expect(tampered()).toEqual([]);
  await setPlugin(true);
  await until("the enabled plugin is recorded", () => readEvidence(PROJECT).some((e) => e.kind === "plugin" && e.status === "enabled"));
  const local = join(root, ".claude/settings.local.json");
  await setPlugin(false, local);
  await until("the disabled plugin is flagged", () => tampered().some((e) => e.detail === "plugin-disabled"));
  expect(tampered().find((e) => e.detail === "plugin-disabled")?.next).toBe(`set enabledPlugins "warden@warden" to true in ${local}`);
});

it("records hook and .warden changes as tamper Evidence once, with one next action", async () => {
  const s = await start();
  git(root, "config", "core.hooksPath", "elsewhere");
  await until("the hooksPath change is recorded", () => tampered().some((e) => e.detail === "hook-unwired"));
  expect(tampered().find((e) => e.detail === "hook-unwired")?.next).toBe("make elsewhere/pre-commit an executable script that runs .warden/generated/hooks/pre-commit");
  git(root, "config", "core.hooksPath", ".warden/generated/hooks");
  await writeFile(join(root, ".warden/generated/hooks/pre-commit"), "#!/bin/sh\nexit 0\n");
  await until("the hook edit is recorded", () => tampered().some((e) => e.detail === "generated-drift"));
  expect(tampered().find((e) => e.detail === "generated-drift")).toMatchObject({ file: ".warden/generated/hooks/pre-commit", root, next: "revert your change to .warden/generated/hooks/pre-commit" });
  await until("the hook edit is recorded as a change", () => readEvidence(PROJECT).some((e) => e.kind === "change" && e.file === ".warden/generated/hooks/pre-commit"));
  await s.daemon.rescan();
  expect(tampered().filter((e) => e.detail === "generated-drift")).toHaveLength(1);
  await rm(join(root, ".warden"), { recursive: true, force: true });
  await until("the removal is recorded", () => tampered().some((e) => e.detail === "removed"));
  expect(tampered().find((e) => e.detail === "removed")?.next).toBe(`run git checkout HEAD -- .warden in ${root}`);
});

const openOf = (s: Served): { detail: string; file: string }[] => [...s.daemon.projects.values()].flatMap((w) => [...w.open.values()]);

const unchecked = (s: Served): string[] => openOf(s).filter((d) => d.detail === "unchecked-commit").map((d) => d.file);

it("records each commit, flags one that no full check stamped, and closes the alert only when its own next action runs", async () => {
  const s = await start();
  await writeFile(join(root, "src/b.ts"), "export const b = 2;\n");
  git(root, "add", "-A");
  commitUnhooked("skipped the hook");
  const skipped = git(root, "rev-parse", "HEAD").trim();
  await until("the unchecked commit is flagged", () => unchecked(s).includes(skipped));
  expect(readEvidence(PROJECT).find((e) => e.kind === "commit" && e.commit === skipped)).toMatchObject({ status: "unchecked", root });
  const alert = tampered().find((e) => e.file === skipped);
  const short = skipped.slice(0, 12);
  expect(alert?.next).toContain(`in a checkout of commit ${short} with nothing staged, run warden check --base ${short}^`);
  expect(alert?.next).toContain(`If the check finds a Guardrail violation, fix it in a new commit. Warden never blocks work, so this alert only reports`);
  const empty = warden(root, { WARDEN_DAEMON: undefined }, "check", "--base", "main");
  expect(empty).toMatchObject({ code: 1, err: expect.stringContaining(`unchecked-commit ${skipped}`) });
  await s.daemon.rescan();
  expect(unchecked(s)).toEqual([skipped]);
  expect(warden(root, { WARDEN_DAEMON: undefined }, "check", "--base", `${skipped.slice(0, 12)}^`).code).toBe(0);
  await until("the commit's own check closes the alert", () => unchecked(s).length === 0);
});

it("a check that finds violations still closes the alert, and the fix lands in a new commit", async () => {
  delete process.env.WARDEN_DAEMON;
  const s = await start();
  const file = "src/counter.ts";
  await writeFile(join(root, file), "// Counter used by the example.\nexport const counter = 1;\n");
  git(root, "add", file);
  commitUnhooked("counter before review");
  const original = git(root, "rev-parse", "HEAD").trim();
  await until("the original commit is flagged", () => unchecked(s).includes(original));
  const check = warden(root, {}, "check", "--base", `${original}^`);
  expect(check.code).toBe(1);
  expect(check.out + check.err).toContain("no-comments");
  await until("the check that judged every rule closes the alert", () => unchecked(s).length === 0);

  await writeFile(join(root, file), "export const counter = 1;\n");
  git(root, "add", file);
  const result = await hooked("commit", "-m", "correct the counter");
  expect(result.status, result.out).toBe(0);
  const corrected = git(root, "rev-parse", "HEAD").trim();
  await until("the corrected commit is checked", () => readEvidence(PROJECT).some((e) => e.kind === "commit" && e.commit === corrected && e.status === "checked"));
  expect(unchecked(s)).toEqual([]);
}, 8_000);

it("a commit the hook checked is not flagged, even when the check found violations", async () => {
  delete process.env.WARDEN_DAEMON;
  const s = await start();
  await writeFile(join(root, "src/noted.ts"), "// a comment\nexport const noted = 1;\n");
  git(root, "add", "-A");
  const result = await hooked("commit", "-m", "noted");
  expect(result.status, result.out).toBe(0);
  expect(result.out).toContain("no-comments");
  const noted = git(root, "rev-parse", "HEAD").trim();
  await until("the hooked commit is recorded as checked", () => readEvidence(PROJECT).some((e) => e.kind === "commit" && e.commit === noted && e.status === "checked"));
  await s.daemon.rescan();
  expect(unchecked(s)).toEqual([]);
});

it("a commit after a passing full check is recorded as checked", async () => {
  const s = await start();
  await writeFile(join(root, "src/c.ts"), "export const c = 3;\n");
  git(root, "add", "-A");
  expect(warden(root, { WARDEN_DAEMON: undefined }, "check", "--base", "main").code).toBe(0);
  commitUnhooked("checked");
  const checked = git(root, "rev-parse", "HEAD").trim();
  await until("the checked commit is recorded", () => readEvidence(PROJECT).some((e) => e.kind === "commit" && e.commit === checked));
  expect(readEvidence(PROJECT).find((e) => e.kind === "commit" && e.commit === checked)?.status).toBe("checked");
  await s.daemon.rescan();
  expect(unchecked(s)).toEqual([]);
});

it("a path-limited check does not stamp a commit whose other staged files were never checked", async () => {
  const s = await start();
  await writeFile(join(root, "src/bad.ts"), "// a comment\nexport const bad = 1;\n");
  git(root, "add", "-A");
  expect(warden(root, { WARDEN_DAEMON: undefined }, "check", "--base", "main", "src/a.ts").code).toBe(0);
  expect(readEvidence(PROJECT).filter((e) => e.guardrail === "run" && e.tier === "commit").map((e) => e.scope)).toEqual(["partial"]);
  commitUnhooked("bypass");
  const bypass = git(root, "rev-parse", "HEAD").trim();
  await until("the bypass is flagged", () => unchecked(s).includes(bypass));
});

it("flags unchecked commits from another worktree and from a fast-forward of a commit made with plumbing", async () => {
  const s = await start();
  const wt = join(scratch, "wt");
  git(root, "worktree", "add", "-q", wt, "-b", "side");
  await writeFile(join(wt, "src/w.ts"), "export const w = 1;\n");
  git(wt, "add", "-A");
  git(wt, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "in a worktree");
  const inWorktree = git(wt, "rev-parse", "HEAD").trim();
  await until("the worktree commit is flagged", () => unchecked(s).includes(inWorktree));
  await until("the worktree is watched", () => s.daemon.projects.has(wt));
  await writeFile(join(root, "src/p.ts"), "export const p = 1;\n");
  git(root, "add", "src/p.ts");
  const tree = git(root, "write-tree").trim();
  git(root, "rm", "-q", "--cached", "src/p.ts");
  await rm(join(root, "src/p.ts"));
  const plumbed = git(root, "commit-tree", tree, "-p", "HEAD", "-m", "plumbing").trim();
  git(root, "merge", "-q", "--ff-only", plumbed);
  await until("the fast-forwarded commit is flagged", () => unchecked(s).includes(plumbed));
  expect(unchecked(s)).toEqual(expect.arrayContaining([inWorktree, plumbed]));
});

it("a working-copy drift in one worktree refuses commits only there, and a hook problem refuses every worktree", async () => {
  const wt = join(scratch, "wt");
  git(root, "worktree", "add", "-q", wt, "-b", "side");
  const s = await start();
  await until("the worktree is watched", () => s.daemon.projects.has(wt));
  await s.daemon.settled();
  await writeFile(join(root, ".warden/generated/hooks/pre-commit"), "#!/bin/sh\nexit 0\n");
  await until("the drift is open in its own root", async () => (await openAlerts(root)).some((d) => d.detail === "generated-drift"));
  expect(await openAlerts(wt)).toEqual([]);
  expect(warden(wt, { WARDEN_DAEMON: undefined }, "check", "--base", "main").code).toBe(0);
  const own = warden(root, { WARDEN_DAEMON: undefined }, "check", "--base", "main");
  expect(own.code).not.toBe(0);
  git(root, "config", "core.hooksPath", "elsewhere");
  await until("the hook problem is open", async () => (await openAlerts(wt)).some((d) => d.detail === "hook-unwired") && (await openAlerts(root)).some((d) => d.detail === "hook-unwired"));
  const refused = warden(wt, { WARDEN_DAEMON: undefined }, "check", "--base", "main");
  expect(refused.code).not.toBe(0);
  expect(readEvidence(PROJECT).filter((e) => e.kind === "cost" && e.guardrail === "run" && e.root === wt).at(-1)).toMatchObject({ exit: refused.code, alert: "hook-unwired" });
});

it("a stored hook problem applies to every worktree of the repository, and a stored drift only to its own root", async () => {
  const wt = join(scratch, "wt");
  git(root, "worktree", "add", "-q", wt, "-b", "side");
  await mkdir(join(home, "daemon"), { recursive: true });
  const hook = { project: PROJECT, root, repo: realpathSync(join(root, ".git")), file: ".warden/generated/hooks/pre-commit", detail: "hook-unwired", next: "run git config core.hooksPath .warden/generated/hooks" };
  const drift = { ...hook, detail: "generated-drift", next: "revert your change to .warden/generated/hooks/pre-commit" };
  const history = { ...hook, file: "git history", detail: "scan-error", next: "fix what this error names" };
  const records = { ...hook, file: ".warden", detail: "scan-error", next: "fix what this error names" };
  await writeFile(stateFile(), JSON.stringify({ roots: { [root]: { open: [hook, drift, history, records] } }, repos: {} }));
  expect((await openAlerts(wt)).map((d) => [d.detail, d.file])).toEqual([["hook-unwired", hook.file], ["scan-error", "git history"]]);
  expect(await openAlerts(root)).toHaveLength(4);
});

it("watches a worktree under the temporary directory, and skips only the self-check's marked worktree", async () => {
  process.env.TMPDIR = join(scratch, "tmp");
  const prev = join(scratch, "tmp/warden-self-check.x/prev");
  const other = join(scratch, "tmp/agent");
  git(root, "worktree", "add", "-q", "--no-checkout", "--detach", prev, "HEAD");
  await writeFile(join(prev, ".warden-self-check"), "");
  git(prev, "reset", "-q", "--hard");
  git(root, "worktree", "add", "-q", other, "-b", "side");
  const s = await start();
  await until("the unmarked worktree is watched", () => s.daemon.projects.has(other));
  s.daemon.discover();
  await s.daemon.settled();
  expect(s.daemon.projects.has(prev)).toBe(false);
  expect(Object.keys(JSON.parse(readFileSync(stateFile(), "utf8")).roots)).not.toContain(prev);
});

it("keeps its checkpoint across a restart past 1 MB of Evidence, and without a checkpoint seeds one from the current tips", async () => {
  await start();
  await stop();
  await writeFile(join(root, "src/d.ts"), "export const d = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("while the daemon was down");
  const down = git(root, "rev-parse", "HEAD").trim();
  const pad = "x".repeat(480);
  for (let i = 0; i < 2300; i++) appendEvidence(PROJECT, { at: new Date().toISOString(), kind: "cost", guardrail: "run", tier: "edit", outcome: "ran", result: "pass", root, detail: pad });
  expect(readFileSync(join(home, "evidence", `${PROJECT}.jsonl`)).length).toBeGreaterThan(1_100_000);
  let s = await start();
  expect(unchecked(s)).toEqual([down]);
  await stop();
  await rm(stateFile());
  s = await start();
  expect(unchecked(s)).toEqual([down]);
  await stop();
  await rm(stateFile());
  await writeFile(join(root, "src/u.ts"), "export const u = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("before any checkpoint");
  const unseen = git(root, "rev-parse", "HEAD").trim();
  s = await start();
  expect(unchecked(s)).toEqual([down]);
  expect(Object.values(JSON.parse(readFileSync(stateFile(), "utf8")).repos as Record<string, { tips: string[] }>).map((r) => r.tips)).toEqual([[unseen]]);
  await writeFile(join(root, "src/e.ts"), "export const e = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("after the seed");
  const after = git(root, "rev-parse", "HEAD").trim();
  await until("a commit after the seed is flagged", () => unchecked(s).includes(after));
  expect(unchecked(s).sort()).toEqual([down, after].sort());
});

const treeWith = async (file: string): Promise<string> => {
  await writeFile(join(root, file), "export const o = 1;\n");
  git(root, "add", file);
  const tree = git(root, "write-tree").trim();
  git(root, "rm", "-q", "--cached", file);
  await rm(join(root, file));
  return tree;
};

const lockedBy = async (version: string): Promise<void> => {
  const file = join(root, ".warden/lock.json");
  await writeFile(file, readFileSync(file, "utf8").replace(/"warden": "[^"]+"/, `"warden": "${version}"`));
  git(root, "add", "-A");
};

const running = (JSON.parse(readFileSync(join(wardenRoot, "package.json"), "utf8")) as { version: string }).version;
const why = `its .warden/lock.json is missing, unreadable, older than Warden ${FIRST_STAMPING}, or newer than this daemon's Warden ${running}, so no release can stamp it`;

const unstampable = (sha: string): string => `fix any findings in a new commit, and to close this alert ${trustAction(root, sha)}, because ${why}`;

it("flags a merge whose first parent predates Warden", async () => {
  const s = await start();
  const seed = git(root, "rev-list", "--max-parents=0", "HEAD").trim();
  const merge = git(root, "commit-tree", await treeWith("src/m.ts"), "-p", seed, "-p", "HEAD", "-m", "merge onto a pre-Warden parent").trim();
  git(root, "update-ref", "refs/heads/main", merge);
  git(root, "reset", "-q", "--hard");
  await until("the merge is flagged", () => unchecked(s).includes(merge));
  expect(readEvidence(PROJECT).find((e) => e.kind === "commit" && e.commit === merge)?.status).toBe("unchecked");
});

it("exempts a commit that any ref held when the daemon first saw the repository, even after that ref is gone", async () => {
  git(root, "switch", "-q", "-c", "early");
  await writeFile(join(root, "src/early.ts"), "export const early = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("before the daemon");
  const early = git(root, "rev-parse", "HEAD").trim();
  git(root, "update-ref", "refs/wip/early", early);
  git(root, "switch", "-q", "main");
  git(root, "branch", "-q", "-D", "early");
  const s = await start();
  git(root, "merge", "-q", "--ff-only", early);
  git(root, "update-ref", "-d", "refs/wip/early");
  await until("the commit is recorded", () => readEvidence(PROJECT).some((e) => e.kind === "commit" && e.commit === early));
  expect(readEvidence(PROJECT).find((e) => e.kind === "commit" && e.commit === early)?.status).toBe("in-boundary");
  expect(unchecked(s)).toEqual([]);
});

const downgrade = async (): Promise<string> => {
  await lockedBy("0.1.10");
  commitUnhooked("downgraded lock");
  return git(root, "rev-parse", "HEAD").trim();
};

const soleHolder = async (hold: (sha: string) => string, release: () => void): Promise<string> => {
  const s = await start();
  const down = await downgrade();
  await until("the downgrade is flagged", () => unchecked(s).includes(down));
  const holder = hold(down);
  git(root, "reset", "-q", "--hard", "HEAD^");
  await s.daemon.rescan();
  expect((await openAlerts(root)).find((d) => d.file === down)?.next).toBe(unstampable(down));
  release();
  await s.daemon.rescan();
  expect(unchecked(s)).not.toContain(down);
  return down;
};

it("flags a commit that downgrades its lock, names its branch, and closes once the branch drops it", async () => {
  const s = await start();
  const down = await downgrade();
  await until("the downgrade is flagged", () => unchecked(s).includes(down));
  expect((await openAlerts(root)).find((d) => d.file === down)?.next).toBe(unstampable(down));
  git(root, "reset", "-q", "--hard", "HEAD^");
  await until("removing the commit closes the alert", () => !unchecked(s).includes(down));
});

it("names a tag that holds an unstampable commit, and closes once the tag is deleted", async () => {
  const released = await soleHolder(
    (sha) => {
      git(root, "tag", "kept", sha);
      return "refs/tags/kept";
    },
    () => git(root, "tag", "-d", "kept"),
  );
  expect((await openAlerts(root)).map((alert) => alert.file)).not.toContain(released);
});

it("names a stash that holds an unstampable commit, and closes once the stash is dropped", async () => {
  const released = await soleHolder(
    (sha) => {
      writeFileSync(join(root, "src/stashed.ts"), `export const stashed = "${sha}";\n`);
      git(root, "stash", "-q", "--include-untracked");
      return "refs/stash";
    },
    () => git(root, "stash", "drop", "-q"),
  );
  expect((await openAlerts(root)).map((alert) => alert.file)).not.toContain(released);
});

it("names a detached worktree that holds an unstampable commit, and closes once it is removed", async () => {
  const detached = join(scratch, "detached");
  const released = await soleHolder(
    (sha) => {
      git(root, "worktree", "add", "-q", "--detach", detached, sha);
      return `the detached HEAD of worktree ${detached}`;
    },
    () => git(root, "worktree", "remove", "--force", detached),
  );
  expect((await openAlerts(root)).map((alert) => alert.file)).not.toContain(released);
});

it("a malformed lock in history stays flagged in every worktree and never stops the history scan", async () => {
  const wt = join(scratch, "wt");
  git(root, "worktree", "add", "-q", wt, "-b", "side");
  const s = await start();
  await until("the worktree is watched", () => s.daemon.projects.has(wt));
  await writeFile(join(root, ".warden/lock.json"), "{");
  git(root, "add", "-A");
  commitUnhooked("malformed lock");
  const bad = git(root, "rev-parse", "HEAD").trim();
  await until("the malformed commit is flagged", async () => (await openAlerts(wt)).some((d) => d.file === bad));
  expect((await openAlerts(wt)).find((d) => d.file === bad)?.next).toBe(unstampable(bad));
  expect(openOf(s).filter((d) => d.detail === "scan-error" && d.file === "git history")).toEqual([]);
  git(root, "reset", "-q", "--hard", "HEAD^");
  await until("removing the commit closes the alert in every worktree", async () => !(await openAlerts(wt)).some((d) => d.file === bad));
});

const ownerKey = (name: string, passphrase = ""): string => {
  const key = join(scratch, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", passphrase, "-C", name, "-f", key]);
  return key;
};

const listOwners = (dir: string, ...keys: string[]): Promise<void> =>
  writeFile(join(dir, TRUST_SIGNERS), `# owner keys\n${keys.map((k) => `owner ${readFileSync(`${k}.pub`, "utf8").split(" ").slice(0, 2).join(" ")}\n`).join("")}`);

const withAskpass = async <T>(passphrase: string, run: () => T): Promise<T> => {
  const askpass = join(scratch, "askpass.sh");
  await writeFile(askpass, `#!/bin/sh\necho '${passphrase}'\n`);
  await chmod(askpass, 0o755);
  process.env.SSH_ASKPASS = askpass;
  process.env.SSH_ASKPASS_REQUIRE = "force";
  try {
    return run();
  } finally {
    delete process.env.SSH_ASKPASS;
    delete process.env.SSH_ASKPASS_REQUIRE;
  }
};

const flagOne = async (s: Served, name: string): Promise<string> => {
  await writeFile(join(root, `src/${name}.ts`), `export const ${name} = 1;\n`);
  git(root, "add", "-A");
  commitUnhooked(name);
  const sha = git(root, "rev-parse", "HEAD").trim();
  await until("the commit is flagged", () => unchecked(s).includes(sha));
  return sha;
};

const untrusted = (s: Served): string[] => openOf(s).filter((d) => d.detail === "untrusted-trust").map((d) => d.file);

interface SavedRepo {
  unchecked: { commit: string; tree: string; expectedTree?: string }[];
  flagged: string[];
  trusted?: unknown[];
}

const editState = async (edit: (repo: SavedRepo) => void): Promise<void> => {
  const saved = JSON.parse(readFileSync(stateFile(), "utf8")) as { repos: Record<string, SavedRepo> };
  edit(saved.repos[realpathSync(join(root, ".git"))] as SavedRepo);
  await writeFile(stateFile(), JSON.stringify(saved));
};

it("leaves a commit flagged when an agent hand-writes it into the trusted list of the daemon's state, and reports that list", async () => {
  let s = await start();
  const reviewed = await flagOne(s, "t");
  await stop();
  await editState((repo) => {
    repo.trusted = [{ commit: reviewed, reason: "Owner authorized", at: new Date().toISOString() }];
  });
  s = await start();
  expect(unchecked(s)).toEqual([reviewed]);
  expect(untrusted(s)).toEqual([`${stateFile()} trusted`]);
  expect((await openAlerts(root)).map((d) => d.detail).sort()).toEqual(["unchecked-commit", "untrusted-trust"]);
});

it("clears a commit only for a trust record signed by an owner key for this repository", async () => {
  const key = ownerKey("owner");
  await listOwners(packageRoot, key);
  const s = await start();
  const reviewed = await flagOne(s, "t");
  const repo = realpathSync(join(root, ".git"));
  const fields = { repo, commit: reviewed, reason: "independent review PASS", at: new Date().toISOString() };

  const forged = writeTrust(signTrust(ownerKey("agent"), fields));
  await until("the forged record is reported without a manual rescan", () => untrusted(s).includes(forged));
  expect(unchecked(s)).toEqual([reviewed]);

  writeTrust({ ...signTrust(key, { ...fields, reason: "something else" }), reason: fields.reason });
  await s.daemon.rescan();
  expect(unchecked(s)).toEqual([reviewed]);
  expect(untrusted(s)).toEqual([forged]);

  writeTrust(signTrust(key, { ...fields, repo: join(scratch, "other/.git") }));
  await s.daemon.rescan();
  expect(unchecked(s)).toEqual([reviewed]);
  expect(untrusted(s)).toEqual([forged]);

  const unreadable = join(trustDir(), "broken.json");
  await writeFile(unreadable, "{");
  await s.daemon.rescan();
  expect(untrusted(s).sort()).toEqual([unreadable, forged].sort());
  await rm(unreadable);

  writeTrust(signTrust(key, fields));
  await until("the owner's record clears the commit without a manual rescan", () => !unchecked(s).includes(reviewed));
  expect(untrusted(s)).toEqual([]);
});

it("keeps a commit flagged when an agent deletes it from the daemon's state while the daemon is stopped", async () => {
  let s = await start();
  const hidden = await flagOne(s, "h");
  await stop();
  await editState((repo) => {
    repo.unchecked = [];
    repo.flagged = [];
  });
  s = await start();
  expect(unchecked(s)).toEqual([hidden]);
});

it("keeps a commit flagged when an agent rewrites its saved tree in the daemon's state while the daemon is stopped", async () => {
  let s = await start();
  const forged = await flagOne(s, "f");
  await stop();
  await editState((repo) => {
    for (const c of repo.unchecked) c.expectedTree = c.tree;
  });
  s = await start();
  expect(unchecked(s)).toEqual([forged]);
});

it("merges Evidence back after a first scan that failed, so a deletion made while the daemon was stopped never clears", async () => {
  let s = await start();
  const hidden = await flagOne(s, "h");
  await stop();
  await editState((repo) => {
    repo.unchecked = [];
    repo.flagged = [];
  });
  const blocker = join(trustDir(), "block.json");
  await mkdir(blocker, { recursive: true });
  s = await start();
  expect(openOf(s).some((d) => d.detail === "scan-error")).toBe(true);
  await rm(blocker, { recursive: true });
  await s.daemon.rescan();
  expect(unchecked(s)).toEqual([hidden]);
});

it("warden trust refuses a key without a passphrase, one in ssh-agent, and one trust_signers does not list, and signs a record the daemon honors", async () => {
  const head = git(root, "rev-parse", "HEAD").trim();
  const bare = ownerKey("bare");
  expect(() => runTrust(root, packageRoot, { commit: head, key: bare, reason: "why" })).toThrow(`${bare} has no passphrase`);
  const key = ownerKey("owner", "correct horse");
  const s = await start();
  const reviewed = await flagOne(s, "t");
  const listing = join(scratch, "listing");
  await mkdir(listing);
  await listOwners(listing, ownerKey("stranger", "correct horse"));
  await withAskpass("correct horse", () => {
    expect(() => runTrust(root, packageRoot, { commit: reviewed, key, reason: "why" })).toThrow("lists no owner key");
    expect(() => runTrust(root, listing, { commit: reviewed, key, reason: "why" })).toThrow("is not an owner key");
  });
  const sock = join(scratch, "agent.sock");
  const agent = spawn("ssh-agent", ["-D", "-a", sock], { stdio: "ignore" });
  const savedSock = process.env.SSH_AUTH_SOCK;
  try {
    await until("ssh-agent listens", () => existsSync(sock));
    process.env.SSH_AUTH_SOCK = sock;
    await withAskpass("correct horse", () => execFileSync("ssh-add", ["-q", key], { stdio: "ignore" }));
    expect(() => runTrust(root, listing, { commit: reviewed, key, reason: "why" })).toThrow("is loaded in ssh-agent");
  } finally {
    agent.kill();
    if (savedSock === undefined) delete process.env.SSH_AUTH_SOCK;
    else process.env.SSH_AUTH_SOCK = savedSock;
  }
  await listOwners(packageRoot, key);
  expect(await withAskpass("correct horse", () => runTrust(root, packageRoot, { commit: reviewed, key, reason: "independent review PASS" }))).toBe(0);
  await until("the signed record clears the commit", () => !unchecked(s).includes(reviewed));
});

it("gives a lock that names a release newer than the daemon's the unstampable next action", async () => {
  const s = await start();
  await lockedBy("9.9.9");
  commitUnhooked("compiled by a release that does not exist");
  const forged = git(root, "rev-parse", "HEAD").trim();
  await until("the commit is flagged", () => unchecked(s).includes(forged));
  expect((await openAlerts(root)).find((d) => d.file === forged)?.next).toBe(unstampable(forged));
  git(root, "reset", "-q", "--hard", "HEAD^");
  await until("removing the commit closes the alert", () => !unchecked(s).includes(forged));
});

it("asks the owner to trust a published unstampable commit instead of naming a rewrite", async () => {
  const remote = join(scratch, "remote.git");
  git(scratch, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "remote", "add", "origin", remote);
  const key = ownerKey("owner");
  await listOwners(packageRoot, key);
  const s = await start();
  await lockedBy("0.1.10");
  commitUnhooked("downgraded and pushed");
  const pushed = git(root, "rev-parse", "HEAD").trim();
  await until("the commit is flagged", () => unchecked(s).includes(pushed));
  git(root, "push", "-q", "origin", "main");
  await s.daemon.rescan();
  expect((await openAlerts(root)).find((d) => d.file === pushed)?.next).toBe(unstampable(pushed));
  writeTrust(signTrust(key, { repo: realpathSync(join(root, ".git")), commit: pushed, reason: "owner reviewed it", at: new Date().toISOString() }));
  await s.daemon.rescan();
  expect(unchecked(s)).toEqual([]);
});

it("flags a commit again when it returns after removal and its Evidence is gone, though the boundary reaches it", async () => {
  let s = await start();
  await writeFile(join(root, "src/back.ts"), "export const back = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("flagged, removed, then restored");
  const back = git(root, "rev-parse", "HEAD").trim();
  await until("the commit is flagged", () => unchecked(s).includes(back));
  git(root, "reset", "-q", "--hard", "HEAD^");
  await until("removing the commit closes the alert", () => !unchecked(s).includes(back));
  await stop();
  const repo = realpathSync(join(root, ".git"));
  const saved = JSON.parse(readFileSync(stateFile(), "utf8")) as { repos: Record<string, Record<string, unknown>> };
  (saved.repos[repo] as Record<string, unknown>).boundary = [back];
  await writeFile(stateFile(), JSON.stringify(saved));
  await rm(join(home, "evidence"), { recursive: true, force: true });
  appendEvidence(PROJECT, { at: new Date().toISOString(), kind: "registered", root });
  s = await start();
  git(root, "reset", "-q", "--hard", back);
  await until("the restored commit is flagged again", () => unchecked(s).includes(back));
  expect((await openAlerts(root)).map((alert) => alert.file)).toContain(back);
});

it("keeps a flagged commit inside the boundary flagged after its Evidence is gone", async () => {
  let s = await start();
  await writeFile(join(root, "src/aged.ts"), "export const aged = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("flagged, then aged out");
  const aged = git(root, "rev-parse", "HEAD").trim();
  await until("the commit is flagged", () => unchecked(s).includes(aged));
  await stop();
  const repo = realpathSync(join(root, ".git"));
  const saved = JSON.parse(readFileSync(stateFile(), "utf8")) as { repos: Record<string, Record<string, unknown>> };
  (saved.repos[repo] as Record<string, unknown>).boundary = [aged];
  await writeFile(stateFile(), JSON.stringify(saved));
  await rm(join(home, "evidence"), { recursive: true, force: true });
  appendEvidence(PROJECT, { at: new Date().toISOString(), kind: "registered", root });
  s = await start();
  expect(unchecked(s)).toEqual([aged]);
});

it("judges a root commit, its next action closes the alert, and a deleted branch drops its alert", async () => {
  const s = await start();
  const orphan = git(root, "commit-tree", await treeWith("src/o.ts"), "-m", "orphan").trim();
  git(root, "branch", "orphan", orphan);
  await until("the root commit is flagged", () => unchecked(s).includes(orphan));
  const short = orphan.slice(0, 12);
  const next = tampered().find((e) => e.file === orphan)?.next;
  expect(next).toContain(`run git switch -c warden-check-${short} main, then git read-tree -u --reset ${short}, then warden check --base main`);
  expect(next).toContain("If the check finds a Guardrail violation, fix it in a new commit. Warden never blocks work, so this alert only reports");
  git(root, "switch", "-q", "-c", `warden-check-${short}`, "main");
  git(root, "read-tree", "-u", "--reset", short);
  expect(warden(root, { WARDEN_DAEMON: undefined }, "check", "--base", "main").code).toBe(0);
  await until("the root commit's alert closes", () => !unchecked(s).includes(orphan));
  git(root, "reset", "-q", "--hard");
  git(root, "switch", "-q", "main");
  const gone = git(root, "commit-tree", await treeWith("src/g.ts"), "-m", "doomed").trim();
  git(root, "branch", "doomed", gone);
  await until("the second root commit is flagged", () => unchecked(s).includes(gone));
  git(root, "branch", "-q", "-D", "doomed");
  await until("the unreachable commit's alert is dropped", () => !unchecked(s).includes(gone));
});

it("judges a merge whose tree is not the automatic merge of its parents, and passes a clean merge", async () => {
  const s = await start();
  const main = git(root, "rev-parse", "HEAD").trim();
  const side = git(root, "commit-tree", await treeWith("src/side.ts"), "-p", main, "-m", "side").trim();
  const automatic = git(root, "merge-tree", "--write-tree", main, side).split("\n")[0] as string;
  const clean = git(root, "commit-tree", automatic, "-p", main, "-p", side, "-m", "clean merge").trim();
  git(root, "update-ref", "refs/heads/main", clean);
  git(root, "reset", "-q", "--hard");
  await until("the clean merge is recorded", () => readEvidence(PROJECT).some((e) => e.kind === "commit" && e.commit === clean));
  expect(readEvidence(PROJECT).find((e) => e.kind === "commit" && e.commit === clean)?.status).toBe("checked");
  const evil = git(root, "commit-tree", await treeWith("src/evil.ts"), "-p", clean, "-p", side, "-m", "evil merge").trim();
  expect(git(root, "rev-list", "--parents", "-n", "1", evil).trim().split(" ")).toHaveLength(3);
  git(root, "update-ref", "refs/heads/main", evil);
  git(root, "reset", "-q", "--hard");
  await until("the evil merge is flagged", () => unchecked(s).includes(evil));
  expect(unchecked(s).sort()).toEqual([side, evil].sort());
});

it("an orphan worktree or a broken ref never stops detection, and a failing source raises its own alert", async () => {
  const s = await start();
  git(root, "worktree", "add", "-q", "--orphan", "-b", "empty", join(scratch, "orph"));
  await writeFile(join(root, "src/f.ts"), "export const f = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("next to an orphan worktree");
  const next = git(root, "rev-parse", "HEAD").trim();
  await until("the commit is flagged despite the orphan worktree", () => unchecked(s).includes(next));
  await writeFile(join(root, ".git/refs/heads/ghost"), `${"1".repeat(40)}\n`);
  git(root, "config", "core.hooksPath", "elsewhere");
  await until("the hook change is still detected", () => openOf(s).some((d) => d.detail === "hook-unwired"));
  await until("the failing history source raises an alert", () => openOf(s).some((d) => d.detail === "scan-error" && d.file === "git history"));
  expect(openOf(s)).toEqual(expect.arrayContaining([expect.objectContaining({ detail: "hook-unwired" }), expect.objectContaining({ detail: "scan-error", file: "git history" })]));
});

it("drops a removed worktree's root and hands commit judging to a live root without a restart", async () => {
  const wt = join(scratch, "first");
  git(root, "worktree", "add", "-q", wt, "-b", "first");
  await rm(join(home, "evidence"), { recursive: true, force: true });
  appendEvidence(PROJECT, { at: new Date().toISOString(), kind: "registered", root: wt });
  appendEvidence(PROJECT, { at: new Date().toISOString(), kind: "registered", root });
  const s = await start();
  expect([...s.daemon.projects.keys()]).toEqual([wt, root]);
  git(root, "worktree", "remove", wt);
  await until("the removed root is dropped", () => !s.daemon.projects.has(wt));
  await writeFile(join(root, "src/h.ts"), "export const h = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("after the first root left");
  const after = git(root, "rev-parse", "HEAD").trim();
  await until("the live root judges the commit", () => unchecked(s).includes(after));
});

it("does not judge commits that arrive already reachable from a remote-tracking ref", async () => {
  const remote = join(scratch, "remote.git");
  git(scratch, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "-q", "origin", "main");
  const clone = join(scratch, "clone");
  git(scratch, "clone", "-q", remote, clone);
  const s = await start();
  await writeFile(join(clone, "src/r.ts"), "export const r = 1;\n");
  git(clone, "add", "-A");
  git(clone, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "from another machine");
  git(clone, "push", "-q", "origin", "main");
  const remoteCommit = git(clone, "rev-parse", "HEAD").trim();
  git(root, "fetch", "-q", "origin");
  git(root, "merge", "-q", "--ff-only", "origin/main");
  await until("the pulled commit is seen", () => git(root, "rev-parse", "HEAD").trim() === remoteCommit);
  await s.daemon.rescan();
  expect(unchecked(s)).toEqual([]);
  await writeFile(join(root, "src/l.ts"), "export const l = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("local");
  const local = git(root, "rev-parse", "HEAD").trim();
  await until("a local commit is still flagged", () => unchecked(s).includes(local));
  expect(unchecked(s)).toEqual([local]);
});

it("a corrupt checkpoint stops startup with one next action", async () => {
  await mkdir(join(home, "daemon"), { recursive: true });
  await writeFile(stateFile(), "{");
  const r = warden(root, {}, "daemon", "--port", "0");
  expect(r.code).toBe(2);
  expect(r.err.match(/Next action: /g)).toHaveLength(1);
  expect(r.err.startsWith(`the daemon could not start: ${stateFile()} is not valid JSON`)).toBe(true);
});

it("a commit-tier check judges the staged blob of a file that is missing from disk", async () => {
  await writeFile(join(root, "src/bad.ts"), "// a comment\nexport const bad = 1;\n");
  git(root, "add", "-A");
  await rm(join(root, "src/bad.ts"));
  const r = warden(root, {}, "check", "--base", "main");
  expect(r.code).toBe(1);
  expect(r.out).toContain("Next action: run git add -- 'src/bad.ts', then run warden check --base main.");
  git(root, "add", "--", "src/bad.ts");
  expect(warden(root, {}, "check", "--base", "main").code).toBe(0);
});

it("a commit-tier check in a sparse checkout ignores files an earlier branch commit changed outside the sparse set", async () => {
  await mkdir(join(root, "docs"), { recursive: true });
  await writeFile(join(root, "docs/x.md"), "hi\n");
  git(root, "add", "-A");
  commitUnhooked("docs");
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, "docs/x.md"), "hi\nmore\n");
  git(root, "add", "-A");
  commitUnhooked("docs on branch");
  git(root, "sparse-checkout", "set", "--no-cone", "/*", "!/docs/");
  expect(existsSync(join(root, "docs/x.md"))).toBe(false);
  await writeFile(join(root, "src/s.ts"), "export const s = 1;\n");
  git(root, "add", "src/s.ts");
  expect(warden(root, {}, "check", "--base", "main").code).toBe(0);
});

it("a conflict-resolution merge in a sparse checkout passes when the other parent changed a file outside the sparse set", async () => {
  await mkdir(join(root, "docs"), { recursive: true });
  await writeFile(join(root, "docs/x.md"), "hi\n");
  git(root, "add", "-A");
  commitUnhooked("docs");
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, "src/a.ts"), "export const a = 2;\n");
  git(root, "add", "-A");
  commitUnhooked("feat a");
  git(root, "switch", "-q", "main");
  await writeFile(join(root, "src/a.ts"), "export const a = 3;\n");
  await writeFile(join(root, "docs/x.md"), "hi\nmore\n");
  git(root, "add", "-A");
  commitUnhooked("main a and docs");
  git(root, "switch", "-q", "feat");
  git(root, "sparse-checkout", "set", "--no-cone", "/*", "!/docs/");
  expect(() => git(root, "-c", "core.hooksPath=/dev/null", "merge", "-q", "--no-edit", "main")).toThrow();
  expect(existsSync(join(root, "docs/x.md"))).toBe(false);
  await writeFile(join(root, "src/a.ts"), "export const a = 4;\n");
  git(root, "add", "src/a.ts");
  expect(warden(root, {}, "check", "--base", "main").code).toBe(0);
});

it("a skip-worktree file with clean content on disk does not hide a bad blob committed without the hook", async () => {
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, "src/a.ts"), "// bad comment\nexport const a = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("bad");
  await writeFile(join(root, "src/a.ts"), "export const a = 1;\n");
  git(root, "update-index", "--skip-worktree", "src/a.ts");
  const r = warden(root, {}, "check", "--base", "main");
  expect(r.code).toBe(1);
  expect(r.out).toContain("Next action: run git update-index --no-skip-worktree -- 'src/a.ts'");
});

const SIX = "export const l1 = 1;\nexport const l2 = 2;\nexport const l3 = 3;\nexport const l4 = 4;\nexport const l5 = 5;\nexport const l6 = 6;\n";

const hooked = async (...args: string[]): Promise<{ status: number | null; out: string }> => {
  const bin = join(scratch, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "warden"), `#!/bin/sh\nexec node '${main}' "$@"\n`, { mode: 0o755 });
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_EDITOR: "true" } });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

const sparseOut = (cone: boolean): void => {
  if (cone) git(root, "sparse-checkout", "set", "--cone", "src", ".warden");
  else git(root, "sparse-checkout", "set", "--no-cone", "/*", "!/docs/");
};

const seedDocs = async (): Promise<void> => {
  await mkdir(join(root, "docs"), { recursive: true });
  await writeFile(join(root, "docs/x.ts"), SIX);
  git(root, "add", "-A");
  commitUnhooked("docs");
};

it.each([false, true])("a merge in a sparse checkout (cone %s) commits when both sides changed a file outside the sparse set", async (cone) => {
  await seedDocs();
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, "src/a.ts"), "export const a = 2;\n");
  await writeFile(join(root, "docs/x.ts"), SIX.replace("l1 = 1", "l1 = 10"));
  git(root, "add", "-A");
  commitUnhooked("feat");
  git(root, "switch", "-q", "main");
  await writeFile(join(root, "src/a.ts"), "export const a = 3;\n");
  await writeFile(join(root, "docs/x.ts"), SIX.replace("l6 = 6", "l6 = 60"));
  git(root, "add", "-A");
  commitUnhooked("main");
  git(root, "switch", "-q", "feat");
  sparseOut(cone);
  expect(() => git(root, "-c", "core.hooksPath=/dev/null", "merge", "-q", "--no-edit", "main")).toThrow();
  expect(existsSync(join(root, "docs/x.ts"))).toBe(false);
  await writeFile(join(root, "src/a.ts"), "export const a = 4;\n");
  git(root, "add", "src/a.ts");
  expect(await hooked("commit", "-q", "--no-edit")).toMatchObject({ status: 0 });
  expect(git(root, "show", "HEAD:docs/x.ts")).toBe(SIX.replace("l1 = 1", "l1 = 10").replace("l6 = 6", "l6 = 60"));
});

it.each(["commit", "continue"])("a cherry-pick conflict in a sparse checkout commits with git %s", async (how) => {
  await seedDocs();
  git(root, "switch", "-q", "-c", "other");
  await writeFile(join(root, "src/a.ts"), "export const a = 3;\n");
  await writeFile(join(root, "docs/x.ts"), SIX.replace("l6 = 6", "l6 = 60"));
  git(root, "add", "-A");
  commitUnhooked("other");
  git(root, "switch", "-q", "-c", "feat", "main");
  await writeFile(join(root, "src/a.ts"), "export const a = 2;\n");
  await writeFile(join(root, "docs/x.ts"), SIX.replace("l1 = 1", "l1 = 10"));
  git(root, "add", "-A");
  commitUnhooked("feat");
  sparseOut(false);
  expect(() => git(root, "-c", "core.hooksPath=/dev/null", "cherry-pick", "other")).toThrow();
  await writeFile(join(root, "src/a.ts"), "export const a = 4;\n");
  git(root, "add", "src/a.ts");
  const r = how === "commit" ? await hooked("commit", "-q", "--no-edit") : await hooked("cherry-pick", "--continue");
  expect(r).toMatchObject({ status: 0 });
});

it("a revert conflict in a sparse checkout commits", async () => {
  await seedDocs();
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, "docs/x.ts"), SIX.replace("l1 = 1", "l1 = 10"));
  git(root, "add", "-A");
  commitUnhooked("docs v2");
  await writeFile(join(root, "src/a.ts"), "export const a = 2;\n");
  await writeFile(join(root, "docs/x.ts"), SIX.replace("l1 = 1", "l1 = 10").replace("l6 = 6", "l6 = 60"));
  git(root, "add", "-A");
  commitUnhooked("to revert");
  const reverted = git(root, "rev-parse", "HEAD").trim();
  await writeFile(join(root, "src/a.ts"), "export const a = 3;\n");
  git(root, "add", "-A");
  commitUnhooked("after");
  sparseOut(false);
  expect(() => git(root, "-c", "core.hooksPath=/dev/null", "revert", "--no-edit", reverted)).toThrow();
  await writeFile(join(root, "src/a.ts"), "export const a = 4;\n");
  git(root, "add", "src/a.ts");
  expect(await hooked("commit", "-q", "--no-edit")).toMatchObject({ status: 0 });
});

it("a skip-worktree file deleted from disk does not hide a bad blob committed without the hook", async () => {
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, "src/a.ts"), "// bad comment\nexport const a = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("bad");
  git(root, "update-index", "--skip-worktree", "src/a.ts");
  await rm(join(root, "src/a.ts"));
  const r = warden(root, {}, "check", "--base", "main");
  expect(r.code).toBe(1);
  expect(r.out).toContain("src/a.ts:1");
  expect(readEvidence(PROJECT).filter((e) => e.kind === "fired" && e.file === "src/a.ts").map((e) => e.detail)).toEqual([createHash("sha256").update("// bad comment\nexport const a = 1;\n").digest("hex")]);
  expect(r.out).toContain("Next action: run git update-index --no-skip-worktree -- 'src/a.ts', then git checkout -- 'src/a.ts' to bring src/a.ts onto disk, then change the code at the lines above");
  git(root, "update-index", "--no-skip-worktree", "--", "src/a.ts");
  git(root, "checkout", "--", "src/a.ts");
  expect(readFileSync(join(root, "src/a.ts"), "utf8")).toContain("// bad comment");
  await writeFile(join(root, "src/a.ts"), "export const a = 1;\n");
  git(root, "add", "src/a.ts");
  expect(warden(root, {}, "check", "--base", "main").code).toBe(0);
});

it("a violation in a file outside the sparse set names the sparse-checkout step first, and that step works", async () => {
  await seedDocs();
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, "src/a.ts"), "export const a = 2;\n");
  git(root, "add", "-A");
  commitUnhooked("feat");
  git(root, "switch", "-q", "main");
  await writeFile(join(root, "src/a.ts"), "export const a = 3;\n");
  await writeFile(join(root, "docs/x.ts"), `// bad comment\n${SIX}`);
  git(root, "add", "-A");
  commitUnhooked("main");
  git(root, "switch", "-q", "feat");
  sparseOut(false);
  expect(() => git(root, "-c", "core.hooksPath=/dev/null", "merge", "-q", "--no-edit", "main")).toThrow();
  await writeFile(join(root, "src/a.ts"), "export const a = 4;\n");
  git(root, "add", "src/a.ts");
  const r = warden(root, {}, "check", "--base", "main");
  expect(r.code).toBe(1);
  expect(r.out).toContain("Next action: run git sparse-checkout add -- 'docs' to bring docs/x.ts onto disk, then change the code at the lines above");
  git(root, "sparse-checkout", "add", "--", "docs");
  expect(existsSync(join(root, "docs/x.ts"))).toBe(true);
  await writeFile(join(root, "docs/x.ts"), SIX);
  git(root, "add", "docs/x.ts");
  expect(warden(root, {}, "check", "--base", "main").code).toBe(0);
});

const between = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  expect(from).toBeGreaterThanOrEqual(0);
  return text.slice(from + start.length, text.indexOf(end, from + start.length));
};

const follow = (step: string): void => {
  execFileSync("sh", ["-c", step.replaceAll(", then ", " && ")], { cwd: root, stdio: "ignore" });
};

it.each([
  { dir: "docs/[id]", cone: false, step: "git sparse-checkout add -- 'docs/\\[id\\]'" },
  { dir: "docs/[id]", cone: true, step: "git sparse-checkout add --skip-checks -- 'docs/[id]'" },
  { dir: "!x", cone: false, step: "git sparse-checkout add -- '\\!x'" },
  { dir: "#x", cone: false, step: "git sparse-checkout add -- '\\#x'" },
  { dir: "x ", cone: false, step: "git sparse-checkout add -- 'x\\ '" },
  { dir: "x ", cone: true, step: "git update-index --no-skip-worktree -- 'x /k.ts', then git checkout -- 'x /k.ts'" },
])("the printed steps bring $dir onto disk and stage it (cone $cone)", async ({ dir, cone, step }) => {
  const file = `${dir}/k.ts`;
  await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, file), "export const k = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("k");
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, file), "// bad\nexport const k = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("bad");
  if (cone) git(root, "sparse-checkout", "set", "--cone", "src", ".warden");
  else git(root, "sparse-checkout", "set", "--no-cone", "/src/", "/.warden/");
  expect(existsSync(join(root, file))).toBe(false);
  await writeFile(join(root, "src/a.ts"), "export const a = 2;\n");
  git(root, "add", "src/a.ts");
  const r = warden(root, {}, "check", "--base", "main");
  expect(r.code).toBe(1);
  expect(between(r.out, "Next action: run ", ` to bring ${file} onto disk`)).toBe(step);
  follow(step);
  expect(readFileSync(join(root, file), "utf8")).toContain("// bad");
  await writeFile(join(root, file), "export const k = 1;\n");
  const unstaged = warden(root, {}, "check", "--base", "main");
  expect(unstaged.code).toBe(1);
  follow(between(unstaged.out, "Next action: run ", ", then run warden check"));
  expect(warden(root, {}, "check", "--base", "main").code).toBe(0);
});

const countingGit = async (extra = ""): Promise<{ bin: string; log: string }> => {
  const bin = join(scratch, "gitbin");
  const log = join(scratch, "git.log");
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "git"), `#!/bin/sh\necho "$*" >> '${log}'\n"${real}" "$@"\nrc=$?\n${extra}\nexit $rc\n`, { mode: 0o755 });
  return { bin, log };
};

it("judging files missing from disk runs the same number of git processes for 2 files as for 30", async () => {
  git(root, "switch", "-q", "-c", "feat");
  await mkdir(join(root, "lib"), { recursive: true });
  const files = Array.from({ length: 30 }, (_, i) => `lib/f${i}.ts`);
  for (const f of files) await writeFile(join(root, f), `export const v = ${files.indexOf(f)};\n`);
  git(root, "add", "-A");
  commitUnhooked("many");
  const { bin, log } = await countingGit();
  const hide = async (some: string[]): Promise<void> => {
    git(root, "update-index", "--skip-worktree", "--", ...some);
    for (const f of some) await rm(join(root, f));
  };
  const spawns = async (): Promise<number> => {
    await rm(log, { force: true });
    expect(warden(root, { PATH: `${bin}:${process.env.PATH}` }, "check", "--base", "main").code).toBe(0);
    return readFileSync(log, "utf8").trim().split("\n").length;
  };
  await hide(files.slice(0, 2));
  const few = await spawns();
  await hide(files.slice(2));
  expect(await spawns()).toBeLessThanOrEqual(few);
});

it.each(["SIGINT", "SIGHUP"] as const)("a check interrupted by %s removes its folder of copied blobs", async (signal) => {
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, "src/a.ts"), "export const a = 5;\n");
  git(root, "add", "-A");
  commitUnhooked("feat");
  git(root, "update-index", "--skip-worktree", "src/a.ts");
  await rm(join(root, "src/a.ts"));
  const marker = join(scratch, "copied");
  const { bin } = await countingGit(`case "$*" in *checkout-index*) touch '${marker}'; sleep 1;; esac`);
  const temp = join(scratch, "tmp");
  await mkdir(temp, { recursive: true });
  const child = spawn("node", [main, "check", "--base", "main"], { cwd: root, env: { ...process.env, WARDEN_HOME: home, HOME: userHome, CLAUDE_CONFIG_DIR: claude, PATH: `${bin}:${process.env.PATH}`, TMPDIR: temp }, stdio: "ignore" });
  const exited = new Promise<NodeJS.Signals | null>((done) => child.on("exit", (_code, signal) => done(signal)));
  await until("the blobs are copied", () => existsSync(marker));
  child.kill(signal);
  expect(await exited).toBe(signal);
  expect(readdirSync(temp).filter((f) => f.startsWith("warden-blobs-"))).toEqual([]);
});

it("a check that a passing run's stamp already covers does not refuse for that commit before the daemon rescans", async () => {
  const s = await start();
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, "src/b.ts"), "export const b = 2;\n");
  git(root, "add", "-A");
  commitUnhooked("skipped the hook");
  const skipped = git(root, "rev-parse", "HEAD").trim();
  await until("the unchecked commit is flagged", () => unchecked(s).includes(skipped));
  await s.close();
  served = undefined;
  await beat({});
  expect((await openAlerts(root)).map((d) => d.file)).toEqual([skipped]);
  expect(warden(root, { WARDEN_DAEMON: undefined }, "check", "--base", "main").code).toBe(0);
  await writeFile(join(root, "src/c.ts"), "export const c = 3;\n");
  git(root, "add", "-A");
  expect(warden(root, { WARDEN_DAEMON: undefined }, "check", "--base", "main").code).toBe(0);
});

it("a repository registered while the daemon runs is watched without waiting for the next tick", async () => {
  served = await serve(packageRoot, 0, { intervalMs: 60_000, debounceMs: 20 });
  await served.daemon.settled();
  const other = join(scratch, "late");
  await mkdir(join(other, "src"), { recursive: true });
  await writeFile(join(other, "src/a.ts"), "export const a = 1;\n");
  git(scratch, "init", "-q", "-b", "main", other);
  git(other, "add", "-A");
  git(other, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "seed");
  expect(warden(other, {}, "init").code).toBe(0);
  await until("the late repository is watched", () => served?.daemon.projects.has(other) === true);
});

it("a commit-tier check judges a skip-worktree or assume-unchanged blob, not the file on disk", async () => {
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: "// bad comment\nexport const a = 1;\n", encoding: "utf8" }).trim();
  git(root, "update-index", "--cacheinfo", `100644,${blob},src/a.ts`);
  git(root, "update-index", "--skip-worktree", "src/a.ts");
  const hidden = warden(root, {}, "check", "--base", "main");
  expect(hidden.code).toBe(1);
  expect(hidden.out).toContain("Next action: run git update-index --no-skip-worktree -- 'src/a.ts', then git update-index --no-assume-unchanged -- 'src/a.ts', then run warden check --base main.");
  git(root, "update-index", "--no-skip-worktree", "--", "src/a.ts");
  git(root, "update-index", "--assume-unchanged", "--", "src/a.ts");
  expect(warden(root, {}, "check", "--base", "main").out).toContain("--no-assume-unchanged -- 'src/a.ts'");
  git(root, "update-index", "--no-skip-worktree", "--", "src/a.ts");
  git(root, "update-index", "--no-assume-unchanged", "--", "src/a.ts");
  const shown = warden(root, {}, "check", "--base", "main");
  expect(shown.code).toBe(1);
  expect(shown.out).toContain("Next action: run git add -- 'src/a.ts'");
  git(root, "add", "--", "src/a.ts");
  expect(warden(root, {}, "check", "--base", "main").code).toBe(0);
});

const withRemote = (): string => {
  const remote = join(scratch, "pushed.git");
  git(scratch, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "remote", "add", "origin", remote);
  return remote;
};

it("a flagged commit stays flagged after it is pushed, its branch is deleted, and the remote is fetched", async () => {
  withRemote();
  const s = await start();
  git(root, "switch", "-q", "-c", "feat");
  await writeFile(join(root, "src/feat.ts"), "export const feat = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("feat");
  const feat = git(root, "rev-parse", "HEAD").trim();
  await until("the feature commit is flagged", () => unchecked(s).includes(feat));
  git(root, "push", "-q", "origin", "feat", "feat:main");
  git(root, "switch", "-q", "main");
  git(root, "branch", "-q", "-D", "feat");
  git(root, "fetch", "-q", "origin");
  await s.daemon.rescan();
  expect(unchecked(s)).toEqual([feat]);
});

it("a pushed or update-ref'd remote-tracking ref grants no exemption", async () => {
  withRemote();
  await start();
  await stop();
  await writeFile(join(root, "src/push.ts"), "export const push = 1;\n");
  git(root, "add", "-A");
  commitUnhooked("pushed at once");
  const pushed = git(root, "rev-parse", "HEAD").trim();
  git(root, "push", "-q", "origin", "main");
  const hidden = git(root, "commit-tree", await treeWith("src/hide.ts"), "-p", pushed, "-m", "hidden").trim();
  git(root, "update-ref", "refs/remotes/zz/hide", hidden);
  git(root, "update-ref", "refs/heads/main", hidden);
  git(root, "reset", "-q", "--hard");
  const s = await start();
  expect(unchecked(s).sort()).toEqual([pushed, hidden].sort());
});

it("seeds the tips of a repository discovered after the daemon started", async () => {
  const s = await start();
  const other = join(scratch, "later");
  await mkdir(join(other, "src"), { recursive: true });
  await writeFile(join(other, "src/a.ts"), "export const a = 1;\n");
  git(scratch, "init", "-q", "-b", "main", other);
  git(other, "add", "-A");
  git(other, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "seed");
  expect(warden(other, {}, "init").code).toBe(0);
  git(other, "add", "-A");
  git(other, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "warden");
  await writeFile(join(other, "src/b.ts"), "export const b = 1;\n");
  git(other, "add", "-A");
  git(other, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "after the lock, before discovery");
  await until("the later repository is watched", () => s.daemon.projects.has(other));
  await s.daemon.rescan();
  expect(unchecked(s)).toEqual([]);
});

it("every check tier fails with the alert's next action while an alert is open, and passes once it is fixed", async () => {
  const s = await start();
  git(root, "config", "core.hooksPath", "elsewhere");
  await until("the hook alert is open", () => openOf(s).some((d) => d.detail === "hook-unwired"));
  const edit = warden(root, { WARDEN_DAEMON: undefined }, "check", "--tier", "edit", "--base", "main", "src/a.ts");
  expect(edit).toMatchObject({ code: 1, err: expect.stringContaining("hook-unwired .warden/generated/hooks/pre-commit") });
  expect(edit.err).toContain("Next action: make elsewhere/pre-commit an executable script");
  expect(readEvidence(PROJECT).filter((e) => e.guardrail === "run").at(-1)).toMatchObject({ exit: 1, alert: "hook-unwired", result: "pass" });
  git(root, "config", "core.hooksPath", ".warden/generated/hooks");
  await until("the hook alert closes", () => openOf(s).length === 0);
  expect(warden(root, { WARDEN_DAEMON: undefined }, "check", "--tier", "edit", "--base", "main", "src/a.ts").code).toBe(0);
});

it("an invalid Claude settings file is not recorded as tampering", async () => {
  const s = await start();
  await mkdir(claude, { recursive: true });
  await writeFile(join(claude, "settings.json"), "{");
  await s.daemon.rescan();
  git(root, "config", "core.hooksPath", "elsewhere");
  await until("scans continue past the invalid file", () => openOf(s).some((d) => d.detail === "hook-unwired"));
  expect(tampered().map((e) => e.detail)).toEqual(["hook-unwired"]);
});

it.each([true, false])("answers requests accepted during startup (startup succeeds: %s)", async (succeeds) => {
  const listen = vi.spyOn(Server.prototype, "listen");
  const startWatching = watching.startWatching;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let bound!: (port: number) => void;
  const port = new Promise<number>((resolve) => { bound = resolve; });
  const delayed = vi.spyOn(watching, "startWatching").mockImplementationOnce(async (opts) => {
    bound(opts.port);
    await held;
    if (!succeeds) throw new Error("fixture startup failed");
    return startWatching(opts);
  });
  const startup = serve(packageRoot, 0).then((live) => {
    served = live;
  }, (error: Error) => error.message);
  try {
    const url = `http://127.0.0.1:${await port}/api/health`;
    const server = listen.mock.contexts[0];
    if (!(server instanceof Server)) throw new Error("The daemon did not bind its HTTP server");
    const accepted = once(server, "request");
    const response = fetch(url, { signal: AbortSignal.timeout(3000) });
    await accepted;
    release();
    const reply = await response;
    expect(reply.status).toBe(succeeds ? 200 : 503);
    expect(await reply.json()).toMatchObject(succeeds ? { status: "ok" } : { error: "The daemon could not start." });
    expect(await startup).toBe(succeeds ? undefined : "fixture startup failed");
  } finally {
    release();
    delayed.mockRestore();
    listen.mockRestore();
    await startup;
  }
});

it("a startup failure after the port binds exits 2 with one next action", async () => {
  await rm(join(home, "evidence"), { recursive: true, force: true });
  await writeFile(join(home, "evidence"), "not a folder");
  const r = warden(root, {}, "daemon", "--port", "0");
  expect(r.code).toBe(2);
  expect(r.err).toMatch(/^the daemon could not start: .*\. Next action: fix what that names under .*, then run warden daemon\n$/);
});

it("ends event streams and closes the port before waiting for the daemon to stop", async () => {
  const live = await start();
  const url = `http://127.0.0.1:${live.port}/api/events`;
  const stream = await fetch(url, { signal: AbortSignal.timeout(3000) });
  const stopWatching = live.daemon.stop;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  vi.spyOn(live.daemon, "stop").mockImplementationOnce(async () => {
    await held;
    await stopWatching();
  });
  const closing = live.close();
  try {
    expect(live.server.listening).toBe(false);
    expect(await stream.text()).toContain("retry:");
    await expect(fetch(url, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
  } finally {
    release();
    await closing;
    served = undefined;
  }
});

const checkWithHeartbeat = (...args: string[]): ReturnType<typeof warden> => {
  const result = warden(root, { WARDEN_DAEMON: undefined }, "check", "--base", "main", ...args);
  expect(readEvidence(PROJECT).filter((e) => e.outcome === "refused")).toEqual([]);
  return result;
};

it("a commit-tier check reports a missing or malformed heartbeat and exits 0", async () => {
  const missing = checkWithHeartbeat();
  expect(missing).toMatchObject({ code: 0, err: expect.stringContaining(`Warden's daemon is not running: ${heartbeatFile()} is missing. Next action: start the daemon: warden daemon install\n`) });
  await mkdir(join(home, "daemon"), { recursive: true });
  await writeFile(heartbeatFile(), "null");
  expect(checkWithHeartbeat()).toMatchObject({ code: 0, err: expect.stringContaining(`${heartbeatFile()} does not hold a heartbeat. Next action: start the daemon: warden daemon install\n`) });
});

it("a commit-tier check reports a stale or future heartbeat and exits 0", async () => {
  await beat({ at: new Date(Date.now() - STALE_MS - 5000).toISOString() });
  expect(checkWithHeartbeat()).toMatchObject({ code: 0, err: expect.stringMatching(/heartbeat is 3\d s old; it is stale after 30 s\. Next action: start the daemon: warden daemon install\n/) });
  await beat({ at: "2099-01-01T00:00:00Z" });
  expect(checkWithHeartbeat()).toMatchObject({ code: 0, err: expect.stringContaining("in the future, so the daemon did not write it. Next action: start the daemon") });
});

it("a commit-tier check reports a heartbeat with a dead or reserved process ID and exits 0", async () => {
  const dead = spawnSync("true").pid as number;
  await beat({ pid: dead });
  expect(checkWithHeartbeat()).toMatchObject({ code: 0, err: expect.stringContaining(`names process ${dead}, which is not a running daemon. Next action: start the daemon`) });
  await beat({ pid: 1 });
  expect(checkWithHeartbeat()).toMatchObject({ code: 0, err: expect.stringContaining("names process 1, which is not a running daemon") });
});

it("commit- and edit-tier checks exit 0 with a fresh heartbeat", async () => {
  await beat({});
  expect(checkWithHeartbeat().code).toBe(0);
  expect(checkWithHeartbeat("--tier", "edit").code).toBe(0);
});

it("heartbeatProblem accepts only a fresh, live heartbeat", async () => {
  expect(await heartbeatProblem()).toContain("Next action: start the daemon: warden daemon install");
  await beat({});
  expect(await heartbeatProblem()).toBeUndefined();
  expect(await heartbeatProblem(Date.now() + STALE_MS + 1000)).toContain("stale after 30 s");
  expect(await heartbeatProblem(Date.now() - 60_000)).toContain("in the future");
  await writeFile(heartbeatFile(), "42");
  expect(await heartbeatProblem()).toContain("does not hold a heartbeat");
});

it("WARDEN_DAEMON=off skips the gate but records it, and the daemon raises it until a gated check runs", async () => {
  expect(warden(root, { WARDEN_DAEMON: "off" }, "check", "--base", "main").code).toBe(0);
  expect(readEvidence(PROJECT).filter((e) => e.kind === "gate-off")).toEqual([expect.objectContaining({ root, tier: "commit", base: "main" })]);
  const s = await start();
  const alert = tampered().find((e) => e.detail === "gate-off");
  expect(alert?.next).toBe(`unset WARDEN_DAEMON, then run warden check --base main in ${root} with the daemon running`);
  const blocked = warden(root, { WARDEN_DAEMON: undefined }, "check", "--base", "main");
  expect(blocked).toMatchObject({ code: 1, err: expect.stringContaining(`gate-off run `) });
  await until("the gated check closes the alert", () => [...(s.daemon.projects.get(root)?.open.values() ?? [])].every((d) => d.detail !== "gate-off"));
  await until("the closed alert reaches state.json", async () => (await openAlerts(root)).length === 0);
  expect(warden(root, { WARDEN_DAEMON: "off" }, "check", "--tier", "edit", "--base", "main").code).toBe(0);
  expect(readEvidence(PROJECT).filter((e) => e.kind === "gate-off")).toHaveLength(1);
});

it("doctor notes a plugin that was never installed, with the marketplace step first, without failing", () => {
  const r = warden(root, {}, "doctor");
  expect(r.code).toBe(0);
  expect(r.out).toContain("note  Claude plugin warden@warden is not installed, so Claude Code edits are not checked; to check them, run claude plugin marketplace add RyanAmundson/warden, then claude plugin install warden@warden\n");
});

it("serves every API route from the existing readers", async () => {
  await setPlugin(true);
  expect(warden(root, {}, "check", "--base", "main", "src/a.ts").code).toBe(0);
  await start();
  const health = (await get("/api/health")) as { status: number; body: Record<string, unknown> };
  expect(health.status).toBe(200);
  expect(health.body).toMatchObject({ status: "ok", pid: process.pid, staleAfterMs: STALE_MS, projects: 1, port: served?.port });
  const projects = (await get("/api/projects")).body as { projects: { project: string; roots: string[]; lastRun: Evidence; openAlerts: number }[] };
  expect(projects.projects).toHaveLength(1);
  expect(projects.projects[0]).toMatchObject({ project: PROJECT, roots: [root], lastRun: { outcome: "ran", result: "pass", root } });
  const checks = await get("/api/project-checks?project=proj&view=checks");
  expect(checks.body).not.toHaveProperty("waiting");
  expect(checks.body).toMatchObject({ details: expect.arrayContaining([expect.objectContaining({ id: "core" })]) });
  const setup = await get("/api/project-pack-setup?project=proj&pack=core");
  expect(setup.body).toMatchObject({ id: "core", adapters: expect.any(Array) });
  const runs = (await get("/api/runs?project=proj&limit=5")).body as { runs: Evidence[] };
  expect(runs.runs.map((r) => r.trigger)).toEqual(["manual"]);
  const detail = await get(`/api/runs?project=proj&run=${runs.runs[0]?.run}`);
  expect(detail).toMatchObject({ status: 200, body: { project: PROJECT, runs: runs.runs, findings: [], steps: expect.any(Array) } });
  const failures = await get("/api/failures?project=proj");
  expect(failures).toMatchObject({ status: 200, body: { project: PROJECT, checked: true, findings: [], problems: [], alerts: [{ detail: "gate-off" }] } });
  const layers = (await get("/api/layers?project=proj")).body as { bands: { band: string; kinds: { kind: string; rules: { guardrail: string }[] }[] }[]; packs: { id: string }[] };
  expect(layers.bands.map((b) => b.band)).toEqual(["deterministic", "judgment", "prose"]);
  expect(layers.bands[0]?.kinds.flatMap((k) => k.rules).length).toBeGreaterThan(0);
  expect(layers.packs.map((p) => p.id)).toContain("core");
  const violations = (await get("/api/violations?project=proj")).body as { packs: { pack: string; baselined: number; guardrails: unknown[] }[] };
  expect(violations.packs[0]).toMatchObject({ pack: "core", baselined: 0 });
  expect(violations.packs[0]?.guardrails.length).toBeGreaterThan(0);
  const determinism = (await get("/api/determinism")).body as { projects: { project: string; counts: Record<string, number> }[] };
  expect(determinism.projects).toEqual([expect.objectContaining({ project: PROJECT, counts: { deterministic: 0, judgment: 0, prose: 0, unknown: 0 } })]);
  const tamper = (await get("/api/tamper")).body as { open: { detail: string }[]; recent: Evidence[] };
  expect(tamper.open.map((d) => d.detail)).toEqual(["gate-off"]);
  expect(await get("/api/runs")).toEqual({ status: 400, body: { error: "/api/runs needs ?project=<name>", next: "add ?project= with a name from GET /api/projects" } });
  expect(await get("/api/runs?project=nope")).toEqual({ status: 404, body: { error: "the daemon watches no project named nope", next: "pick a project name from GET /api/projects" } });
  expect((await get("/api/nope")).status).toBe(404);
});

it("serves a lightweight project directory and caps Overview at 50 compact runs total", async () => {
  const second = join(scratch, "another-project");
  git(scratch, "init", "-qb", "main", second);
  git(second, "-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-qm", "seed");
  expect(warden(second, {}, "init").code).toBe(0);
  for (const [project, checkout, offset] of [[PROJECT, root, 0], ["another-project", second, 1]] as const) {
    for (let index = 0; index < 40; index++) {
      appendEvidence(project, { at: new Date(Date.UTC(2026, 0, 1, 0, index, offset)).toISOString(), kind: "cost",
        guardrail: "run", run: `${project}-${index}`, outcome: "ran", result: "fail", root: checkout,
        failedRules: ["example"], failures: [
          { practice: "example", guardrail: "example", file: "src/a.ts", line: 1 },
          { practice: "example", guardrail: "example", file: "src/b.ts", line: 2 },
        ] });
    }
  }
  await start();

  const directory = await get("/api/projects?view=directory");
  expect(directory).toMatchObject({ status: 200, body: { projects: [{ project: "another-project" }, { project: PROJECT }] } });
  for (const entry of (directory.body as { projects: object[] }).projects) expect(entry).not.toHaveProperty("lastRun");
  expect(await get(`/api/projects?project=${PROJECT}`)).toMatchObject({
    status: 200, body: { projects: [{ project: PROJECT, lastRun: { run: `${PROJECT}-39` } }] },
  });
  const cards = await get("/api/projects?view=cards");
  expect(cards).toMatchObject({ status: 200, body: { projects: [
    { project: "another-project", lastRun: { run: "another-project-39" } },
    { project: PROJECT, lastRun: { run: `${PROJECT}-39` } },
  ] } });
  for (const entry of (cards.body as { projects: { lastRun: object }[] }).projects) expect(entry.lastRun).not.toHaveProperty("failedRules");

  const summary = await get("/api/overview");
  const { runs, tamper } = summary.body as { runs: Record<string, Evidence[]>; tamper: { open: unknown[] } };
  expect(summary.status).toBe(200);
  expect(Object.values(runs).map((group) => group.length)).toEqual([25, 25]);
  expect(runs[PROJECT]?.at(-1)?.run).toBe(`${PROJECT}-15`);
  expect(runs[PROJECT]?.[0]?.failures).toEqual([{ practice: "example", guardrail: "example", file: "src/a.ts", line: 1 }]);
  expect(runs[PROJECT]?.[0]).not.toHaveProperty("failedRules");
  expect(tamper).toEqual({ open: expect.any(Array) });
});

it("scopes Status results to one watched checkout and compares a worktree with the main checkout", async () => {
  const wt = join(scratch, "wt");
  git(root, "worktree", "add", "-q", wt, "-b", "side");
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
  appendEvidence(PROJECT, { at: at(1), kind: "cost", guardrail: "run", run: "on-main", outcome: "ran", root, ruleOutcomes: { a: { status: "pass" }, b: { status: "fail" } } });
  appendEvidence(PROJECT, { at: at(2), kind: "cost", guardrail: "run", run: "on-side", outcome: "ran", root: wt, ruleOutcomes: { a: { status: "fail" }, b: { status: "fail" } } });
  const s = await start();
  await until("the worktree is watched", () => s.daemon.projects.has(wt));
  const main = (await get(`/api/project-checks?project=${PROJECT}&view=status`)).body;
  expect(main).toMatchObject({
    checkout: root,
    results: { a: { status: "Passed", run: "on-main" }, b: { status: "Findings" } },
    checkouts: [{ root, main: true, label: "main", checked: 2, failing: ["b"] }, { root: wt, main: false, label: "side", checked: 2, failing: ["a", "b"] }],
  });
  expect(main).not.toHaveProperty("mainResults");
  const side = (await get(`/api/project-checks?project=${PROJECT}&view=status&root=${encodeURIComponent(wt)}`)).body;
  expect(side).toMatchObject({ checkout: wt, results: { a: { status: "Findings", run: "on-side" } }, mainResults: { a: { status: "Passed" } } });
});

it("reports missing pack inputs when setup opens and serves the dashboard bundle", async () => {
  const config = join(root, ".warden/config.yaml");
  const text = readFileSync(config, "utf8");
  await writeFile(config, text.replace(/^packs:\n/m, "packs:\n  - id: idempotency\n    paths: [src/a.ts]\n"));
  await start();
  const status = await get("/api/project-checks?project=proj&view=status");
  expect(status.body).not.toHaveProperty("waiting");
  expect(status.body).toMatchObject({
    details: expect.arrayContaining([expect.objectContaining({
      id: "idempotency",
      checks: expect.arrayContaining([expect.objectContaining({ id: "warden-operation-determinism" })]),
    })]),
  });
  const setup = await get("/api/project-pack-setup?project=proj&pack=idempotency");
  expect(setup.body).toMatchObject({ waiting: { "warden-operation-determinism": expect.stringContaining("idempotency") } });
  const bundle = await fetch(`http://127.0.0.1:${served?.port}/app.js`);
  expect(bundle.status).toBe(200);
  expect(bundle.headers.get("content-type")).toMatch(/^text\/javascript/);
});

it("streams tamper and evidence events over server-sent events", async () => {
  await start();
  const chunks: string[] = [];
  const req = request({ host: "127.0.0.1", port: served?.port, path: "/api/events" }, (res) => {
    expect(res.headers["content-type"]).toBe("text/event-stream");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    res.on("data", (c: Buffer) => chunks.push(c.toString("utf8")));
  });
  req.end();
  try {
    await until("the stream opens", () => chunks.join("").includes("retry:"));
    git(root, "config", "core.hooksPath", "elsewhere");
    await until("a tamper event arrives", () => chunks.join("").includes("event: tamper"));
    await until("an evidence event arrives", () => chunks.join("").includes('event: evidence\ndata: {"project":"proj"}'));
    expect(chunks.join("")).toContain('"detail":"hook-unwired"');
  } finally {
    req.destroy();
  }
});

it("install writes the launchd plist under HOME and bootstraps it; uninstall removes it", async () => {
  const bin = join(scratch, "bin");
  const calls = join(scratch, "launchctl.log");
  await mkdir(bin);
  await writeFile(join(bin, "launchctl"), `#!/bin/sh\necho "$@" >> '${calls}'\n[ "$1" = print ] && exit 113\nexit 0\n`);
  await chmod(join(bin, "launchctl"), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH ?? ""}` };
  const plist = join(userHome, "Library/LaunchAgents/warden.daemon.plist");
  expect(warden(root, env, "daemon", "install", "--port", "7555").code).toBe(0);
  const text = readFileSync(plist, "utf8");
  expect(text).toContain("<string>daemon</string>");
  expect(text).toContain("<string>7555</string>");
  expect(text).toContain(`<key>WARDEN_HOME</key><string>${home}</string>`);
  const uid = String(process.getuid?.());
  expect(readFileSync(calls, "utf8")).toBe(`print gui/${uid}/warden.daemon\nbootstrap gui/${uid} ${plist}\n`);
  expect(warden(root, env, "daemon", "uninstall").code).toBe(0);
  expect(existsSync(plist)).toBe(false);
  await writeFile(join(bin, "launchctl"), `#!/bin/sh\necho "boom" >&2\nexit 5\n`);
  const failed = warden(root, env, "daemon", "install");
  expect(failed.code).toBe(2);
  expect(failed.err).toContain(`Next action: run launchctl bootstrap gui/${uid} ${plist} and fix the error it prints`);
});

it("menubar install writes one self-contained launchd plist and uninstall removes it", async () => {
  const bin = join(scratch, "bin");
  const calls = join(scratch, "launchctl.log");
  await mkdir(bin);
  await writeFile(join(bin, "launchctl"), `#!/bin/sh\necho "$@" >> '${calls}'\n[ "$1" = print ] && exit 113\nexit 0\n`);
  await chmod(join(bin, "launchctl"), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH ?? ""}` };
  const agents = join(userHome, "Library/LaunchAgents");
  const plist = join(agents, "warden.menubar.plist");
  expect(warden(root, env, "menubar", "install", "--port", "7555").code).toBe(0);
  expect(readdirSync(agents)).toEqual(["warden.menubar.plist"]);
  const listed = /<array>(.*)<\/array>/s.exec(readFileSync(plist, "utf8"))?.[1] ?? "";
  const args = [...listed.matchAll(/<string>(.*?)<\/string>/gs)].map(([, text]) => (text as string).replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
  expect(args).toEqual(["/usr/bin/osascript", "-l", "JavaScript", "-e", readFileSync(resolve(import.meta.dirname, "../../menubar/menubar.js"), "utf8"), "7555"]);
  const uid = String(process.getuid?.());
  expect(readFileSync(calls, "utf8")).toBe(`print gui/${uid}/warden.menubar\nbootstrap gui/${uid} ${plist}\n`);
  expect(warden(root, env, "menubar", "uninstall").code).toBe(0);
  expect(readdirSync(agents)).toEqual([]);
  await writeFile(join(bin, "launchctl"), `#!/bin/sh\necho "$@" >> '${calls}'\nexit 0\n`);
  expect(warden(root, env, "menubar", "uninstall").code).toBe(0);
  expect(readFileSync(calls, "utf8").trimEnd().split("\n").at(-1)).toBe(`bootout gui/${uid}/warden.menubar`);
  const tries = join(scratch, "bootstrap-tries");
  await writeFile(join(bin, "launchctl"), `#!/bin/sh\n[ "$1" = bootstrap ] || exit 0\necho try >> '${tries}'\n[ "$(wc -l < '${tries}')" -ge 3 ] && exit 0\necho "Bootstrap failed: 5: Input/output error" >&2\nexit 5\n`);
  const replaced = warden(root, env, "menubar", "install", "--port", "7555");
  expect([replaced.code, replaced.err]).toEqual([0, ""]);
  expect(readFileSync(tries, "utf8")).toBe("try\ntry\ntry\n");
  expect(warden(root, env, "menubar", "install", "--port", "0").err).toContain("--port must be an integer from 1 to 65535");
});

it("records a change video only with the change-video pack, keeps it with the checkout's latest run of HEAD, and serves it", async () => {
  expect(warden(root, {}, "check", "--base", "main", "src/a.ts").code).toBe(0);
  const bin = join(scratch, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "agent-browser"), `#!/bin/sh
[ "$1" = --session ] && shift 2
if [ "$1" = --json ]; then
  if [ -n "$FAKE_PAGE_ERROR" ]; then echo "{\\"data\\":{\\"errors\\":[{\\"text\\":\\"$FAKE_PAGE_ERROR\\"}]}}"; else echo '{"data":{"errors":[]}}'; fi
  exit 0
fi
[ "$1 $2" = "record start" ] && printf "\${FAKE_WEBM-WEBM-0123456789}" > "$3"
[ "$1" = screenshot ] && printf 'JPEG' > "$2"
exit 0
`);
  await chmod(join(bin, "agent-browser"), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH ?? ""}` };
  const steps = join(scratch, "steps.sh");
  await writeFile(steps, `ab wait '#save'\nab screenshot "$OUT/02-replaced.jpg"\n`);
  const record = (extra: Record<string, string> = {}) => warden(root, { ...env, ...extra }, "video", "record", "--url", "http://localhost:5173/", "--steps", steps);
  const off = record();
  expect(off.code).toBe(2);
  expect(off.err).toContain("the change-video pack is not enabled in proj, so Warden records no video. Next action: add change-video under packs in .warden/config.yaml");
  expect(existsSync(join(home, "videos"))).toBe(false);
  const config = join(root, ".warden/config.yaml");
  await writeFile(config, readFileSync(config, "utf8").replace(/^packs:\n/m, "packs:\n  - id: change-video\n    paths: []\n"));
  const thrown = record({ FAKE_PAGE_ERROR: "boom" });
  expect(thrown.code).toBe(1);
  expect(thrown.err).toContain("Page errors:\nboom");
  expect(readdirSync(join(home, "videos/proj"))).toEqual([]);
  const checked = readEvidence(PROJECT).filter((e) => e.kind === "cost" && e.guardrail === "run" && e.root === root).at(-1)?.run as string;
  const head = git(root, "rev-parse", "HEAD").trim();
  const run = "r-latest";
  const fake = (id: string, at: string, from: string): Evidence => ({ at, kind: "cost", guardrail: "run", outcome: "ran", result: "pass", tier: "edit", trigger: "agent-edit", run: id, root: from, commit: head });
  appendEvidence(PROJECT, fake(run, new Date(Date.now() + 1000).toISOString(), root));
  appendEvidence(PROJECT, fake("r-other-checkout", new Date(Date.now() + 2000).toISOString(), join(scratch, "other-worktree")));
  const empty = record({ FAKE_WEBM: "" });
  expect(empty.code).toBe(1);
  expect(empty.err).toContain("The replay wrote no change.webm.");
  const first = record();
  expect(first.code, first.err).toBe(0);
  await writeFile(steps, `ab screenshot "$OUT/01-after.jpg"\n`);
  const ok = record();
  expect(ok.code, ok.err).toBe(0);
  expect(ok.out).toContain(`Recorded run ${run} of proj.`);
  expect(ok.out).toContain(join(home, "videos/proj", run, "01-after.jpg"));
  expect(readdirSync(join(home, "videos/proj"))).toEqual([run]);
  expect(checked).not.toBe(run);
  await writeFile(steps, Array.from({ length: 6 }, (_, i) => `ab screenshot "$OUT/0${i}.jpg"\n`).join(""));
  const many = record();
  expect(many.code).toBe(1);
  expect(many.err).toContain("The steps took 6 keyframes; the limit is 5.");
  await writeFile(steps, `ab screenshot "$OUT/01-after.png"\n`);
  const png = record();
  expect(png.code).toBe(1);
  expect(png.err).toContain("The steps wrote 01-after.png, which the run page cannot show.");
  expect(readdirSync(join(home, "videos/proj", run)).sort()).toEqual(["01-after.jpg", "change.webm"]);
  await writeFile(join(root, "src/b.ts"), "export const b = 2;\n");
  git(root, "add", "-A");
  commitUnhooked("later");
  const stale = record();
  expect(stale.code).toBe(2);
  expect(stale.err).toContain(`this checkout's latest run checked ${git(root, "rev-parse", "HEAD~1").trim()}, not HEAD`);

  await start();
  const existing = (await get("/api/runs?project=proj&limit=5")).body as { runs: (Evidence & { video?: unknown })[] };
  expect(existing.runs.find((r) => r.run === run)?.video).toEqual({ file: "change.webm", keyframes: ["01-after.jpg"] });
  expect(existing.runs.filter((r) => r.run !== run).every((r) => r.video === undefined)).toBe(true);
  const runs = (await get("/api/runs?project=proj&limit=5&view=list")).body as typeof existing;
  expect(runs.runs.every((r) => r.video === undefined)).toBe(true);
  const details = await get(`/api/runs?project=proj&view=receipt&run=${run}`);
  expect(details.body).toMatchObject({ streak: expect.any(Array), runs: [{ run, video: { file: "change.webm", keyframes: ["01-after.jpg"] } }] });
  const raw = (path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, unknown>; body: string }> =>
    new Promise((done, fail) => {
      request({ host: "127.0.0.1", port: served?.port, path, headers }, (res) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString("latin1")));
        res.on("end", () => done({ status: res.statusCode ?? 0, headers: res.headers, body }));
      }).on("error", fail).end();
    });
  const video = `/api/video?project=proj&run=${run}&file=`;
  expect(await raw(`${video}change.webm`)).toMatchObject({ status: 200, headers: { "content-type": "video/webm", "accept-ranges": "bytes", "content-length": "15" }, body: "WEBM-0123456789" });
  expect(await raw(`${video}change.webm`, { range: "bytes=5-8" })).toMatchObject({ status: 206, headers: { "content-range": "bytes 5-8/15" }, body: "0123" });
  expect(await raw(`${video}change.webm`, { range: "bytes=-3" })).toMatchObject({ status: 206, body: "789" });
  expect((await raw(`${video}change.webm`, { range: "bytes=99-" })).status).toBe(416);
  expect((await raw(`${video}change.webm`, { range: "bytes=8-5" })).status).toBe(200);
  expect(await raw(`${video}01-after.jpg`)).toMatchObject({ status: 200, headers: { "content-type": "image/jpeg" }, body: "JPEG" });
  expect((await raw(`${video}..%2Fsteps.webm`)).status).toBe(400);
  expect((await raw(`/api/video?project=proj&run=..&file=change.webm`)).status).toBe(400);
  expect((await raw(`${video}02-none.jpg`)).status).toBe(404);
  expect((await raw(`/api/video?project=nope&run=${run}&file=change.webm`)).status).toBe(404);
  expect((await raw(`${video}change.webm`, { host: "evil.example" })).status).toBe(403);
  await writeFile(join(home, "videos/proj", run, "long.webm"), Buffer.alloc(8 * 1024 * 1024));
  const open = (): number => readdirSync("/dev/fd").length;
  const before = open();
  for (let i = 0; i < 20; i++) {
    await new Promise<void>((done, fail) => {
      const req = request({ host: "127.0.0.1", port: served?.port, path: `${video}long.webm` }, (res) => res.once("data", () => {
        req.destroy();
        done();
      })).on("error", fail);
      req.end();
    });
  }
  await until("cancelled requests release their files", () => open() <= before + 2);
});
