import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { canonicalJson } from "../compiler/lock.js";
import { parseConfig } from "../records/load.js";
import { type Evidence, RUN_TOTAL, appendEvidence, writeAtomic } from "./evidence.js";
import { type Checkout, commitAt, enrolledCheckout, checkoutGit as git, gitEnv, withScratch } from "./enrollment-checkout.js";
import { COMMIT, POLICY, type EnrollmentTamper, type EnrolledProject, enrollmentTampering, readEnrollment } from "./enrollment-record.js";
import { TRUST_SIGNERS } from "./trust.js";

const exec = promisify(execFile);

const TIERS = ["edit", "boundary"] as const;

type AuditTier = (typeof TIERS)[number];

const RETRY_MS = 60_000;

const TRIGGER = "main audit";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const hasCode = (cause: unknown, code: unknown): boolean => cause instanceof Error && "code" in cause && cause.code === code;

interface TierState {
  base: string;
  commit: string;
  at: number;
  completed?: string;
}

interface Checkpoint {
  head?: string;
  base?: string;
  tampered?: string;
  tiers: Partial<Record<AuditTier, TierState>>;
}

const isCommit = (value: unknown): value is string => typeof value === "string" && COMMIT.test(value);

const isTierState = (value: unknown): value is TierState => {
  if (!isRecord(value) || !isCommit(value.base) || !isCommit(value.commit) || !Number.isFinite(value.at)) return false;
  return value.completed === undefined || isCommit(value.completed);
};

const isTier = (value: string): value is AuditTier => TIERS.some((tier) => tier === value);

const hasHead = (checkpoint: Record<string, unknown>): boolean =>
  isCommit(checkpoint.head) && isCommit(checkpoint.base) && (checkpoint.tampered === undefined || typeof checkpoint.tampered === "string");

const hasTiers = (checkpoint: Record<string, unknown>): boolean =>
  isRecord(checkpoint.tiers) && Object.entries(checkpoint.tiers).every(([tier, state]) => isTier(tier) && isTierState(state));

const isCheckpoint = (value: object): value is Checkpoint => {
  if (!isRecord(value)) return false;
  return hasHead(value) && hasTiers(value);
};

const readCheckpoint = (file: string): Checkpoint => {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (cause) {
    if (hasCode(cause, "ENOENT")) return { tiers: {} };
    throw cause;
  }
  const value: unknown = JSON.parse(text);
  if (value === null || typeof value !== "object" || !isCheckpoint(value)) {
    throw new Error(`Cannot read the enrolled audit checkpoint at ${file}. Next action: delete it so the next audit starts from the ref's current commit`);
  }
  return value;
};

export interface AuditOptions {
  wardenRoot: string;
  executable?: string;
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
  snapshotBase: string;
  executable: string;
  auditHome: string;
  packs: string[];
  signal?: AbortSignal | undefined;
  rule?: string;
  snapshotPack?: string;
}

interface AuditFailure {
  exit: number;
  message: string | undefined;
}

const auditArgs = ({ executable, tier, snapshotBase, rule, snapshotPack }: TierRun): string[] => [
  executable, "audit", "--tier", tier, "--base", snapshotBase, "--format", "json",
  ...(rule === undefined ? [] : ["--rule", rule]), ...(snapshotPack === undefined ? [] : ["--snapshot-pack", snapshotPack]),
];

const textOf = (field: string, value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`Warden caught an audit failure whose ${field} is ${String(value)}, which is not text`);
  return value;
};

const trimmedStderr = (stderr: unknown): string | undefined => (stderr === null ? undefined : textOf("stderr", stderr)?.trim());

const failureOf = (cause: unknown): AuditFailure => {
  if (cause === null || cause === undefined) throw new Error(`Warden caught ${String(cause)} from the enrolled audit, which carries no exit code or message`);
  const failed: Record<string, unknown> = isRecord(cause) ? cause : {};
  const stderr = trimmedStderr(failed.stderr);
  return { exit: typeof failed.code === "number" ? failed.code : 2, message: textOf("message", Boolean(stderr) ? stderr : failed.message) };
};

const runAudit = async (run: TierRun): Promise<AuditFailure | undefined> => {
  const { checkout, auditHome, signal } = run;
  try {
    await exec(process.execPath, auditArgs(run), { cwd: checkout, env: { ...gitEnv(), WARDEN_HOME: auditHome, GIT_ALLOW_PROTOCOL: "" }, maxBuffer: 64 * 1024 * 1024, signal });
    return undefined;
  } catch (cause) {
    if (signal?.aborted === true) throw cause;
    return failureOf(cause);
  }
};

const receiptLine = (line: string, file: string): unknown => {
  const entry: unknown = JSON.parse(line);
  if (entry === null) throw new Error(`A receipt line in ${file} holds null, which is not an audit receipt`);
  return entry;
};

