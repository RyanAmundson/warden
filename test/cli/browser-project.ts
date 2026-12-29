import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { verdictOf } from "../verdict.js";

const repo = resolve(import.meta.dirname, "../..");
export const temporary = () => realpathSync(mkdtempSync(join(tmpdir(), "warden-browser-")));

export function buildApplication(app: string) {
  for (const entry of ["node_modules", "web", "packs", "package.json", "allowed_signers", "trust_signers"]) {
    symlinkSync(join(repo, entry), join(app, entry));
  }
  cpSync(join(repo, "bin"), join(app, "bin"), { recursive: true });
  symlinkSync("warden.js", join(app, "bin/warden"));
  const tool = (name: string) => join(repo, "node_modules/.bin", name);
  execFileSync(tool("tsc"), ["--outDir", join(app, "dist")], { cwd: repo, stdio: "inherit" });
  execFileSync(tool("rolldown"), ["-c", "rolldown.web.config.mjs"], {
    cwd: repo, env: { ...process.env, WARDEN_WEB_DIST: join(app, "web-dist") },
  });
}

export function projectIn(app: string, scratch: string) {
  const root = join(scratch, "orchard");
  const home = join(scratch, "home");
  mkdirSync(home);
  mkdirSync(join(root, "src"), { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: home, WARDEN_HOME: join(home, ".warden"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    PATH: join(app, "bin") + ":" + process.env.PATH, GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
  };
  delete env.WARDEN_DAEMON;
  const options = { cwd: root, env, encoding: "utf8" as const };
  const git = (...args: string[]) => execFileSync("git", args, options).trim();
  const cli = join(app, "bin/warden.js");
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, ...args], { ...options, timeout: 30_000 });
    if (result.error) throw result.error;
    return verdictOf(args, result);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Warden browser test");
  git("config", "user.email", "browser@example.invalid");
  writeFileSync(join(root, "src/fruit.ts"), "export const fruit = 1;\n");
  git("add", "src");
  git("commit", "-qm", "Seed orchard");
  const init = run("init");
  if (init.code !== 0) throw new Error(init.err + init.out);
  writeFileSync(join(root, "src/apple.ts"), "export const apple = 1;\n");
  git("add", ".warden", "src");
  const child = spawn(process.execPath, [cli, "daemon", "--port", "0"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(child, "exit");
  let errors = "";
  child.stderr.on("data", (chunk) => { errors += String(chunk); });
  const ready = async () => {
    const lines = createInterface({ input: child.stdout });
    for await (const line of lines) {
      const url = line.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (url) {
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
  return { root, git, run, ready, close };
}

export const clean = (dir: string) => rmSync(dir, { recursive: true, force: true });
