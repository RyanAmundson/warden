import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const cli = resolve(import.meta.dirname, "../../bin/warden.js");

it("audits ignored files without Git changes in a configured output folder", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "warden-folder-contents-"));
  try {
    const root = join(scratch, "project");
    const output = join(root, "local", "reports");
    await mkdir(join(root, ".warden"), { recursive: true });
    await mkdir(output, { recursive: true });
    await writeFile(join(root, ".gitignore"), "/local/\n/.warden/\n");
    const git = (...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-qb", "main");
    git("add", ".gitignore");
    git("-c", "user.name=Warden", "-c", "user.email=warden@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Ignore local outputs");
    await writeFile(join(root, ".warden", "config.yaml"), [
      'warden: "0.1.0"',
      "project: fixture",
      "base: main",
      "mode: audit",
      "packs:",
      "  - id: folder-contents",
      "    paths: []",
      "    settings:",
      "      folders: [local/reports, missing]",
      "tierBudgetMs: {edit: 2000, commit: 10000, boundary: 120000}",
      "loopBreakerRepeats: 3",
    ].join("\n"));
    const warden = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
      cwd: root, encoding: "utf8", env: { ...process.env, WARDEN_HOME: join(scratch, "state") },
    });
    const compile = warden("compile");
    expect(compile.status, compile.stdout + compile.stderr).toBe(0);
    await writeFile(join(output, "report.html"), "<main>Report</main>");
    await writeFile(join(output, "replay.sh"), "echo replay\n");
    await writeFile(join(output, "replay.txt"), "#!/bin/sh\necho replay\n");
    await mkdir(join(root, "tools"));
    await writeFile(join(root, "tools", "generate.sh"), "#!/bin/sh\n");
    git("add", "tools/generate.sh");
    git("-c", "user.name=Warden", "-c", "user.email=warden@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Keep generator with its tool");
    expect(git("status", "--porcelain")).toBe("");
    expect(git("check-ignore", "local/reports/replay.sh")).toBe("local/reports/replay.sh\n");

    const audit = () => warden("audit", "--tier", "boundary", "--base", "main", "--rule", "warden-output-only-folders", "--format", "json");
    const dirty = audit();
    expect(dirty.status, dirty.stdout + dirty.stderr).toBe(0);
    expect(dirty.stdout, dirty.stderr).not.toBe("");
    expect(JSON.parse(dirty.stdout).failures).toEqual([expect.objectContaining({
      guardrail: "warden-output-only-folders",
      message: expect.stringContaining("local/reports/replay.sh\nlocal/reports/replay.txt"),
    })]);

    await rm(join(output, "replay.sh"));
    await rm(join(output, "replay.txt"));
    const clean = audit();
    expect(clean.status, clean.stdout + clean.stderr).toBe(0);
    expect(JSON.parse(clean.stdout).failures).toEqual([]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
