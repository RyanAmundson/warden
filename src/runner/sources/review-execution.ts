import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Observable } from "rxjs";
import type { Guardrail } from "../../records/types.js";
import { commitOf } from "../changed-git.js";
import type { spawnBudgeted } from "../../adapters/cmd.js";
import type { ReviewVerification, RunContext, RunResult } from "../../adapters/types.js";

function outcome(guardrail: string, review: ReviewVerification, ms: number): RunResult {
  const base = { guardrail, review, ms, violations: [] };
  if (review.outcome === "passed") return { ...base, status: "pass" };
  const detail = review.detail ?? "The review did not verify the requested tests.";
  if (review.timedOut) return { ...base, status: "killed", recovery: `inspect the timed-out scope in the review evidence. ${detail}` };
  if (review.outcome === "failed") return { ...base, status: "fail", violations: [{ guardrail, file: "", line: 0, message: detail }] };
  return { ...base, status: "error", problem: `${detail}. Next action: correct the reported review setup problem and rerun the boundary check.` };
}

async function verify(g: Guardrail, ctx: RunContext, spawn: typeof spawnBudgeted, signal: AbortSignal): Promise<RunResult | undefined> {
  const start = performance.now();
  const settings = ctx.settingsOf?.(g);
  if (!g.packDir || !ctx.comparisonCommit || !settings?.exhaustive) return undefined;
  const runner = await import(pathToFileURL(join(g.packDir, "verify.js")).href);
  const head = commitOf(ctx.root, "HEAD");
  if (!head) throw new Error("The review candidate has no commit.");
  const options = { project: ctx.root, head, base: ctx.comparisonCommit, settings, paths: ctx.checkPaths, budgetMs: g.budgetMs, spawnBudgeted: spawn, signal };
  if (!await runner.needsExhaustive(options)) return undefined;
  const review: ReviewVerification = await runner.verifyOrReuse(options);
  return outcome(g.id, review, performance.now() - start);
}

export function reviewExecution(g: Guardrail, ctx: RunContext, spawn: typeof spawnBudgeted): Observable<RunResult | undefined> {
  return new Observable((subscriber) => {
    const stop = new AbortController();
    const interrupt = (): void => stop.abort(new Error("The review was interrupted."));
    const signal = ctx.signal ? AbortSignal.any([stop.signal, ctx.signal]) : stop.signal;
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", interrupt);
    void verify(g, ctx, spawn, signal).then((result) => {
      subscriber.next(result);
      subscriber.complete();
    }, (error: unknown) => subscriber.error(error));
    return () => {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
      stop.abort();
    };
  });
}
