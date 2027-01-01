import { existingLinkStatus, pathExists } from "../io/sources/paths.js";
import { wallTime } from "./sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { firstValueFrom } from "rxjs";
import { randomUUID } from "node:crypto";
import { join, relative } from "node:path";
import { canonicalJson } from "../compiler/lock.js";
import { archiveReceipt, type AuditTier, nextCommit, TIERS } from "./audit-history.js";
import { auditProgram } from "./audit-release.js";
import { isLocalBranch, keptProgress } from "./audit-replaced.js";
import { type Evidence, RUN_TOTAL, appendEvidence, withInputEvidence, writeAtomic } from "./evidence.js";
import { type Checkout, commitAt, enrolledCheckout, checkoutGit as git, withScratch } from "./enrollment-checkout.js";
import { DATA, POLICY, type EnrollmentTamper, type EnrolledProject, enrollmentTampering, readEnrollment } from "./enrollment-record.js";
import { type Checkpoint, type TierState, carriedTo, failTier, failureCause, pendingTiers, readCheckpoint, startTier, tamperedPolicy } from "./enrollment-checkpoint.js";
import { TRUST_SIGNERS } from "./trust.js";
import { auditExecution } from "./sources/audit-execution.js";
import { enabledAuditPacks } from "./sources/enrollment-policy.js";

const TRIGGER = "main audit";

const MISSING_COMMIT = 128;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const hasCode = (cause: unknown, code: unknown): boolean => cause instanceof Error && "code" in cause && cause.code === code;

export interface AuditOptions {
  wardenRoot: string;
  executable?: string;
  releases?: string;
  signers?: string;
  signal?: AbortSignal;
  once?: boolean;
}

interface TierRun {
  e: EnrolledProject;
  commit: string;
  base: string;
  tier: AuditTier;
  checkout: string;
  staging: string;
  snapshotBase: string;
  executable: string;
  auditHome: string;
  packs: string[];
  signal?: AbortSignal | undefined;
  rule?: string;
  snapshotPack?: string;
}

const auditArgs = ({ executable, tier, snapshotBase, rule, snapshotPack }: TierRun): string[] => [
  executable, "audit", "--tier", tier, "--base", snapshotBase, "--format", "json",
  ...(rule === undefined ? [] : ["--rule", rule]), ...(snapshotPack === undefined ? [] : ["--snapshot-pack", snapshotPack]),
];

interface SummaryQuery {
  tier: AuditTier;
  at: string;
}

const isSummary = (entry: unknown, query: SummaryQuery): entry is Evidence =>
  isRecord(entry) && entry.kind === "cost" && entry.guardrail === RUN_TOTAL && entry.tier === query.tier && typeof entry.at === "string" && entry.at >= query.at;

interface TierResult extends SummaryQuery {
  ms: number;
  summary: Evidence | undefined;
  exit: number;
  message: string | undefined;
}

const fallbackOf = (run: TierRun, result: TierResult): Evidence =>
  ({ at: result.at, kind: "cost", guardrail: RUN_TOTAL, run: randomUUID(), tier: run.tier, outcome: "error", exit: result.exit, ms: result.ms, files: 0, ...(result.message === undefined ? {} : { next: result.message }) });

const enrolledInputs = (run: TierRun, summary: Evidence | undefined): Evidence["inputs"] => {
  const { e } = run;
  if (summary?.inputs === undefined) return undefined;
  const linked = e.links.filter((link) => readSnapshot(existingLinkStatus(join(run.checkout, link)))?.isSymbolicLink());
  const policyRoot = join(run.checkout, ".warden");
  return summary.inputs.map((rule) => ({
    ...rule,
    settings: rule.settings.map((setting) => {
      if (setting.source === "config") return { ...setting, sourcePath: join(e.dir, POLICY, "config.yaml") };
      if (setting.sourcePath.startsWith(`${policyRoot}/`)) {
        return { ...setting, sourcePath: join(e.dir, POLICY, relative(policyRoot, setting.sourcePath)) };
      }
      return setting;
    }),
    files: rule.files.map((file) => {
      const enrolled = join(e.dir, DATA, file.path);
      if (readSnapshot(pathExists(join(run.staging, file.path)))) return { ...file, source: "signed enrollment" as const, originPath: enrolled };
      if (linked.some((link) => file.path === link || file.path.startsWith(`${link}/`))) {
        return { ...file, source: "live link" as const, originPath: join(e.root, file.path) };
      }
      return { ...file, source: "commit" as const };
    }),
  }));
};

