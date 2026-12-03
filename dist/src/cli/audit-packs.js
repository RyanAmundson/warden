import { releaseAuditSandboxes } from "../adapters/sandbox.js";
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
export async function auditPacks(root, wardenRoot, base) {
    const set = await loadRecords(root, wardenRoot);
    let verdict = 0;
    for (const pack of set.packs) {
        for (const scope of packScopes(pack)) {
            process.stdout.write(`${pack.id} · ${scope.tier}${"rule" in scope ? " · " + scope.rule : ""}\n`);
            try {
                const result = await runAuditScope({ root, wardenRoot, format: "text", ...scope, ...(base === undefined ? {} : { base }) });
                verdict = Math.max(verdict, result);
            }
            finally {
                releaseAuditSandboxes();
            }
        }
    }
    return verdict;
}
