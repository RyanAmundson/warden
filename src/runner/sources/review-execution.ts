import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Observable } from "rxjs";
import type { Guardrail } from "../../records/types.js";
import { commitOf } from "../changed-git.js";
import type { spawnBudgeted } from "../../adapters/cmd.js";
import type { ReviewSide, ReviewVerification, RunContext, RunResult } from "../../adapters/types.js";

const sideOf = (g: Guardrail): ReviewSide => g.id === "review-candidate-tests" ? "candidate" : "base";
const runs = new WeakMap<RunContext, Promise<ReviewVerification>>();

function duration(review: ReviewVerification, side: ReviewSide): number {
  const scopes = review.scopes.filter((scope) => scope.phase.startsWith(side + "-"));
  return review.reused ? 0 : scopes.reduce((sum, scope) => sum + scope.ms, 0);
}

const detailOf = (review: ReviewVerification, side: ReviewSide): string =>
  review.checks[side]?.detail ?? review.detail ?? "The review could not verify the selected tests.";

function outcome(g: Guardrail, review: ReviewVerification): RunResult {
  const side = sideOf(g);
  const own = review.checks[side];
  const ms = duration(review, side);
  const base = { guardrail: g.id, review, ms, violations: [] };
  if (own?.outcome === "passed") return { ...base, status: "pass" };
  const detail = detailOf(review, side);
  if (own?.timedOut) return { ...base, status: "killed", recovery: detail };
  if (own?.outcome === "failed") return { ...base, status: "fail", violations: [{ guardrail: g.id, file: "", line: 0, message: detail }] };
  return { ...base, status: "error", problem: detail };
}

async function verify(g: Guardrail, ctx: RunContext, spawn: typeof spawnBudgeted, signal: AbortSignal): Promise<ReviewVerification> {
  if (g.packDir === undefined) throw new Error("The review pack directory is missing.");
  const runner = await import(pathToFileURL(join(g.packDir, "verify.js")).href);
  const head = commitOf(ctx.root, "HEAD");
  if (!head) throw new Error("The review candidate has no commit.");
  const selected = (ctx.selectedGuardrails ?? [g]).filter((rule) => rule.packDir === g.packDir && ["review-candidate-tests", "review-regression-witness"].includes(rule.id));
  return runner.verifyOrReuse({ project: ctx.root, head, base: ctx.comparisonCommit, settings: ctx.settingsOf?.(g), paths: ctx.checkPaths,
    sides: selected.map(sideOf), commandResults: true, budgetMs: g.budgetMs, spawnBudgeted: spawn, signal });
}

function start(g: Guardrail, ctx: RunContext, spawn: typeof spawnBudgeted): Promise<ReviewVerification> {
  const stop = new AbortController();
  const interrupt = (): void => stop.abort(new Error("The review was interrupted."));
  const signal = ctx.signal ? AbortSignal.any([stop.signal, ctx.signal]) : stop.signal;
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  return verify(g, ctx, spawn, signal).finally(() => {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  });
}

export function reviewExecution(g: Guardrail, ctx: RunContext, spawn: typeof spawnBudgeted): Observable<RunResult> {
  return new Observable((subscriber) => {
    const run = runs.get(ctx) ?? start(g, ctx, spawn);
    runs.set(ctx, run);
    void run.then((report) => {
      subscriber.next(outcome(g, report));
      subscriber.complete();
    }, (cause: unknown) => subscriber.error(cause));
  });
}
