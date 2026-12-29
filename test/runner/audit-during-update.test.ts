import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startWatching } from "../../src/runner/daemon.js";
import { enrollmentsDir } from "../../src/runner/enrollment-record.js";
import { evidenceFile } from "../../src/runner/evidence.js";

afterEach(() => vi.useRealTimers());

const recorded = (project: string): string[] =>
  existsSync(evidenceFile(project)) ? readFileSync(evidenceFile(project), "utf8").trim().split("\n") : [];

it("waits while an update replaces Warden's files, and reports them missing after a minute", async () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "warden-update-")));
  const root = join(scratch, "project");
  const wardenRoot = join(scratch, "warden");
  const manifest = join(wardenRoot, "package.json");
  const retired = join(scratch, "retired.json");
  const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=Warden Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
  mkdirSync(root);
  mkdirSync(wardenRoot);
  writeFileSync(manifest, JSON.stringify({ version: "1.0.0" }));
  git("init", "-qb", "main");
  git("commit", "-qm", "Start", "--allow-empty");
  const commit = git("rev-parse", "HEAD");
  const dir = join(enrollmentsDir(), "updating");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "enrollment.json"), JSON.stringify({ project: "updating", root, ref: "refs/heads/main", data: [], links: [] }));
  const done = { base: commit, commit, completed: commit, at: 1 };
  writeFileSync(join(dir, "checkpoint.json"), JSON.stringify({ head: commit, base: commit, tiers: { edit: done, boundary: done } }));
  const errors: string[] = [];
  const daemon = await startWatching({ wardenRoot, port: 0, intervalMs: 20, onError: ({ message }) => { errors.push(message); } });
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    renameSync(manifest, retired);
    await new Promise((resolve) => setTimeout(resolve, 400));
    vi.setSystemTime(start + 50_000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(recorded("updating")).toEqual([]);
    expect(daemon.auditAlerts.size).toBe(0);
    renameSync(retired, manifest);
    await new Promise((resolve) => setTimeout(resolve, 200));
    vi.setSystemTime(start + 120_000);
    renameSync(manifest, retired);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(recorded("updating")).toEqual([]);
    vi.setSystemTime(start + 200_000);
    await vi.waitFor(() => expect(recorded("updating")).toHaveLength(2));
    expect(daemon.auditAlerts.get("updating")?.next).toContain(manifest);
    renameSync(retired, manifest);
    await vi.waitFor(() => expect(daemon.auditAlerts.size).toBe(0));
  } finally {
    await daemon.stop();
    rmSync(scratch, { recursive: true, force: true });
  }
  expect(errors.filter((message) => message.includes("package.json"))).toHaveLength(1);
});
