import { execFileSync, spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitHookItem } from "../../src/runner/doctor.js";

const scripts = resolve(import.meta.dirname, "../../scripts");

let repo: string;
let home: string;

const git = (...args: string[]): void => {
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd: repo,
    stdio: "ignore",
  });
};

const sh = (file: string, ...args: string[]): { code: number | null; out: string; err: string } => {
  const r = spawnSync(file, args, { cwd: repo, encoding: "utf8", env: { ...process.env, WARDEN_HOME: home } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "warden-scripts-"));
  home = await mkdtemp(join(tmpdir(), "warden-scripts-home-"));
  await mkdir(join(repo, "scripts"));
  await copyFile(join(scripts, "self-check.sh"), join(repo, "scripts/self-check.sh"));
  await copyFile(join(scripts, "install-hooks.sh"), join(repo, "scripts/install-hooks.sh"));
  await writeFile(join(repo, "a.txt"), "one\n");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "seed");
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

const releaseFixture = async (): Promise<void> => {
  const bin = [
    "#!/usr/bin/env node",
    "const { readFileSync, realpathSync } = require(\"node:fs\");",
    "const { dirname, join } = require(\"node:path\");",
    "const here = dirname(realpathSync(process.argv[1]));",
    "process.stdout.write(`release ${readFileSync(join(here, \"release.txt\"), \"utf8\")}`);",
    "process.stdout.write(`pack ${readFileSync(join(here, \"packs/core/pack.yaml\"), \"utf8\")}`);",
    "process.stdout.write(`args ${process.argv.slice(2).join(\" \")}\\n`);",
    "process.stdout.write(`home ${process.env.WARDEN_HOME}\\n`);",
    "",
  ].join("\n");
  const manifest = { name: "warden", version: "0.0.0", bin: { warden: "bin.js" }, scripts: { build: "exit 1", prepare: "true", prepack: "test -f .warden-self-check" }, files: ["bin.js", "release.txt", "packs"] };
  await writeFile(join(repo, "package.json"), JSON.stringify(manifest));
  await writeFile(join(repo, "bin.js"), bin);
  await chmod(join(repo, "bin.js"), 0o755);
  await writeFile(join(repo, "release.txt"), "old\n");
  await mkdir(join(repo, "packs/core"), { recursive: true });
  await writeFile(join(repo, "packs/core/pack.yaml"), "old\n");
  git("add", "-A");
  git("commit", "-q", "-m", "release");
  git("tag", "t1");
  await writeFile(join(repo, "release.txt"), "new\n");
  await writeFile(join(repo, "packs/core/pack.yaml"), "new\n");
  git("add", "-A");
};

