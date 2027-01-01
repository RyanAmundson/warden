import { auditedCommit, type AuditTier, TIERS } from "./audit-history.js";
import type { Checkpoint, TierState } from "./enrollment-checkpoint.js";
import { checkoutGit } from "./enrollment-checkout.js";
import type { EnrolledProject } from "./enrollment-record.js";

interface Progress {
  e: EnrolledProject;
  checkpoint: Checkpoint;
  commit: string;
  signal: AbortSignal | undefined;
}

interface Kept extends Progress {
  commits: Set<string>;
}

export const isLocalBranch = (ref: string): boolean => ref.startsWith("refs/heads/");

const lastKept = async ({ e, checkpoint, commits }: Kept, tier: AuditTier): Promise<Pick<TierState, "base" | "commit" | "digest" | "findings"> | undefined> => {
  let commit = checkpoint.tiers[tier]?.completed;
  while (commit !== undefined && commit !== checkpoint.base) {
    const audited = await auditedCommit(e, commit, tier);
    if (audited === undefined || audited.base === commit) return undefined;
    if (commits.has(commit)) return { ...audited, commit };
    commit = audited.base;
  }
  return undefined;
};

const keptTier = async (kept: Kept, tier: AuditTier): Promise<TierState | undefined> => {
  const state = kept.checkpoint.tiers[tier];
  if (state === undefined || kept.commits.has(state.commit)) return state;
  const last = await lastKept(kept, tier);
  if (last === undefined) return undefined;
  const unfinished = state.unfinished?.filter((commit) => kept.commits.has(commit)) ?? [];
  return { ...last, completed: last.commit, at: state.at, ...(unfinished.length === 0 ? {} : { unfinished }) };
};

export const keptProgress = async (progress: Progress): Promise<Checkpoint | undefined> => {
  const { e, checkpoint, commit, signal } = progress;
  const newestFirst = (await checkoutGit(e.root, ["rev-list", "--topo-order", commit], signal)).split("\n");
  const commits = new Set(newestFirst);
  if (checkpoint.base === undefined || !commits.has(checkpoint.base)) return undefined;
  const tiers: Checkpoint["tiers"] = {};
  for (const tier of TIERS) {
    const state = await keptTier({ ...progress, commits }, tier);
    if (state !== undefined) tiers[tier] = state;
  }
  const { head: _replaced, first, ...rest } = checkpoint;
  const reached = new Set(Object.values(tiers).map((state) => state.commit));
  const head = newestFirst.find((candidate) => reached.has(candidate));
  return { ...rest, ...(head === undefined ? {} : { head }), ...(first === undefined || !commits.has(first) ? {} : { first }), tiers };
};
