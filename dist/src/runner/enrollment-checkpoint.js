import { snapshot } from "../io/bridges/snapshot.js";
import { firstValueFrom } from "rxjs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../compiler/lock.js";
import { historicalGap, missingReceipt, OVERDUE_MS, TIERS, TRIES } from "./audit-history.js";
import { policyAction } from "./audit-release.js";
import { COMMIT, SIGNED } from "./enrollment-record.js";
import { writeAtomic } from "./evidence.js";
import { wallTime } from "./sources/clock.js";
import { optionalRecordText } from "./sources/record-files.js";
import { runningVersion } from "./sources/watch-targets.js";
const RETRY_MS = 60_000;
const LONGEST_RETRY_MS = 86_400_000;
const isRecord = (value) => typeof value === "object" && value !== null;
const isCommit = (value) => typeof value === "string" && COMMIT.test(value);
const isCount = (value) => value === undefined || (Number.isInteger(value) && Number(value) >= 0);
const isCommits = (value) => value === undefined || (Array.isArray(value) && value.every(isCommit));
const isFailure = (value) => isRecord(value) && isCount(value.ended) && typeof value.cause === "string" && Number.isInteger(value.count) && Number(value.count) > 0 && typeof value.next === "string";
const optionalString = (value) => value === undefined || typeof value === "string";
const hasProgress = (value) => optionalString(value.findings) && optionalString(value.digest) && isCommits(value.unfinished) && (value.completed === undefined || isCommit(value.completed));
const isTierState = (value) => {
    if (!isRecord(value) || !isCommit(value.base) || !isCommit(value.commit) || !Number.isFinite(value.at))
        return false;
    return hasProgress(value) && (value.failure === undefined || isFailure(value.failure));
};
const isTier = (value) => TIERS.some((tier) => tier === value);
const hasHead = (checkpoint) => (checkpoint.head === undefined || isCommit(checkpoint.head)) && isCommit(checkpoint.base) && (checkpoint.tampered === undefined || typeof checkpoint.tampered === "string");
const hasTiers = (checkpoint) => isRecord(checkpoint.tiers) && Object.entries(checkpoint.tiers).every(([tier, state]) => isTier(tier) && isTierState(state));
const isCheckpoint = (value) => {
    if (!isRecord(value))
        return false;
    return (value.first === undefined || isCommit(value.first)) && hasHead(value) && hasTiers(value) && (value.queuedAt === undefined || Number.isFinite(value.queuedAt));
};
export const readCheckpoint = async (file) => {
    const text = await firstValueFrom(optionalRecordText(file));
    if (text === undefined)
        return { tiers: {} };
    const value = JSON.parse(text);
    if (value === null || typeof value !== "object" || !isCheckpoint(value)) {
        throw new Error(`Cannot read the enrolled audit checkpoint at ${file}. Next action: delete it so the next audit starts from the ref's current commit`);
    }
    return value;
};
const retryDelay = (failures) => Math.min(RETRY_MS * 2 ** (failures - 1), LONGEST_RETRY_MS);
const isPending = (state, { commit, cause, once, now }) => {
    if (state?.completed === commit)
        return false;
    if (once || state?.commit !== commit || state.failure === undefined)
        return true;
    if (state.failure.cause !== cause)
        return true;
    return now - state.at >= retryDelay(state.failure.count);
};
export const pendingTiers = (checkpoint, attempt) => TIERS.filter((tier) => isPending(checkpoint.tiers[tier], attempt));
export const failureCause = async (e, wardenRoot) => sha256(canonicalJson([await firstValueFrom(optionalRecordText(join(e.dir, SIGNED))) ?? "", String(await firstValueFrom(runningVersion(wardenRoot)))]));
export const tamperedPolicy = (e) => `the enrolled policy in ${e.dir} differs from what its owner signed. Have the owner review it and run warden enroll sign ${e.root} --ref ${e.ref} --key <their trust key> in a terminal, or restore the signed files`;
const NEXT = "Next action: ";
export const failedAuditAction = (e, message) => {
    const at = message.indexOf(NEXT);
    const action = at === -1 ? message : message.slice(at + NEXT.length);
    if (action.startsWith("run warden compile"))
        return policyAction(e);
    if (at === -1)
        return `fix what the audit reported, and the daemon audits again: ${message}`;
    return `${action}. The audit reported: ${message.slice(0, at).trim()}`;
};
const tierAlert = ({ head, tiers }, tier) => {
    const state = tiers[tier];
    if (head === undefined)
        return undefined;
    if (state?.completed !== head)
        return state?.failure?.next ?? "Missing " + tier + " audit for " + head + ". Check the daemon retry";
    if (state.findings === undefined)
        return undefined;
    return "Review " + tier + " audit findings for " + state.commit + " in " + state.findings;
};
const unfinishedAlert = ({ tiers }, tier) => {
    const commits = tiers[tier]?.unfinished;
    if (commits === undefined)
        return undefined;
    return `The ${tier} audit of ${commits.join(", ")} did not finish in ${TRIES} tries. See the project's runs for the reason. The next ${tier} audit that finishes also checks those changes`;
};
export async function failedAudit(e) {
    const checkpoint = await readCheckpoint(join(e.dir, "checkpoint.json"));
    const { tampered, queuedAt } = checkpoint;
    if (tampered !== undefined)
        return tamperedPolicy(e);
    const alerts = new Set(TIERS.flatMap(tier => [tierAlert(checkpoint, tier), unfinishedAlert(checkpoint, tier)]).filter(alert => alert !== undefined));
    const missing = await missingReceipt(e, checkpoint) ?? await historicalGap(e, checkpoint);
    if (missing !== undefined)
        alerts.add(missing);
    if (queuedAt !== undefined && await firstValueFrom(wallTime()) - queuedAt >= OVERDUE_MS)
        alerts.add("Main audit overdue at " + checkpoint.head + ". Inspect the audit queue and daemon logs");
    return alerts.size === 0 ? undefined : [...alerts].join(". ");
}
const repeatedFailure = (previous, commit, cause) => {
    const failure = previous?.failure;
    return failure === undefined || previous?.commit !== commit || failure.cause !== cause ? {} : { failure };
};
export const carriedTo = (previous, commit) => {
    if (previous === undefined)
        return {};
    const { completed, unfinished = [] } = previous;
    const passed = previous.commit === commit || completed === previous.commit ? unfinished : [...unfinished, previous.commit];
    return { ...(completed === undefined ? {} : { completed }), ...(passed.length === 0 ? {} : { unfinished: passed }) };
};
const save = ({ path, checkpoint }) => writeAtomic(path, `${JSON.stringify(checkpoint)}\n`);
export const startTier = async (attempt, tier) => {
    const { checkpoint, commit, cause } = attempt;
    const previous = checkpoint.tiers[tier];
    const state = {
        ...carriedTo(previous, commit),
        base: previous?.completed ?? previous?.base ?? attempt.base, commit, at: await firstValueFrom(wallTime()), ...repeatedFailure(previous, commit, cause),
    };
    checkpoint.tiers[tier] = state;
    save(attempt);
    return state;
};
export const failTier = (attempt, state, { message, ended }) => {
    const { count = 0, ended: before = 0 } = state.failure ?? {};
    state.at = snapshot(wallTime());
    state.failure = { cause: attempt.cause, count: count + 1, ended: before + Number(ended), next: failedAuditAction(attempt.e, message) };
    save(attempt);
};