describe("self-check.sh", () => {
  it("refuses unstaged changes to tracked files", async () => {
    await writeFile(join(repo, "a.txt"), "two\n");
    const r = sh("scripts/self-check.sh", "v0.1.0");
    expect(r.code).toBe(1);
    expect(r.err).toContain("stage or discard unstaged changes, then commit");
  });

  it("refuses a staged change whose working copy was restored", async () => {
    await writeFile(join(repo, "a.txt"), "two\n");
    git("add", "a.txt");
    await writeFile(join(repo, "a.txt"), "one\n");
    expect(sh("scripts/self-check.sh", "v0.1.0").code).toBe(1);
  });

  it("judges with the tagged release's code over the working copy's packs, from a worktree marked as the self-check's, and names the base", async () => {
    await releaseFixture();
    const r = sh("scripts/self-check.sh", "t1");
    expect(r.code, r.err).toBe(0);
    expect(r.out).toBe(`release old\npack new\nargs check --base main --trigger git-commit\nhome ${home}\n`);
  });

  it("refuses a dist that differs from a fresh compile, stale files included, with one next action", async () => {
    await symlink(resolve(scripts, "../node_modules"), join(repo, "node_modules"));
    await writeFile(join(repo, ".gitignore"), "node_modules\n");
    await writeFile(join(repo, "tsconfig.json"), JSON.stringify({ compilerOptions: { outDir: "dist", rootDir: ".", module: "NodeNext", moduleResolution: "NodeNext", types: [] }, include: ["src"] }));
    await mkdir(join(repo, "src"));
    await writeFile(join(repo, "src/x.ts"), "export const x = 1;\n");
    execFileSync("node_modules/.bin/tsc", [], { cwd: repo });
    git("add", "-A");
    git("commit", "-q", "-m", "built");
    git("tag", "t1");
    const clean = sh("scripts/self-check.sh", "t1");
    expect(clean.err).not.toContain("differs from a fresh compile");
    await writeFile(join(repo, "dist/src/old.js"), "export const old = 1;\n");
    git("add", "-A");
    const stale = sh("scripts/self-check.sh", "t1");
    expect(stale.code).toBe(1);
    expect(stale.err).toContain("staged dist/src differs from a fresh compile of the source. Next action: run npm run build:dist, stage dist, then commit.");
  });

  it("refuses a sandbox bundle that its own build calls stale, or that is missing", async () => {
    await symlink(resolve(scripts, "../node_modules"), join(repo, "node_modules"));
    await writeFile(join(repo, ".gitignore"), "node_modules\n");
    await writeFile(join(repo, "tsconfig.json"), JSON.stringify({ compilerOptions: { outDir: "dist", rootDir: ".", module: "NodeNext", moduleResolution: "NodeNext", types: [] }, include: ["src"] }));
    await mkdir(join(repo, "src"));
    await writeFile(join(repo, "src/x.ts"), "export const x = 1;\n");
    execFileSync("node_modules/.bin/tsc", [], { cwd: repo });
    await mkdir(join(repo, "sandbox-dist"));
    await writeFile(join(repo, "sandbox-dist/lint.cjs"), "fresh");
    await writeFile(join(repo, "rolldown.config.mjs"), 'import { readFileSync } from "node:fs";\nprocess.exitCode = readFileSync("sandbox-dist/lint.cjs", "utf8") === "fresh" ? 0 : 1;\n');
    git("add", "-A");
    git("commit", "-q", "-m", "built");
    git("tag", "t1");
    expect(sh("scripts/self-check.sh", "t1").err).not.toContain("differs from a fresh");
    const refused = "a staged bundle in sandbox-dist or packs differs from a fresh build. Next action: run npm run build:dist, stage sandbox-dist and packs, then commit.";
    await writeFile(join(repo, "sandbox-dist/lint.cjs"), "stale");
    git("add", "-A");
    expect(sh("scripts/self-check.sh", "t1")).toMatchObject({ code: 1, err: expect.stringContaining(refused) });
    await rm(join(repo, "sandbox-dist"), { recursive: true });
    git("add", "-A");
    expect(sh("scripts/self-check.sh", "t1")).toMatchObject({ code: 1, err: expect.stringContaining(refused) });
  });

  it("refuses a built dist file that is not staged, and a source that does not compile, each with one next action", async () => {
    await symlink(resolve(scripts, "../node_modules"), join(repo, "node_modules"));
    await writeFile(join(repo, ".gitignore"), "node_modules\n");
    await writeFile(join(repo, "tsconfig.json"), JSON.stringify({ compilerOptions: { outDir: "dist", rootDir: ".", module: "NodeNext", moduleResolution: "NodeNext", types: [] }, include: ["src"] }));
    await mkdir(join(repo, "src"));
    await writeFile(join(repo, "src/x.ts"), "export const x = 1;\n");
    execFileSync("node_modules/.bin/tsc", [], { cwd: repo });
    git("add", "-A");
    git("commit", "-q", "-m", "built");
    git("tag", "t1");
    await writeFile(join(repo, "src/y.ts"), "export const y = 1;\n");
    git("add", "src/y.ts");
    execFileSync("node_modules/.bin/tsc", [], { cwd: repo });
    const unstaged = sh("scripts/self-check.sh", "t1");
    expect(unstaged.code).toBe(1);
    expect(unstaged.err).toContain("staged dist/src differs from a fresh compile of the source. Next action: run npm run build:dist, stage dist, then commit.");
    await writeFile(join(repo, "src/y.ts"), "export const y: number = 'a';\n");
    git("add", "src/y.ts");
    const broken = sh("scripts/self-check.sh", "t1");
    expect(broken.code).toBe(1);
    expect(broken.err).toContain("Next action: run npm run typecheck and fix the errors it names, then commit.");
  });

  it("compiles the staged source, so an untracked source file cannot enter the committed dist", async () => {
    await symlink(resolve(scripts, "../node_modules"), join(repo, "node_modules"));
    await writeFile(join(repo, ".gitignore"), "node_modules\n");
    await writeFile(join(repo, "tsconfig.json"), JSON.stringify({ compilerOptions: { outDir: "dist", rootDir: ".", module: "NodeNext", moduleResolution: "NodeNext", types: [] }, include: ["src"] }));
    await mkdir(join(repo, "src"));
    await writeFile(join(repo, "src/x.ts"), "export const x = 1;\n");
    execFileSync("node_modules/.bin/tsc", [], { cwd: repo });
    git("add", "-A");
    git("commit", "-q", "-m", "built");
    git("tag", "t1");
    await writeFile(join(repo, "src/untracked.ts"), "export const u = 1;\n");
    execFileSync("node_modules/.bin/tsc", [], { cwd: repo });
    git("add", "dist");
    const r = sh("scripts/self-check.sh", "t1");
    expect(r.code).toBe(1);
    expect(r.err).toContain("staged dist/src differs from a fresh compile of the source. Next action: run npm run build:dist, stage dist, then commit.");
  });

  it("leaves a linked worktree's staged merge in place when the hook hands it GIT_DIR and GIT_INDEX_FILE", async () => {
    await releaseFixture();
    git("commit", "-q", "-m", "next");
    git("worktree", "add", "-q", "-b", "side", join(repo, "..", `${repo.split("/").pop()}-side`), "t1");
    const side = join(repo, "..", `${repo.split("/").pop()}-side`);
    const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: side, encoding: "utf8" }).trim();
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@t", "merge", "--no-ff", "--no-commit", "main"], { cwd: side, stdio: "ignore" });
    const r = spawnSync("scripts/self-check.sh", ["t1"], { cwd: side, encoding: "utf8", env: { ...process.env, WARDEN_HOME: home, GIT_DIR: gitDir, GIT_INDEX_FILE: join(gitDir, "index") } });
    const merging = spawnSync("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: side }).status;
    const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: side, encoding: "utf8" });
    await rm(side, { recursive: true, force: true });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.split("\n")[0]).toBe("release old");
    expect(merging).toBe(0);
    expect(staged).toBe("packs/core/pack.yaml\nrelease.txt\n");
  });

  it("requires the pinned tag as an argument", () => {
    const r = sh("scripts/self-check.sh");
    expect(r.code).toBe(2);
    expect(r.err).toContain("usage");
  });
});