const receiptLines = async (path: string): Promise<unknown[]> => {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (cause) {
    if (hasCode(cause, "ENOENT")) return [];
    throw cause;
  }
  return text.trim().split("\n").filter(Boolean).map((line) => receiptLine(line, path));
};

interface SummaryQuery {
  tier: AuditTier;
  at: string;
}

const isSummary = (entry: unknown, query: SummaryQuery): entry is Evidence =>
  isRecord(entry) && entry.kind === "cost" && entry.guardrail === RUN_TOTAL && entry.tier === query.tier && typeof entry.at === "string" && entry.at >= query.at;

interface TierResult extends SummaryQuery {
  start: number;
  summary: Evidence | undefined;
  exit: number;
  message: string | undefined;
}

const fallbackOf = (run: TierRun, result: TierResult): Evidence =>
  ({ at: result.at, kind: "cost", guardrail: RUN_TOTAL, run: randomUUID(), tier: run.tier, outcome: "error", exit: result.exit, ms: performance.now() - result.start, files: 0, ...(result.message === undefined ? {} : { next: result.message }) });

const receiptOf = (run: TierRun, result: TierResult): Evidence => {
  const { e, commit, base, packs, snapshotPack } = run;
  return {
    ...(result.summary ?? fallbackOf(run, result)),
    ...(result.exit !== 0 && result.summary?.exit !== result.exit ? { outcome: "error", exit: result.exit } : {}),
    ...(result.message === undefined ? {} : { next: result.summary?.next ?? result.message }),
    root: e.root, ref: e.ref, commit, base, packs, trigger: snapshotPack === undefined ? TRIGGER : "pack activation",
  };
};

export async function runEnrolledTier(run: TierRun): Promise<Evidence> {
  const { e, tier, commit, auditHome } = run;
  const at = new Date().toISOString();
  const start = performance.now();
  const failure = await runAudit(run);
  const lines = await receiptLines(join(auditHome, "evidence", `${e.project}.jsonl`));
  const summary = [...lines].reverse().find((entry) => isSummary(entry, { tier, at }));
  const outcome = { exit: failure?.exit ?? 0, message: failure?.message };
  if (summary === undefined && outcome.exit === 0) {
    outcome.exit = 2;
    outcome.message = `Warden produced no ${tier} receipt for ${commit}.`;
  }
  return receiptOf(run, { tier, at, start, summary, ...outcome });
}

export async function checkEnrollmentPack(entry: EnrolledProject, pack: string, opts: AuditOptions): Promise<Evidence> {
  const { signal, wardenRoot } = opts;
  const invalid = enrollmentTampering(entry.dir, opts.signers ?? join(wardenRoot, TRUST_SIGNERS))[0];
  if (invalid !== undefined) throw new Error(`Invalid enrollment: ${invalid.detail} (${invalid.file}).`);
  const commit = await commitAt(entry.root, entry.ref, signal);
  return withScratch(async (scratch) => {
    const { checkout, at } = await enrolledCheckout({ ...entry, links: [] }, scratch, signal);
    const snapshotBase = await at(commit, commit);
    return runEnrolledTier({
      e: entry, commit, base: commit, tier: "edit", checkout, snapshotBase,
      executable: opts.executable ?? join(wardenRoot, "bin", "warden.js"),
      auditHome: join(scratch, "evidence"), packs: [pack], signal, snapshotPack: pack,
    });
  });
}

