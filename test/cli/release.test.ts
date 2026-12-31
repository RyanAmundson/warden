import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const release = "0.1.46";
const metadata = ["package.json", "package-lock.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"];
const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");

function checkRelease(dir: string, version: string): void {
  for (const path of metadata) expect(JSON.parse(read(dir, path)).version, path).toBe(version);
  expect(JSON.parse(read(dir, "package-lock.json")).packages[""].version).toBe(version);
  expect(read(dir, "README.md")).toContain("RyanAmundson/warden.git#v" + version + "\n");
}

test("the published npm package runs at the advertised release and ships the review gate", () => {
  expect(JSON.parse(read(root, "package.json")).version).toBe(release);
  checkRelease(root, release);
  const dir = mkdtempSync(join(tmpdir(), "warden-packed-"));
  try {
    const archive = execFileSync("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", dir], { cwd: root, encoding: "utf8" }).trim();
    expect(archive).toBe("warden-" + release + ".tgz");
    execFileSync("tar", ["-xzf", archive], { cwd: dir });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    const pkg = join(dir, "package");
    const bin = JSON.parse(read(pkg, "package.json")).bin.warden;
    expect(execFileSync(process.execPath, [bin, "--version"], { cwd: pkg, encoding: "utf8" }).trim()).toBe(release);
    for (const file of ["packs/review/gate.js", "packs/review/verify.js", "sandbox-dist/lint.cjs", "sandbox-dist/sandbox-io.js"]) expect(read(pkg, file)).toBe(read(root, file));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function prepare(dir: string, version: string) {
  return spawnSync("sh", [join(root, "scripts/release.sh"), "--prepare", version], { cwd: dir, encoding: "utf8" });
}

test("preparation produces consistent manifests, a release test and compiled policy together", () => {
  const dir = mkdtempSync(join(tmpdir(), "warden-preparation-"));
  try {
    for (const path of [...metadata, "README.md", "test/cli/release.test.ts", ".warden", "scripts", "bin", "tsconfig.json", "allowed_signers", "trust_signers"]) {
      cpSync(join(root, path), join(dir, path), { recursive: true });
    }
    for (const path of ["dist", "node_modules", "packs"]) symlinkSync(join(root, path), join(dir, path));
    const next = "999.0.1";
    const prepared = prepare(dir, next);
    expect(prepared.status, prepared.stderr).toBe(0);
    checkRelease(dir, next);
    expect(read(dir, "test/cli/release.test.ts")).toContain('const release = "' + next + '";');
    const lock = JSON.parse(read(dir, ".warden/lock.json"));
    expect(lock.warden).toBe(next);
    expect(read(dir, ".warden/generated/hooks/pre-commit")).toContain("RyanAmundson/warden.git#v" + next);
    const plugin = join(dir, ".codex-plugin/plugin.json");
    writeFileSync(plugin, JSON.stringify({ name: "other", version: next }));
    expect(prepare(dir, "999.0.2").status).not.toBe(0);
    writeFileSync(plugin, JSON.stringify({ name: "warden", version: "0.0.1" }));
    expect(prepare(dir, "999.0.2").status).not.toBe(0);
    expect(JSON.parse(read(dir, "package.json")).version).toBe(next);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
