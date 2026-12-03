import { existingLinkStatus, pathExists } from "../io/sources/paths.js";
import { wallTime } from "./sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { firstValueFrom } from "rxjs";
import { randomUUID } from "node:crypto";
import { join, relative } from "node:path";
import { canonicalJson } from "../compiler/lock.js";
import { RUN_TOTAL, appendEvidence, withInputEvidence, writeAtomic } from "./evidence.js";
import { commitAt, enrolledCheckout, checkoutGit as git, withScratch } from "./enrollment-checkout.js";
import { COMMIT, DATA, POLICY, enrollmentTampering, readEnrollment } from "./enrollment-record.js";
import { TRUST_SIGNERS } from "./trust.js";
import { auditExecution } from "./sources/audit-execution.js";
import { optionalRecordText } from "./sources/record-files.js";
import { enabledAuditPacks } from "./sources/enrollment-policy.js";
const TIERS = ["edit", "boundary"];
const RETRY_MS = 60_000;
const TRIGGER = "main audit";
const isRecord = (value) => typeof value === "object" && value !== null;
const hasCode = (cause, code) => cause instanceof Error && "code" in cause && cause.code === code;
const isCommit = (value) => typeof value === "string" && COMMIT.test(value);
const isTierState = (value) => {
    if (!isRecord(value) || !isCommit(value.base) || !isCommit(value.commit) || !Number.isFinite(value.at))
        return false;
    return value.completed === undefined || isCommit(value.completed);
};
const isTier = (value) => TIERS.some((tier) => tier === value);
const hasHead = (checkpoint) => isCommit(checkpoint.head) && isCommit(checkpoint.base) && (checkpoint.tampered === undefined || typeof checkpoint.tampered === "string");
const hasTiers = (checkpoint) => isRecord(checkpoint.tiers) && Object.entries(checkpoint.tiers).every(([tier, state]) => isTier(tier) && isTierState(state));
const isCheckpoint = (value) => {
    if (!isRecord(value))
        return false;
    return hasHead(value) && hasTiers(value);
};
const readCheckpoint = async (file) => {
    const text = await firstValueFrom(optionalRecordText(file));
    if (text === undefined)
        return { tiers: {} };
    const value = JSON.parse(text);
    if (value === null || typeof value !== "object" || !isCheckpoint(value)) {
        throw new Error(`Cannot read the enrolled audit checkpoint at ${file}. Next action: delete it so the next audit starts from the ref's current commit`);
    }
    return value;
};
const auditArgs = ({ executable, tier, snapshotBase, rule, snapshotPack }) => [
    executable, "audit", "--tier", tier, "--base", snapshotBase, "--format", "json",
    ...(rule === undefined ? [] : ["--rule", rule]), ...(snapshotPack === undefined ? [] : ["--snapshot-pack", snapshotPack]),
];
const isSummary = (entry, query) => isRecord(entry) && entry.kind === "cost" && entry.guardrail === RUN_TOTAL && entry.tier === query.tier && typeof entry.at === "string" && entry.at >= query.at;
const fallbackOf = (run, result) => ({ at: result.at, kind: "cost", guardrail: RUN_TOTAL, run: randomUUID(), tier: run.tier, outcome: "error", exit: result.exit, ms: result.ms, files: 0, ...(result.message === undefined ? {} : { next: result.message }) });
const enrolledInputs = (run, summary) => {
    const { e } = run;
    if (summary?.inputs === undefined)
        return undefined;
    const linked = e.links.filter((link) => readSnapshot(existingLinkStatus(join(run.checkout, link)))?.isSymbolicLink());
    const policyRoot = join(run.checkout, ".warden");
    return summary.inputs.map((rule) => ({
        ...rule,
        settings: rule.settings.map((setting) => {
            if (setting.source === "config")
                return { ...setting, sourcePath: join(e.dir, POLICY, "config.yaml") };
            if (setting.sourcePath.startsWith(`${policyRoot}/`)) {
                return { ...setting, sourcePath: join(e.dir, POLICY, relative(policyRoot, setting.sourcePath)) };
            }
            return setting;
        }),
        files: rule.files.map((file) => {
            const enrolled = join(e.dir, DATA, file.path);
            if (readSnapshot(pathExists(join(run.staging, file.path))))
                return { ...file, source: "signed enrollment", originPath: enrolled };
            if (linked.some((link) => file.path === link || file.path.startsWith(`${link}/`))) {
                return { ...file, source: "live link", originPath: join(e.root, file.path) };
            }
            return { ...file, source: "commit" };
        }),
    }));
};
const receiptOf = (run, result) => {
    const { e, commit, base, packs, snapshotPack } = run;
    const inputs = enrolledInputs(run, result.summary);
    return {
        ...(result.summary ?? fallbackOf(run, result)),
        ...(inputs === undefined ? {} : { inputs }),
        ...(result.exit !== 0 && result.summary?.exit !== result.exit ? { outcome: "error", exit: result.exit } : {}),
        ...(result.message === undefined ? {} : { next: result.summary?.next ?? result.message }),
        root: e.root, ref: e.ref, commit, base, packs, trigger: snapshotPack === undefined ? TRIGGER : "pack activation",
    };
};
export async function runEnrolledTier(run) {
    const { e, tier, commit, auditHome } = run;
    const { at, ms, failure, lines } = await firstValueFrom(auditExecution({ args: auditArgs(run), project: e.project, checkout: run.checkout, auditHome, signal: run.signal }));
    const summary = [...lines].reverse().find((entry) => isSummary(entry, { tier, at }));
    const outcome = { exit: failure?.exit ?? 0, message: failure?.message };
    if (summary === undefined && outcome.exit === 0) {
        outcome.exit = 2;
        outcome.message = `Warden produced no ${tier} receipt for ${commit}.`;
    }
    return receiptOf(run, { tier, at, ms, summary: summary === undefined ? undefined : withInputEvidence(e.project, summary, auditHome), ...outcome });
}
export async function checkEnrollmentPack(entry, pack, opts) {
    const { signal, wardenRoot } = opts;
    const invalid = enrollmentTampering(entry.dir, opts.signers ?? join(wardenRoot, TRUST_SIGNERS))[0];
    if (invalid !== undefined)
        throw new Error(`Invalid enrollment: ${invalid.detail} (${invalid.file}).`);
    const commit = await commitAt(entry.root, entry.ref, signal);
    return withScratch(async (scratch) => {
        const { checkout, staging, at } = await enrolledCheckout({ ...entry, links: [] }, scratch, signal);
        const snapshotBase = await at(commit, commit);
        return runEnrolledTier({
            e: entry, commit, base: commit, tier: "edit", checkout, staging, snapshotBase,
            executable: opts.executable ?? join(wardenRoot, "bin", "warden.js"),
            auditHome: join(scratch, "evidence"), packs: [pack], signal, snapshotPack: pack,
        });
    });
}
export function recordAuditFailure(e, message) {
    const at = new Date(readSnapshot(wallTime())).toISOString();
    for (const tier of TIERS) {
        const receipt = { at, kind: "cost", guardrail: RUN_TOTAL, run: randomUUID(), tier, outcome: "error", exit: 2, ms: 0, files: 0, next: message, root: e.root, ref: e.ref, trigger: TRIGGER };
        appendEvidence(e.project, receipt);
    }
}
const assertDescended = async ({ e, commit, path, checkpoint, signal }) => {
    const prior = checkpoint.head;
    if (prior === undefined || prior === commit)
        return;
    try {
        await git(e.root, ["merge-base", "--is-ancestor", prior, commit], signal);
    }
    catch (cause) {
        if (hasCode(cause, 1))
            throw new Error(`${e.ref} no longer descends from ${prior}. Next action: verify the published history, then delete ${path} to resume automatic audits`);
        throw cause;
    }
};
const isPending = (state, { commit, once, now }) => state?.completed !== commit && (once || state?.commit !== commit || now - state.at >= RETRY_MS);
const pendingTiers = (checkpoint, commit, once, now) => TIERS.filter((tier) => isPending(checkpoint.tiers[tier], { commit, once, now }));
const auditBase = async (e, commit, checkpoint, signal) => {
    if (checkpoint.base === undefined && e.initialBase !== undefined)
        await git(e.root, ["merge-base", "--is-ancestor", e.initialBase, commit], signal);
    checkpoint.head = commit;
    checkpoint.base ??= await commitAt(e.root, e.initialBase ?? `${commit}^`, signal);
    return checkpoint.base;
};
const tamperedPolicy = (e) => `the enrolled policy in ${e.dir} differs from what its owner signed. Have the owner review it and run warden enroll sign ${e.root} --ref ${e.ref} --key <their trust key> in a terminal, or restore the signed files`;
const noteTampered = (audit, found, at) => {
    const receipt = { at, kind: "tampered", file: found.file, detail: found.detail, ...(found.guardrail === undefined ? {} : { guardrail: found.guardrail }), root: audit.e.root, ref: audit.e.ref, commit: audit.commit, trigger: TRIGGER };
    appendEvidence(audit.e.project, receipt);
};
const noteSkipped = (audit, tier, at, next) => {
    const base = audit.checkpoint.tiers[tier]?.base;
    const receipt = { at, kind: "cost", guardrail: RUN_TOTAL, run: randomUUID(), tier, outcome: "tampered", exit: 0, ms: 0, files: 0, next, root: audit.e.root, ref: audit.e.ref, commit: audit.commit, ...(base === undefined ? {} : { base }), trigger: TRIGGER };
    appendEvidence(audit.e.project, receipt);
};
const markPending = (audit, pending, now) => {
    for (const tier of pending) {
        const previous = audit.checkpoint.tiers[tier];
        audit.checkpoint.tiers[tier] = { ...previous, base: previous?.completed ?? previous?.base ?? audit.base, commit: audit.commit, at: now };
    }
};
const recordTampering = (audit, pending, now) => {
    markPending(audit, pending, now);
    const text = canonicalJson([audit.commit, audit.found]);
    if (audit.checkpoint.tampered !== text) {
        const at = new Date(now).toISOString();
        for (const found of audit.found)
            noteTampered(audit, found, at);
        for (const tier of pending)
            noteSkipped(audit, tier, at, tamperedPolicy(audit.e));
        audit.checkpoint.tampered = text;
    }
    writeAtomic(audit.path, `${JSON.stringify(audit.checkpoint)}\n`);
    return false;
};
const runTier = async (job, tier) => {
    const { e, checkpoint, path, commit, base, checkout, executable, packs, signal, scratch } = job;
    const previous = checkpoint.tiers[tier];
    const state = { ...previous, base: previous?.completed ?? previous?.base ?? base, commit, at: await firstValueFrom(wallTime()) };
    checkpoint.tiers[tier] = state;
    writeAtomic(path, `${JSON.stringify(checkpoint)}\n`);
    const snapshotBase = await checkout.at(commit, state.base);
    const receipt = await runEnrolledTier({ e, commit, base: state.base, tier, checkout: checkout.checkout, staging: checkout.staging, snapshotBase, executable, auditHome: join(scratch, `evidence-${tier}`), packs, signal });
    appendEvidence(e.project, receipt);
    const done = receipt.exit === 0 && (receipt.outcome === "ran" || receipt.outcome === "empty");
    if (done) {
        state.completed = commit;
        writeAtomic(path, `${JSON.stringify(checkpoint)}\n`);
    }
    return done;
};
const auditTiers = async (job, pending, opts) => {
    const checkout = await enrolledCheckout(job.e, job.scratch, job.signal);
    const ready = { ...job, checkout, executable: opts.executable ?? join(opts.wardenRoot, "bin", "warden.js") };
    let allCompleted = true;
    for (const tier of pending)
        allCompleted = (await runTier(ready, tier)) && allCompleted;
    return allCompleted;
};
export async function auditEnrollment(enrolled, opts) {
    const { signal, once = false } = opts;
    const e = { ...readEnrollment(enrolled.dir), dir: enrolled.dir };
    const commit = await commitAt(e.root, e.ref, signal);
    const path = join(e.dir, "checkpoint.json");
    const checkpoint = await readCheckpoint(path);
    const audit = { e, commit, path, checkpoint, signal };
    await assertDescended(audit);
    const pending = pendingTiers(checkpoint, commit, once, await firstValueFrom(wallTime()));
    if (pending.length === 0)
        return true;
    const base = await auditBase(e, commit, checkpoint, signal);
    const found = enrollmentTampering(e.dir, opts.signers ?? join(opts.wardenRoot, TRUST_SIGNERS));
    if (found.length > 0)
        return recordTampering({ ...audit, base, found }, pending, await firstValueFrom(wallTime()));
    delete checkpoint.tampered;
    writeAtomic(path, `${JSON.stringify(checkpoint)}\n`);
    const packs = await firstValueFrom(enabledAuditPacks(e));
    return withScratch((scratch) => auditTiers({ ...audit, base, scratch, packs }, pending, opts));
}