export function recordAuditFailure(e: EnrolledProject, message: string): void {
  const at = new Date().toISOString();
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

const assertDescended = async ({ e, commit, path, checkpoint, signal }: Audit): Promise<void> => {
  const prior = checkpoint.head;
  if (prior === undefined || prior === commit) return;
  try {
    await git(e.root, ["merge-base", "--is-ancestor", prior, commit], signal);
  } catch (cause) {
    if (hasCode(cause, 1)) throw new Error(`${e.ref} no longer descends from ${prior}. Next action: verify the published history, then delete ${path} to resume automatic audits`);
    throw cause;
  }
};

const isPending = (state: TierState | undefined, { commit, once }: { commit: string; once: boolean }): boolean =>
  state?.completed !== commit && (once || state?.commit !== commit || Date.now() - state.at >= RETRY_MS);

const pendingTiers = (checkpoint: Checkpoint, commit: string, once: boolean): AuditTier[] =>
  TIERS.filter((tier) => isPending(checkpoint.tiers[tier], { commit, once }));

const auditBase = async (e: EnrolledProject, commit: string, checkpoint: Checkpoint, signal: AbortSignal | undefined): Promise<string> => {
  if (checkpoint.base === undefined && e.initialBase !== undefined) await git(e.root, ["merge-base", "--is-ancestor", e.initialBase, commit], signal);
  checkpoint.head = commit;
  checkpoint.base ??= await commitAt(e.root, e.initialBase ?? `${commit}^`, signal);
  return checkpoint.base;
};

const tamperedPolicy = (e: EnrolledProject): string =>
  `the enrolled policy in ${e.dir} differs from what its owner signed. Have the owner review it and run warden enroll sign ${e.root} --ref ${e.ref} --key <their trust key> in a terminal, or restore the signed files`;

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

const markPending = (audit: Tampering, pending: AuditTier[]): void => {
  for (const tier of pending) {
    const previous = audit.checkpoint.tiers[tier];
    audit.checkpoint.tiers[tier] = { ...previous, base: previous?.completed ?? previous?.base ?? audit.base, commit: audit.commit, at: Date.now() };
  }
};

const recordTampering = (audit: Tampering, pending: AuditTier[]): false => {
  markPending(audit, pending);
  const text = canonicalJson([audit.commit, audit.found]);
  if (audit.checkpoint.tampered !== text) {
    const at = new Date().toISOString();
    for (const found of audit.found) noteTampered(audit, found, at);
    for (const tier of pending) noteSkipped(audit, tier, at, tamperedPolicy(audit.e));
    audit.checkpoint.tampered = text;
  }
  writeAtomic(audit.path, `${JSON.stringify(audit.checkpoint)}\n`);
  return false;
};

const auditPacks = (e: EnrolledProject): string[] => {
  const file = join(e.dir, POLICY, "config.yaml");
  const config = parseConfig(file, readFileSync(file, "utf8"));
  if (config.project !== e.project) throw new Error(`${file} names project ${config.project}, but ${join(e.dir, "enrollment.json")} names ${e.project}. Next action: make them match, then run warden enroll sign again`);
  return config.packs.filter((pack) => pack.enabled !== false).map((pack) => pack.id);
};

interface TierPlan extends Audit {
  base: string;
  packs: string[];
  scratch: string;
}

interface TierJob extends TierPlan {
  checkout: Checkout;
  executable: string;
}

const runTier = async (job: TierJob, tier: AuditTier): Promise<boolean> => {
  const { e, checkpoint, path, commit, base, checkout, executable, packs, signal, scratch } = job;
  const previous = checkpoint.tiers[tier];
  const state: TierState = { ...previous, base: previous?.completed ?? previous?.base ?? base, commit, at: Date.now() };
  checkpoint.tiers[tier] = state;
  writeAtomic(path, `${JSON.stringify(checkpoint)}\n`);
  const snapshotBase = await checkout.at(commit, state.base);
  const receipt = await runEnrolledTier({ e, commit, base: state.base, tier, checkout: checkout.checkout, snapshotBase, executable, auditHome: join(scratch, `evidence-${tier}`), packs, signal });
  appendEvidence(e.project, receipt);
  const done = receipt.exit === 0 && (receipt.outcome === "ran" || receipt.outcome === "empty");
  if (done) {
    state.completed = commit;
    writeAtomic(path, `${JSON.stringify(checkpoint)}\n`);
  }
  return done;
};

const auditTiers = async (job: TierPlan, pending: AuditTier[], opts: AuditOptions): Promise<boolean> => {
  const { checkout, at } = await enrolledCheckout(job.e, job.scratch, job.signal);
  const ready: TierJob = { ...job, checkout: { checkout, at }, executable: opts.executable ?? join(opts.wardenRoot, "bin", "warden.js") };
  let allCompleted = true;
  for (const tier of pending) allCompleted = (await runTier(ready, tier)) && allCompleted;
  return allCompleted;
};

export async function auditEnrollment(enrolled: EnrolledProject, opts: AuditOptions): Promise<boolean> {
  const { signal, once = false } = opts;
  const e: EnrolledProject = { ...readEnrollment(enrolled.dir), dir: enrolled.dir };
  const commit = await commitAt(e.root, e.ref, signal);
  const path = join(e.dir, "checkpoint.json");
  const checkpoint = readCheckpoint(path);
  const audit: Audit = { e, commit, path, checkpoint, signal };
  await assertDescended(audit);
  const pending = pendingTiers(checkpoint, commit, once);
  if (pending.length === 0) return true;
  const base = await auditBase(e, commit, checkpoint, signal);
  const found = enrollmentTampering(e.dir, opts.signers ?? join(opts.wardenRoot, TRUST_SIGNERS));
  if (found.length > 0) return recordTampering({ ...audit, base, found }, pending);
  delete checkpoint.tampered;
  writeAtomic(path, `${JSON.stringify(checkpoint)}\n`);
  const packs = auditPacks(e);
  return withScratch((scratch) => auditTiers({ ...audit, base, scratch, packs }, pending, opts));
}
