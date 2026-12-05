import { releaseAuditSandboxes } from "../adapters/sandbox.js";
import { commitOf, cleanHead } from "../runner/changed.js";
import { auditChangeReview } from "../review/audit.js";
import { loadRecords } from "../records/load.js";
import { runAuditScope } from "./check.js";
function commitScopes(practice) {
    const executable = practice.guardrails.filter((rule) => rule.kind !== "instruction");
    const only = executable.filter((rule) => rule.runs.includes("commit") && !rule.runs.includes("edit") && !rule.runs.includes("boundary"));
    if (!only.length)
        return [];
    const ids = only.length === executable.length ? [practice.id] : only.map((rule) => rule.id);
    return ids.map((rule) => ({ tier: "commit", rule }));
}
function packScopes(pack) {
    const rules = pack.practices.flatMap((p) => p.guardrails).filter((g) => g.kind !== "instruction");
    const scopes = [];
    if (rules.some((g) => g.runs.includes("edit")))
        scopes.push({ tier: "edit", snapshotPack: pack.id });
    if (rules.some((g) => g.runs.includes("boundary") && !g.runs.includes("edit")))
        scopes.push({ tier: "boundary", snapshotPack: pack.id });
    return scopes.concat(pack.practices.flatMap(commitScopes));
}
export function gatesCheckedComparison(outcomes, head, base) {
    return ["review-candidate-tests", "review-regression-witness"].every(id => {
        const rule = outcomes[id];
        return rule?.status === "pass" && rule.comparison?.committed && rule.comparison.head === head && rule.comparison.base === base;
    });
}
export async function auditPacks(root, wardenRoot, base) {
    const set = await loadRecords(root, wardenRoot);
    const capability = set.packs.flatMap(pack => pack.capabilities).find(c => c.id === "change-review" && c.review?.adapter === "superpowers-review");
    const head = capability && commitOf(root, "HEAD");
    const clean = head !== undefined && cleanHead(root) === head;
    const checks = {};
    let gate;
    let verdict = 0;
    for (const pack of set.packs) {
        for (const scope of packScopes(pack)) {
            process.stdout.write(`${pack.id} · ${scope.tier}${"rule" in scope ? " · " + scope.rule : ""}\n`);
            try {
                const result = await runAuditScope({ root, wardenRoot, format: "text", ...scope, ...(base ? { base } : {}),
                    onAuditOutcomes: (mergeBase, outcomes, complete) => {
                        Object.assign(checks, outcomes);
                        if (!head || pack.id !== capability?.pack || scope.tier !== "boundary")
                            return;
                        const passed = gatesCheckedComparison(outcomes, head, mergeBase);
                        gate = { base: mergeBase, head, checks, ready: clean && complete && (passed || head === mergeBase) };
                    } });
                verdict = Math.max(verdict, result);
            }
            finally {
                releaseAuditSandboxes();
            }
        }
    }
    if (capability)
        await auditChangeReview(set, capability, { gate, head });
    return verdict;
}
