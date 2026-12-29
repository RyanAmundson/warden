var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Observable } from "rxjs";
import { commitOf } from "../changed-git.js";
const sideOf = (g) => g.id === "review-candidate-tests" ? "candidate" : "base";
const runs = new WeakMap();
function duration(review, side) {
    const scopes = review.scopes.filter((scope) => scope.phase.startsWith(side + "-"));
    return review.reused ? 0 : scopes.reduce((sum, scope) => sum + scope.ms, 0);
}
function outcome(g, review) {
    const side = sideOf(g);
    const own = review.checks[side];
    const ms = duration(review, side);
    const base = { guardrail: g.id, review, ms, violations: [] };
    if (own?.outcome === "passed")
        return { ...base, status: "pass" };
    const detail = own?.detail ?? review.detail ?? "The review could not verify the selected tests.";
    if (own?.outcome === "not-applicable")
        return { ...base, status: "not-applicable", problem: detail };
    if (own?.timedOut)
        return { ...base, status: "killed", recovery: detail };
    if (own?.outcome === "failed")
        return { ...base, status: "fail", violations: [{ guardrail: g.id, file: "", line: 0, message: detail }] };
    return { ...base, status: "error", problem: detail };
}
async function verify(g, ctx, spawn, signal) {
    if (g.packDir === undefined)
        throw new Error("The review pack directory is missing.");
    const runner = await import(__rewriteRelativeImportExtension(pathToFileURL(join(g.packDir, "verify.js")).href));
    const head = commitOf(ctx.root, "HEAD");
    if (!head)
        throw new Error("The review candidate has no commit.");
    const selected = (ctx.selectedGuardrails ?? [g]).filter((rule) => rule.packDir === g.packDir && ["review-candidate-tests", "review-regression-witness"].includes(rule.id));
    return runner.verifyOrReuse({ project: ctx.root, head, base: ctx.comparisonCommit, settings: ctx.settingsOf?.(g), paths: ctx.checkPaths,
        sides: selected.map(sideOf), commandResults: true, budgetMs: g.budgetMs, spawnBudgeted: spawn, signal });
}
function start(g, ctx, spawn) {
    const stop = new AbortController();
    const interrupt = () => stop.abort(new Error("The review was interrupted."));
    const signal = ctx.signal ? AbortSignal.any([stop.signal, ctx.signal]) : stop.signal;
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", interrupt);
    return verify(g, ctx, spawn, signal).finally(() => {
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", interrupt);
    });
}
export function reviewExecution(g, ctx, spawn) {
    return new Observable((subscriber) => {
        const run = runs.get(ctx) ?? start(g, ctx, spawn);
        runs.set(ctx, run);
        void run.then((report) => {
            subscriber.next(outcome(g, report));
            subscriber.complete();
        }, (cause) => subscriber.error(cause));
    });
}
