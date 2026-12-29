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
import { spawnBudgeted } from "../adapters/cmd.js";
import { bundledTools, canonicalJson, readLock } from "../compiler/lock.js";
import { loadRecords } from "../records/load.js";
import { commitOf } from "../runner/changed-git.js";
import { findTampering } from "../runner/tamper.js";
import { verifyCheckBase } from "./base.js";
export async function runReviewVerify(root, wardenRoot, requestedBase) {
    const stop = new AbortController();
    const interrupt = () => stop.abort(new Error("the review was interrupted"));
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", interrupt);
    let base;
    let head;
    try {
        head = commitOf(root, "HEAD");
        if (head === undefined)
            throw new Error("the candidate has no commit");
        const set = await loadRecords(root, wardenRoot);
        const comparison = verifyCheckBase(root, requestedBase, set.config.base, "review");
        base = comparison.commit;
        const pack = set.packs.find((p) => p.id === "review" && p.file === join(wardenRoot, "packs/review/pack.yaml"));
        const rule = pack?.practices.flatMap((practice) => practice.guardrails).find((g) => g.id === "review-candidate-tests");
        if (rule === undefined)
            throw new Error("enable the bundled review pack to verify a change");
        const drift = await findTampering(set, wardenRoot, comparison, { staged: false });
        if (drift.length)
            throw new Error(`the review policy could not be verified (${drift[0]?.detail})`);
        if (canonicalJson(readLock(root).tools) !== canonicalJson(bundledTools()))
            throw new Error("the installed tools differ from the policy lock");
        const settings = set.config.packs.find((p) => p.id === "review")?.settings;
        const { verifyAndRecord } = await import(__rewriteRelativeImportExtension(pathToFileURL(join(wardenRoot, "packs/review/verify.js")).href));
        const report = await verifyAndRecord({ project: root, base, head, settings, budgetMs: rule.budgetMs, spawnBudgeted, signal: stop.signal });
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    }
    catch (cause) {
        const detail = cause instanceof Error ? cause.message : String(cause);
        process.stdout.write(`${JSON.stringify({ outcome: "incomplete", base, head, detail }, null, 2)}\n`);
    }
    finally {
        process.off("SIGTERM", interrupt);
        process.off("SIGINT", interrupt);
    }
}
