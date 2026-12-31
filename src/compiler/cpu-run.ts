import { LoadStopped } from "../adapters/module-loading.js";
import type { RunContext, RunResult } from "../adapters/types.js";
import type { Guardrail, RecordSet } from "../records/types.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { runGuardrails } from "../runner/run.js";
import { monotonicTime } from "../runner/sources/clock.js";

export const HANG_MS = 600_000;

export class DidNotFinish extends Error {
  constructor(id: string, hangMs: number) {
    super(`Guardrail ${id} did not finish within ${hangMs / 1000} seconds by the clock, so Warden stopped it.`);
  }
}

export interface ExampleTime {
  guardrail: string;
  budgetMs: number;
  cpuMs: number;
  clockMs: number;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export const waitWarning = ({ guardrail, budgetMs, cpuMs, clockMs }: ExampleTime): string | undefined =>
  clockMs > budgetMs && cpuMs <= budgetMs
    ? `Guardrail ${guardrail} took ${seconds(clockMs)} by the clock on an example, over its ${seconds(budgetMs)} budget, and ${seconds(cpuMs)} of CPU time. Either this computer is busy or the rule waits. Next action: if this repeats, find what ${guardrail} waits for.`
    : undefined;

export async function runOnCpuTime(set: RecordSet, g: Guardrail, files: string[], { ctx, hangMs = HANG_MS }: { ctx: RunContext; hangMs?: number | undefined }): Promise<{ results: RunResult[]; clockMs: number }> {
  const start = readSnapshot(monotonicTime());
  const hang = AbortSignal.timeout(hangMs);
  const signal = ctx.signal === undefined ? hang : AbortSignal.any([ctx.signal, hang]);
  try {
    const results = await runGuardrails(set, [g], files, { ...ctx, cpuTime: true, hangMs, signal });
    return { results, clockMs: readSnapshot(monotonicTime()) - start };
  } catch (cause) {
    if (cause instanceof LoadStopped) throw new DidNotFinish(g.id, cause.afterMs);
    if (hang.aborted && ctx.signal?.aborted !== true) throw new DidNotFinish(g.id, hangMs);
    throw cause;
  }
}
