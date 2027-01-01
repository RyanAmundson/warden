import { auditedCommit, TIERS } from "./audit-history.js";
import { checkoutGit } from "./enrollment-checkout.js";
export const isLocalBranch = (ref) => ref.startsWith("refs/heads/");
const lastKept = async ({ e, checkpoint, commits }, tier) => {
    let commit = checkpoint.tiers[tier]?.completed;
    while (commit !== undefined && commit !== checkpoint.base) {
        const audited = await auditedCommit(e, commit, tier);
        if (audited === undefined || audited.base === commit)
            return undefined;
        if (commits.has(commit))
            return { ...audited, commit };
        commit = audited.base;
    }
    return undefined;
};
const keptTier = async (kept, tier) => {
    const state = kept.checkpoint.tiers[tier];
    if (state === undefined || kept.commits.has(state.commit))
        return state;
    const last = await lastKept(kept, tier);
    return last === undefined ? undefined : { ...last, completed: last.commit, at: state.at };
};
export const keptProgress = async (progress) => {
    const { e, commit, signal } = progress;
    const { base, first, tampered } = progress.checkpoint;
    const newestFirst = (await checkoutGit(e.root, ["rev-list", "--topo-order", commit], signal)).split("\n");
    const commits = new Set(newestFirst);
    if (base === undefined || !commits.has(base))
        return undefined;
    const tiers = {};
    for (const tier of TIERS) {
        const state = await keptTier({ ...progress, commits }, tier);
        if (state !== undefined)
            tiers[tier] = state;
    }
    const reached = new Set(Object.values(tiers).map((state) => state.commit));
    const head = newestFirst.find((candidate) => reached.has(candidate));
    return { base, ...(head === undefined ? {} : { head }), ...(first === undefined || !commits.has(first) ? {} : { first }), ...(tampered === undefined ? {} : { tampered }), tiers };
};
