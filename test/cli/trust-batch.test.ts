import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { serve, type Served } from "../../src/cli/daemon.js";
import { openAlerts } from "../../src/runner/daemon-alerts.js";
import { readTrustFiles, signatureValid } from "../../src/runner/trust.js";

const source = resolve(import.meta.dirname, "../..");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "warden-owner-test-")));
const root = join(scratch, "project");
const pkg = join(scratch, "package");
const cli = join(pkg, "dist/src/cli/main.js");
const signers = join(pkg, "trust_signers");
const key = join(scratch, ".ssh/warden_owner");
const home = process.env.WARDEN_HOME;
let server: Served;
const ids: string[] = [];

const git = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8" }).trim();
const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });

function commit(name: string) {
  writeFileSync(join(root, "file.ts"), `export const n = ${JSON.stringify(name)};\n`);
  git("add", "-A");
  git("commit", "-qm", name);
  return git("rev-parse", "HEAD");
}

beforeAll(async () => {
  process.env.WARDEN_HOME = join(scratch, "state");
  mkdirSync(root);
  mkdirSync(join(scratch, ".ssh"));
  cpSync(join(source, "dist/src"), join(pkg, "dist/src"), { recursive: true });
  for (const path of ["package.json", "packs", "node_modules", "schema", "eslint-plugin", "dist/eslint-plugin", "dist/schema"]) {
    symlinkSync(join(source, path), join(pkg, path));
  }
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "disposable", "-f", key]);
  writeFileSync(signers, "owner " + readFileSync(key + ".pub", "utf8"));
  git("init", "-q", "-b", "main");
  commit("initial");
  run("init");
  commit("configure");
  server = await serve(pkg, 0);
  await server.daemon.settled();
  for (let i = 1; i <= 18; i++) ids.push(commit("change " + i));
  await server.daemon.rescan();
});

afterAll(async () => {
  await server?.close();
  if (home === undefined) delete process.env.WARDEN_HOME;
  else process.env.WARDEN_HOME = home;
  rmSync(scratch, { recursive: true, force: true });
});

async function terminal(confirm: string, beforeConfirm?: () => Promise<void>) {
  const args = [process.execPath, cli, "trust", "--pending"];
  if (beforeConfirm) args.push("--key", key, "--reason", "reviewed");
  const child = spawn("python3", ["-c", "import pty,sys; pty.spawn(sys.argv[1:])", ...args], { cwd: root, env: { ...process.env, HOME: scratch, SSH_ASKPASS_REQUIRE: "never" } });
  let output = "";
  let sent = false;
  let reason = false;
  let prompts = 0;
  child.stdout.on("data", async chunk => {
    output += chunk;
    if (!reason && output.includes("Reason for trusting")) {
      reason = true;
      child.stdin.write("reviewed\n");
    }
    if (!sent && output.includes("Type APPROVE")) {
      sent = true;
      await beforeConfirm?.();
      child.stdin.write(confirm + "\n");
    }
    if ((output.match(/Enter passphrase/g) ?? []).length > prompts) {
      prompts++;
      child.stdin.write("disposable\n");
    }
  });
  try {
    await once(child, "close");
    return { output, prompts };
  } finally {
    child.kill();
  }
}

it("previews exactly the flagged commits without touching the owner key", () => {
  const text = run("trust", "--pending", "--preview");
  expect(text.match(/[a-f0-9]{40}/g)?.sort()).toEqual([...ids].sort());
  expect(text).toContain("change 18");
  expect(readTrustFiles()).toHaveLength(0);
});

it("cancels an incorrect confirmation before signing", async () => {
  const result = await terminal("APPROVE 17");
  expect(result.output).toContain("cancelled");
  expect(result.prompts).toBe(0);
  expect(readTrustFiles()).toHaveLength(0);
});

it("unlocks the key once and clears 18 alerts with individually verified records", async () => {
  const result = await terminal("APPROVE 18");
  expect(result.prompts, result.output).toBe(1);
  const records = readTrustFiles().flatMap(file => file.record ?? []);
  expect(records.map(record => record.commit).sort()).toEqual([...ids].sort());
  for (const record of records) {
    expect(record.reason).toBe("reviewed");
    expect(signatureValid(signers, record)).toBe(true);
  }
  await server.daemon.rescan();
  expect((await openAlerts(root)).filter(a => a.detail === "unchecked-commit")).toEqual([]);
  expect(run("trust", "--pending", "--preview")).toContain("No unchecked commits");
});

it("refuses a stale approval if another unchecked commit appears during review", async () => {
  commit("new pending commit");
  await server.daemon.rescan();
  const count = (await openAlerts(root)).filter(a => a.detail === "unchecked-commit").length;
  const before = readTrustFiles();
  const result = await terminal("APPROVE " + count, async () => {
    commit("concurrent commit");
    await server.daemon.rescan();
  });
  expect(result.output).toContain("Pending commits changed");
  expect(result.prompts).toBe(0);
  expect(readTrustFiles()).toEqual(before);
});
