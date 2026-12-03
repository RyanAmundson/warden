import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findWardenRoot } from "../records/load.js";
import { ruleSplits } from "../records/splits.js";
import type { Guardrail } from "../records/types.js";
import type { spawnBudgeted } from "./cmd.js";
import type { SpawnOptions } from "./sources/command-execution.js";
import type { RunContext, RunResult } from "./types.js";

function modeOf(target: string): string {
  const mode = target.split(" ").at(-1);
  if (!mode) throw new Error(`The bundled command has no check mode: ${target}`);
  return mode;
}

const commands = new Map([...ruleSplits.values()].filter((s) => ["generators", "idempotency", "proofs"].includes(s.pack))
  .flatMap((s) => Object.entries(s.replacements).map(([id, target]) => [id, { pack: s.pack, target, mode: modeOf(target) }] as const)));
const runs = new WeakMap<RunContext, Map<string, ReturnType<typeof spawnBudgeted>>>();
const batch = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./pack-batch.ts" : "./pack-batch.js", import.meta.url));

function bundled(g: Guardrail) {
  const entry = commands.get(g.id);
  return entry && entry.target === g.implementation && g.packDir === join(findWardenRoot(), "packs", entry.pack) ? entry : undefined;
}

function completedRow(row: { problem?: string; noTarget?: string }): Pick<RunResult, "status" | "problem"> {
  if (row.problem) return { status: "error", problem: row.problem };
  return row.noTarget ? { status: "not-applicable", problem: row.noTarget } : { status: "pass" };
}

export function sharedPackCommand(g: Guardrail, ctx: RunContext, options: SpawnOptions, spawn: typeof spawnBudgeted): Promise<RunResult> | undefined {
  const entry = bundled(g);
  if (!entry || !g.packDir) return;
  const modes = (ctx.selectedGuardrails ?? []).filter((other) => other.packDir === g.packDir && other.budgetMs === g.budgetMs &&
    JSON.stringify(ctx.settingsOf?.(other)) === JSON.stringify(ctx.settingsOf?.(g))).flatMap((other) => bundled(other)?.mode ?? []);
  if (modes.length < 2) return;
  const key = JSON.stringify([entry.pack, modes, options.budgetMs, options.env.WARDEN_SETTINGS]);
  const cache = runs.get(ctx) ?? new Map<string, ReturnType<typeof spawnBudgeted>>();
  runs.set(ctx, cache);
  const run = cache.get(key) ?? spawn(process.execPath, [batch, join(g.packDir, "check.js"), ...modes], false, options);
  cache.set(key, run);
  return run.then(({ killed, stdout, stderr, code, ms }) => {
    const base = { guardrail: g.id, violations: [], ms };
    if (killed) return { ...base, status: "killed", command: g.implementation };
    if (code !== 0) throw new Error(stderr.trim() || `Pack check exited with ${code}`);
    const marker = "WARDEN_PACK_RESULTS ";
    const last = stdout.trimEnd().split("\n").at(-1);
    if (!last?.startsWith(marker)) throw new Error("The pack did not return its selected check results.");
    const row = JSON.parse(last.slice(marker.length))[entry.mode];
    if (!Array.isArray(row?.findings)) throw new Error(`The pack did not return findings for ${entry.mode}.`);
    if (row.findings.length) return { ...base, status: "fail", violations: row.findings.map((message: string) => ({ guardrail: g.id, file: "", line: 0, message })) };
    return { ...base, ...completedRow(row) };
  });
}
