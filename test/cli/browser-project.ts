import { chromium } from "playwright";
import { executed } from "./coverage-events.js";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { verdictOf } from "../verdict.js";

const repo = resolve(import.meta.dirname, "../..");
export const temporary = (parent = tmpdir()) => realpathSync(mkdtempSync(join(parent, "warden-browser-")));

export function buildApplication(app: string) {
  for (const entry of ["node_modules", "web", "packs", "package.json", "allowed_signers", "trust_signers"]) {
    symlinkSync(join(repo, entry), join(app, entry));
  }
  cpSync(join(repo, "bin"), join(app, "bin"), { recursive: true });
  symlinkSync(process.execPath, join(app, "bin/node"));
  symlinkSync("warden.js", join(app, "bin/warden"));
  const tool = (name: string) => join(repo, "node_modules/.bin", name);
  execFileSync(tool("tsc"), ["--outDir", join(app, "dist")], { cwd: repo, stdio: "inherit" });
  execFileSync(tool("rolldown"), ["-c", "rolldown.web.config.mjs"], {
    cwd: repo, env: { ...process.env, WARDEN_WEB_DIST: join(app, "web-dist") },
  });
}

export function projectIn(app: string, scratch: string, packs = "core") {
  const root = join(scratch, "orchard");
  const home = join(scratch, "home");
  mkdirSync(home);
  mkdirSync(join(root, "src"), { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: home, WARDEN_HOME: join(home, ".warden"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    PATH: join(app, "bin") + ":/usr/bin:/bin", GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
  };
  const options = { cwd: root, env, encoding: "utf8" as const };
  const git = (...args: string[]) => execFileSync("git", args, options).trim();
  const cli = join(app, "bin/warden.js");
  const input = (stdin: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, ...args], { ...options, input: stdin, timeout: 30_000 });
    if (result.error) throw result.error;
    const verdict = verdictOf(args, result);
    executed(args);
    return verdict;
  };
  const run = (...args: string[]) => input("", ...args);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Warden browser test");
  git("config", "user.email", "browser@example.invalid");
  writeFileSync(join(root, "src/fruit.ts"), "export const fruit = 1;\n");
  git("add", "src");
  git("commit", "-qm", "Seed orchard");
  if (packs.split(",").includes("change-video")) {
    mkdirSync(join(root, ".claude/skills"), { recursive: true });
    symlinkSync("../../.warden/generated/skills/change-video", join(root, ".claude/skills/change-video"));
    git("add", ".claude");
    env.AGENT_BROWSER_SOCKET_DIR = scratch;
    env.AGENT_BROWSER_EXECUTABLE_PATH = chromium.executablePath();
    env.PATH = join(app, "bin") + ":" + process.env.PATH;
  }
  if (packs.split(",").includes("review")) {
    mkdirSync(join(root, ".claude/skills"), { recursive: true });
    symlinkSync("../../.warden/generated/skills/change-review", join(root, ".claude/skills/change-review"));
    symlinkSync(join(repo, "node_modules"), join(root, "node_modules"));
    symlinkSync(realpathSync(join(process.execPath, "../npx")), join(home, "npx"));
    env.PATH = home + ":" + env.PATH;
    writeFileSync(join(root, ".gitignore"), "node_modules\n");
    writeFileSync(join(root, "requirements.md"), "Export two apples.\n");
    git("add", ".claude", ".gitignore", "requirements.md");
  }
  const init = run("init", "--packs", packs);
  if (init.code !== 0) throw new Error(init.err + init.out);
  writeFileSync(join(root, "src/apple.ts"), "export const apple = 1;\n");
  git("add", ".warden", "src");
  const daemon = ["daemon", "--port", "0"];
  const child = spawn(process.execPath, [cli, ...daemon], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(child, "exit");
  let errors = "";
  child.stderr.on("data", (chunk) => { errors += String(chunk); });
  const ready = async () => {
    const lines = createInterface({ input: child.stdout });
    for await (const line of lines) {
      const url = line.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (url) {
        executed(daemon);
        git("commit", "-qm", "Adopt Warden");
        return url;
      }
    }
    throw new Error("Daemon startup failed: " + errors);
  };
  const close = async () => {
    if (child.exitCode === null) child.kill("SIGTERM");
    const [code] = await exited;
    if (code !== 0) throw new Error("Daemon failed: " + errors);
  };
  return { root, git, run, input, ready, close };
}

export const clean = (dir: string) => rmSync(dir, { recursive: true, force: true });