describe("install-hooks.sh", () => {
  beforeEach(() => {
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(home, "gitconfig"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const pin = async (): Promise<void> => {
    await writeFile(join(repo, "scripts/self-check.sh"), '#!/bin/sh\necho "ran $1"\nexit "${SELF_EXIT:-0}"\n');
    await chmod(join(repo, "scripts/self-check.sh"), 0o755);
    git("add", "-A");
    git("commit", "-q", "-m", "pin");
    git("tag", "t1");
    expect(sh("scripts/install-hooks.sh", "t1").code).toBe(0);
    await mkdir(join(repo, ".warden/generated/hooks"), { recursive: true });
    await writeFile(join(repo, ".warden/generated/hooks/pre-commit"), '#!/bin/sh\necho "warden ran"\nexit "${WARDEN_EXIT:-0}"\n');
    await chmod(join(repo, ".warden/generated/hooks/pre-commit"), 0o755);
  };

  const hook = (env: Record<string, string> = {}): { code: number | null; out: string; err: string } => {
    const r = spawnSync(".git/hooks/pre-commit", [], { cwd: repo, encoding: "utf8", env: { ...process.env, WARDEN_HOME: home, ...env } });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  it("installs a hook that runs the pinned tag's script, never the working copy's, and then Warden's commit check", async () => {
    await pin();
    await writeFile(join(repo, "scripts/self-check.sh"), "#!/bin/sh\nexit 9\n");
    git("add", "-A");
    git("commit", "-q", "-m", "tamper");
    const r = hook();
    expect(r.code).toBe(0);
    expect(r.out).toBe("ran t1\nwarden ran\n");
    expect(commitHookItem(repo).fix).toBeUndefined();
  });

  it("reports a failing pinned self-check or commit check, runs both, and lets the commit continue", async () => {
    await pin();
    expect(hook({ SELF_EXIT: "3" })).toEqual({ code: 0, out: "ran t1\nwarden ran\n", err: "Warden self-check exited 3. The commit continues.\n" });
    expect(hook({ WARDEN_EXIT: "4" })).toEqual({ code: 0, out: "ran t1\nwarden ran\n", err: "Warden's commit hook exited 4. The commit continues.\n" });
  });

  it("refuses a tag that does not exist", () => {
    expect(sh("scripts/install-hooks.sh", "nope").code).toBe(2);
  });
});
