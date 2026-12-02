import { appendEvidence, RUN_TOTAL } from "./evidence.js";
const resolvable = (e, context) => (e.kind === "fired" || e.kind === "resolved") && e.root === context.root && e.tier === context.tier && e.policy === context.policy && e.guardrail !== undefined && e.file !== undefined;
const passingDigests = (results) => new Map(results.filter((r) => r.status === "pass" && r.overBudget !== true).map((r) => [r.guardrail, r.judgedFiles]));
const failedRuns = (previous, context) => new Set(previous.filter((e) => e.kind === "cost" && e.guardrail === RUN_TOTAL && e.root === context.root && e.tier === context.tier && e.outcome === "ran" && e.result === "fail").map((e) => e.run));
const newestPassing = (previous, passing, context) => {
    const seen = new Set();
    const found = [];
    for (let i = previous.length - 1; i >= 0; i--) {
        const entry = previous[i];
        if (entry === undefined || !resolvable(entry, context))
            continue;
        const digest = passing.get(entry.guardrail)?.get(entry.file);
        if (digest === undefined)
            continue;
        const key = `${entry.guardrail}\0${entry.file}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        found.push({ entry, digest });
    }
    return found;
};
const stillStale = (p, completed) => p.entry.kind === "fired" && p.entry.status === "fail" && p.entry.run !== undefined && completed.has(p.entry.run) && p.entry.detail !== undefined && p.entry.detail !== p.digest;
export function recordResolutions(project, previous, results, context) {
    const passing = passingDigests(results);
    const completed = failedRuns(previous, context);
    for (const p of newestPassing(previous, passing, context)) {
        if (!stillStale(p, completed))
            continue;
        const { entry } = p;
        appendEvidence(project, { ...context, kind: "resolved", guardrail: entry.guardrail, file: entry.file, status: "pass", detail: p.digest, sourceRun: entry.run, ...(entry.pack === undefined ? {} : { pack: entry.pack }) });
    }
}
