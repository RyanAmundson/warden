import { monotonicTime, wallTime } from "../runner/sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { RecordError } from "../records/load.js";
import type { Tier } from "../records/types.js";
import type { Trigger } from "../runner/evidence.js";
import type { Format } from "../runner/feedback.js";
import { planOf, scopeOf } from "./check-plan.js";
import { auditMode, prepare, refuseSymlink, requestedBase, type Ready } from "./check-policy.js";
import { AUDIT_MODE, type Attempt, type Live, closeStep, nextOf, recordFailure } from "./check-record.js";
import { execute } from "./check-run.js";
import { conclude } from "./check-verdict.js";

export interface CheckOptions {
  root: string;
  wardenRoot: string;
  paths?: string[];
  rule?: string;
  snapshotPack?: string;
  onAuditOutcomes?: (base: string, outcomes: Record<string, import("../runner/evidence.js").RuleOutcome>, complete: boolean) => void;
  tier?: Tier;
  base?: string;
  format: Format;
  hook?: "claude";
  hookInput?: string;
  trigger?: Exclude<Trigger, "audit">;
}

const judge = async (s: Ready): Promise<number> => {
  const plan = planOf(s);
  const scope = await scopeOf(s, plan);
  if (typeof scope === "number") return scope;
  return conclude(s, plan, await execute(s, plan, scope));
};

const check = async (opts: CheckOptions, live: Live, audit: boolean): Promise<number> => {
  const root = resolve(opts.root);
  live.advisory = !audit && await auditMode(root, opts);
  const advisory = live.advisory === true;
  refuseSymlink(root);
  const attempt: Attempt = { opts, live, audit, advisory, root };
  const ready = await prepare(attempt, requestedBase(attempt));
  return typeof ready === "number" ? ready : judge(ready);
};

export function runCheck(opts: CheckOptions): Promise<number> {
  return runCheckMode(opts, false);
}

export function runAudit(opts: Omit<CheckOptions, "tier" | "hook" | "hookInput" | "trigger"> & { tier: "edit" | "boundary" }): Promise<number> {
  if (opts.tier !== "edit" && opts.tier !== "boundary") throw new Error("An audit tier must be edit or boundary.");
  return runAuditScope(opts);
}

export function runAuditScope(opts: Omit<CheckOptions, "hook" | "hookInput" | "trigger"> & { tier: Tier }): Promise<number> {
  return runCheckMode(opts, true);
}

const failedRun = (attempt: Attempt, cause: unknown): number => {
  const { live } = attempt;
  const known = cause instanceof RecordError;
  const problem = cause instanceof Error ? cause : new Error(String(cause));
  if (cause instanceof RecordError) process.stderr.write(`${cause.file} ${cause.pointer}: ${cause.message}\n`);
  closeStep(live, "fail");
  if (live.project !== undefined) recordFailure(attempt, live.project, known ? nextOf(problem.message) : `run warden check again; it stopped with: ${problem.message}`);
  if (live.advisory === true) {
    if (!known) process.stderr.write(`${problem.message}\n`);
    process.stderr.write(`${AUDIT_MODE}\n`);
    return 0;
  }
  if (!known) process.stderr.write(`${problem.stack ?? String(cause)}\n`);
  return 2;
};

function reportAuditScope(opts: CheckOptions, live: Live) {
  if (live.base && opts.onAuditOutcomes) {
    const result = live.auditResult ?? { outcomes: {}, complete: false };
    opts.onAuditOutcomes(live.base.mergeBase, result.outcomes, result.complete);
  }
}

async function runCheckMode(opts: CheckOptions, audit: boolean): Promise<number> {
  const live: Live = {
    run: randomUUID(),
    at: new Date(readSnapshot(wallTime())).toISOString(),
    tier: opts.hook === "claude" ? "edit" : (opts.tier ?? "commit"),
    trigger: audit ? "audit" : opts.hook === "claude" ? "agent-edit" : (opts.trigger ?? "manual"),
    started: readSnapshot(monotonicTime()),
    open: undefined,
    steps: {},
  };
  try {
    return await check(opts, live, audit);
  } catch (cause) {
    return failedRun({ opts, live, audit, advisory: live.advisory === true, root: resolve(opts.root) }, cause);
  } finally {
    if (audit) reportAuditScope(opts, live);
  }
}
