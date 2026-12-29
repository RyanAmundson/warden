import { firstValueFrom } from "rxjs";
import { basename, join } from "node:path";
import { sha256 } from "../compiler/lock.js";
import type { Checkpoint } from "./enrollment-checkpoint.js";
import { checkoutGit } from "./enrollment-checkout.js";
import { type EnrolledProject } from "./enrollment-record.js";
import { type Evidence, wardenHome, writeAtomic } from "./evidence.js";
import { optionalRecordText } from "./sources/record-files.js";

export const TIERS = ["edit", "boundary"] as const;

export type AuditTier = (typeof TIERS)[number];

export const OVERDUE_MS = 120_000;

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

export async function nextCommit({ e, checkpoint, commit, signal }: History): Promise<string | undefined> {
  const { head } = checkpoint;
  if (head !== undefined && TIERS.some(tier => checkpoint.tiers[tier]?.completed !== head)) return head;
  const start = head ?? e.initialBase;
  if (start === undefined) return commit;
  if (start === commit) return head;
  const log = await checkoutGit(e.root, ["rev-list", "--first-parent", "--reverse", "--parents", start + ".." + commit], signal);
  const [next, parent] = log.split("\n", 1)[0]?.split(" ") ?? [];
  if (!next || parent !== start) throw new Error(e.ref + " no longer descends from " + start + " on its first-parent history. Next action: inspect the ref and the signed enrollment");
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

const matchesReceipt = (value: unknown, expected: Partial<Evidence>): boolean => {
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(expected).every(([key, field]) => Object.getOwnPropertyDescriptor(value, key)?.value === field);
};

export async function historicalGap(e: EnrolledProject, checkpoint: Checkpoint): Promise<string | undefined> {
  const { first, head } = checkpoint;
  if (first === undefined || head === undefined || head === first) return undefined;
  const cursor = cursors.get(e.dir) ?? head;
  const commit = await checkoutGit(e.root, ["rev-parse", "--verify", cursor + "^"]);
  for (const tier of TIERS) {
    const file = receiptFile(e, commit, tier);
    const text = await firstValueFrom(optionalRecordText(file));
    if (text === undefined || !matchesReceipt(JSON.parse(text), { tier, commit, ref: e.ref, root: e.root, exit: 0, trigger: "main audit" })) {
      cursors.set(e.dir, cursor);
      return "Missing or damaged historical audit for " + commit + ". Restore " + file;
    }
  }
  if (commit === first) cursors.delete(e.dir);
  else cursors.set(e.dir, commit);
  return undefined;
}