const receiptOf = (run: TierRun, result: TierResult): Evidence => {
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

export async function runEnrolledTier(run: TierRun): Promise<Evidence> {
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

export async function checkEnrollmentPack(entry: EnrolledProject, pack: string, opts: AuditOptions): Promise<Evidence> {
  const { signal, wardenRoot } = opts;
  const invalid = enrollmentTampering(entry.dir, opts.signers ?? join(wardenRoot, TRUST_SIGNERS))[0];
  if (invalid !== undefined) throw new Error(`Invalid enrollment: ${invalid.detail} (${invalid.file}).`);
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

export function recordAuditFailure(e: EnrolledProject, message: string): void {
  const at = new Date(readSnapshot(wallTime())).toISOString();
  for (const tier of TIERS) {
    const receipt: Evidence = { at, kind: "cost", guardrail: RUN_TOTAL, run: randomUUID(), tier, outcome: "error", exit: 2, ms: 0, files: 0, next: message, root: e.root, ref: e.ref, trigger: TRIGGER };
    appendEvidence(e.project, receipt);
  }
}

interface Audit {
  e: EnrolledProject;
  commit: string;
  path: string;
  checkpoint: Checkpoint;
  signal: AbortSignal | undefined;
}

const holdsHead = async ({ e, commit, checkpoint, signal }: Audit): Promise<boolean> => {
  const prior = checkpoint.head;
  if (prior === undefined || prior === commit) return true;
  try {
    await git(e.root, ["merge-base", "--is-ancestor", prior, commit], signal);
    return true;
  } catch (cause) {
    if (hasCode(cause, 1) || (isLocalBranch(e.ref) && hasCode(cause, MISSING_COMMIT))) return false;
    throw cause;
  }
};

const onCurrentHistory = async (audit: Audit): Promise<Checkpoint> => {
  const { e, path, checkpoint } = audit;
  if (await holdsHead(audit)) return checkpoint;
  const kept = isLocalBranch(e.ref) ? await keptProgress(audit) : undefined;
  if (kept === undefined) throw new Error(`${e.ref} no longer descends from ${checkpoint.head}. Next action: verify the published history, then delete ${path} to resume automatic audits`);
  writeAtomic(path, `${JSON.stringify(kept)}\n`);
  return kept;
};

const auditBase = async (e: EnrolledProject, commit: string, checkpoint: Checkpoint, signal: AbortSignal | undefined): Promise<string> => {
  if (checkpoint.base === undefined && e.initialBase !== undefined) await git(e.root, ["merge-base", "--is-ancestor", e.initialBase, commit], signal);
  checkpoint.head = commit;
  checkpoint.base ??= await commitAt(e.root, e.initialBase ?? `${commit}^`, signal);
  return checkpoint.base;
};

const noteTampered = (audit: Audit, found: EnrollmentTamper, at: string): void => {
  const receipt: Evidence = { at, kind: "tampered", file: found.file, detail: found.detail, ...(found.guardrail === undefined ? {} : { guardrail: found.guardrail }), root: audit.e.root, ref: audit.e.ref, commit: audit.commit, trigger: TRIGGER };
  appendEvidence(audit.e.project, receipt);
};

const noteSkipped = (audit: Audit, tier: AuditTier, at: string, next: string): void => {
  const base = audit.checkpoint.tiers[tier]?.base;
  const receipt: Evidence = { at, kind: "cost", guardrail: RUN_TOTAL, run: randomUUID(), tier, outcome: "tampered", exit: 0, ms: 0, files: 0, next, root: audit.e.root, ref: audit.e.ref, commit: audit.commit, ...(base === undefined ? {} : { base }), trigger: TRIGGER };
  appendEvidence(audit.e.project, receipt);
};

interface Tampering extends Audit {
  base: string;
  found: EnrollmentTamper[];
}

const markPending = (audit: Tampering, pending: AuditTier[], now: number): void => {
  for (const tier of pending) {
    const previous = audit.checkpoint.tiers[tier];
    const kept = previous?.commit === audit.commit ? previous : carriedTo(previous, audit.commit);
    audit.checkpoint.tiers[tier] = { ...kept, base: previous?.completed ?? previous?.base ?? audit.base, commit: audit.commit, at: now };
  }
};

const recordTampering = (audit: Tampering, pending: AuditTier[], now: number): false => {
  markPending(audit, pending, now);
  const text = canonicalJson([audit.commit, audit.found]);
  if (audit.checkpoint.tampered !== text) {
    const at = new Date(now).toISOString();
    for (const found of audit.found) noteTampered(audit, found, at);
    for (const tier of pending) noteSkipped(audit, tier, at, tamperedPolicy(audit.e));
    audit.checkpoint.tampered = text;
  }
  writeAtomic(audit.path, `${JSON.stringify(audit.checkpoint)}\n`);
  return false;
};

interface TierPlan extends Audit {
  base: string;
  cause: string;
  packs: string[];
  scratch: string;
}

interface TierJob extends TierPlan {
  checkout: Checkout;
  executable: string;
}

const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

const recordingFailure = async <T>(job: TierPlan, states: TierState[], run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (cause) {
    if (job.signal?.aborted !== true) for (const state of states) failTier(job, state, { message: messageOf(cause), ended: false });
    throw cause;
  }
};

const auditTier = async (job: TierJob, tier: AuditTier, state: TierState): Promise<boolean> => {
  const { e, checkpoint, path, commit, checkout, executable, packs, signal, scratch } = job;
  const snapshotBase = await checkout.at(commit, state.base);
  const receipt = await runEnrolledTier({ e, commit, base: state.base, tier, checkout: checkout.checkout, staging: checkout.staging, snapshotBase, executable, auditHome: join(scratch, `evidence-${tier}`), packs, signal });
  appendEvidence(e.project, receipt);
  const done = receipt.exit === 0 && (receipt.outcome === "ran" || receipt.outcome === "empty");
  if (done) {
    checkpoint.first ??= commit;
    state.digest = archiveReceipt(e, commit, tier, receipt);
    if (receipt.result === "fail") state.findings = receipt.failedRules?.join(", ") || tier;
    state.completed = commit;
    delete state.failure;
    delete state.unfinished;
    writeAtomic(path, `${JSON.stringify(checkpoint)}\n`);
  } else {
    failTier(job, state, { message: receipt.next ?? `the ${tier} audit ended with ${receipt.outcome}`, ended: true });
  }
  return done;
};

const runTier = async (job: TierJob, tier: AuditTier): Promise<boolean> => {
  const state = await startTier(job, tier);
  return recordingFailure(job, [state], () => auditTier(job, tier, state));
};

const readyJob = async (plan: TierPlan, pending: AuditTier[], opts: AuditOptions): Promise<TierJob> => {
  const states: TierState[] = [];
  for (const tier of pending) states.push(await startTier(plan, tier));
  return recordingFailure(plan, states, async () => {
    const executable = opts.executable ?? await auditProgram(plan.e, opts);
    return { ...plan, executable, checkout: await enrolledCheckout(plan.e, plan.scratch, plan.signal) };
  });
};

const auditTiers = async (job: TierPlan, pending: AuditTier[], opts: AuditOptions): Promise<boolean> => {
  const ready = await readyJob(job, pending, opts);
  let allCompleted = true;
  for (const tier of pending) allCompleted = (await runTier(ready, tier)) && allCompleted;
  return allCompleted;
};

const signersOf = (opts: AuditOptions): string => opts.signers ?? join(opts.wardenRoot, TRUST_SIGNERS);

const nothingPending = ({ e, path, checkpoint }: Omit<Audit, "commit">, opts: AuditOptions): true => {
  if (checkpoint.tampered !== undefined && enrollmentTampering(e.dir, signersOf(opts)).length === 0) {
    delete checkpoint.tampered;
    writeAtomic(path, `${JSON.stringify(checkpoint)}\n`);
  }
  return true;
};

export async function auditEnrollment(enrolled: EnrolledProject, opts: AuditOptions): Promise<boolean> {
  const { signal, once = false } = opts;
  const e: EnrolledProject = { ...readEnrollment(enrolled.dir), dir: enrolled.dir };
  const tip = await commitAt(e.root, e.ref, signal);
  const path = join(e.dir, "checkpoint.json");
  const checkpoint = await onCurrentHistory({ e, commit: tip, path, checkpoint: await readCheckpoint(path), signal });
  const history = { e, commit: tip, path, checkpoint, signal };
  const commit = await nextCommit(history);
  if (commit === undefined) return nothingPending(history, opts);
  const audit: Audit = { ...history, commit };
  if (commit !== tip) checkpoint.queuedAt ??= await firstValueFrom(wallTime());
  else delete checkpoint.queuedAt;
  const cause = await failureCause(e, opts.wardenRoot);
  const pending = pendingTiers(checkpoint, { commit, cause, once, now: await firstValueFrom(wallTime()) });
  if (pending.length === 0) return nothingPending(history, opts);
  const base = await auditBase(e, commit, checkpoint, signal);
  const found = enrollmentTampering(e.dir, signersOf(opts));
  if (found.length > 0) return recordTampering({ ...audit, base, found }, pending, await firstValueFrom(wallTime()));
  delete checkpoint.tampered;
  writeAtomic(path, `${JSON.stringify(checkpoint)}\n`);
  const packs = await firstValueFrom(enabledAuditPacks(e));
  return withScratch((scratch) => auditTiers({ ...audit, base, cause, scratch, packs }, pending, opts));
}
