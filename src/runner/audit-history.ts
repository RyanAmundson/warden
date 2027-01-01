import { firstValueFrom } from "rxjs";
import { basename, join } from "node:path";
import { sha256 } from "../compiler/lock.js";
import type { Checkpoint, TierState } from "./enrollment-checkpoint.js";
import { checkoutGit } from "./enrollment-checkout.js";
import { type EnrolledProject } from "./enrollment-record.js";
import { type Evidence, wardenHome, writeAtomic } from "./evidence.js";
import { optionalRecordText } from "./sources/record-files.js";

export const TIERS = ["edit", "boundary"] as const;

export type AuditTier = (typeof TIERS)[number];

export const OVERDUE_MS = 120_000;

export const TRIES = 3;

export const receiptFile = (e: EnrolledProject, commit: string, tier: AuditTier): string =>
  join(wardenHome(), "main-audits", basename(e.dir), commit, tier + ".json");

export const archiveReceipt = (e: EnrolledProject, commit: string, tier: AuditTier, receipt: Evidence): string => {
  const text = JSON.stringify(receipt) + "\n";
  writeAtomic(receiptFile(e, commit, tier), text);
  return sha256(text);
};

interface History {
  e: EnrolledProject;
  checkpoint: Checkpoint;
  commit: string;
  signal: AbortSignal | undefined;
}

const isSettled = (state: TierState | undefined, commit: string): boolean =>
  state?.completed === commit || (state?.commit === commit && (state.failure?.ended ?? 0) >= TRIES);

const added = async ({ e, commit, signal }: History, start: string, walk: string): Promise<string[]> =>
  (await checkoutGit(e.root, ["rev-list", walk, "--reverse", start + ".." + commit], signal)).split("\n").filter(line => line !== "");

export async function nextCommit(history: History): Promise<string | undefined> {
  const { e, checkpoint, commit } = history;
  const { head } = checkpoint;
  if (head !== undefined && !TIERS.every(tier => isSettled(checkpoint.tiers[tier], head))) return head;
  const start = head ?? e.initialBase;
  if (start === undefined) return commit;
  if (start === commit) return head;
  const descendants = new Set(await added(history, start, "--ancestry-path"));
  const next = (await added(history, start, "--first-parent")).find(line => descendants.has(line));
  if (next === undefined) throw new Error(e.ref + " no longer descends from " + start + ". Next action: inspect the ref and the signed enrollment");
  return next;
}

export async function missingReceipt(e: EnrolledProject, checkpoint: Checkpoint): Promise<string | undefined> {
  for (const tier of TIERS) {
    const state = checkpoint.tiers[tier];
    if (state?.digest === undefined) continue;
    const file = receiptFile(e, state.commit, tier);
    const text = await firstValueFrom(optionalRecordText(file));
    if (text === undefined || sha256(text) !== state.digest) return "Missing or damaged main audit receipt for " + state.commit + " (" + tier + "). Restore " + file;
  }
  return undefined;
}

const cursors = new Map<string, string>();

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export interface AuditedCommit {
  base: string;
  digest: string;
  findings?: string;
}

const findingsOf = (receipt: Record<string, unknown>, tier: AuditTier): Pick<AuditedCommit, "findings"> => {
  if (receipt.result !== "fail") return {};
  const rules = Array.isArray(receipt.failedRules) ? receipt.failedRules.join(", ") : "";
  return { findings: rules || tier };
};

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const isReceiptOf = (receipt: unknown, expected: Record<string, unknown>): receipt is Record<string, unknown> & { base: string } =>
  isRecord(receipt) && typeof receipt.base === "string" && Object.entries(expected).every(([key, field]) => receipt[key] === field);

export const auditedCommit = async (e: EnrolledProject, commit: string, tier: AuditTier): Promise<AuditedCommit | undefined> => {
  const text = await firstValueFrom(optionalRecordText(receiptFile(e, commit, tier)));
  const receipt = text === undefined ? undefined : parsed(text);
  if (text === undefined || !isReceiptOf(receipt, { tier, commit, ref: e.ref, root: e.root, exit: 0, trigger: "main audit" })) return undefined;
  return { base: receipt.base, digest: sha256(text), ...findingsOf(receipt, tier) };
};

const auditedBase = async (e: EnrolledProject, commit: string, tier: AuditTier): Promise<string | undefined> =>
  (await auditedCommit(e, commit, tier))?.base;

const tierGap = async (e: EnrolledProject, checkpoint: Checkpoint, tier: AuditTier): Promise<string | undefined> => {
  const { first, base: start, tiers } = checkpoint;
  const cursor = join(e.dir, tier);
  const commit = cursors.get(cursor) ?? tiers[tier]?.completed;
  if (first === undefined || commit === undefined) return undefined;
  const base = await auditedBase(e, commit, tier);
  if (base === undefined || (commit !== first && base !== start)) cursors.set(cursor, base ?? commit);
  else cursors.delete(cursor);
  return base === undefined ? "Missing or damaged historical audit for " + commit + ". Restore " + receiptFile(e, commit, tier) : undefined;
};

export async function historicalGap(e: EnrolledProject, checkpoint: Checkpoint): Promise<string | undefined> {
  const gaps = [];
  for (const tier of TIERS) gaps.push(await tierGap(e, checkpoint, tier));
  return gaps.find(gap => gap !== undefined);
}
