import type { Guardrail, Need, RecordSet, Term, UnitKind } from "../records/types.js";
import type { LockedTscConfig } from "./tsc-config.js";
import type { Unit } from "../records/units.js";

export interface Violation {
  guardrail: string;
  file: string;
  line: number;
  endLine?: number;
  message: string;
  doThis?: string;
}

export interface SharedPass {
  id: string;
  guardrails: number;
  members: string[];
  budgetMs?: number;
}

export type ReviewSide = "candidate" | "base";

export interface ReviewVerification {
  checks: Partial<Record<ReviewSide, { outcome: "passed" | "failed" | "incomplete"; detail?: string; timedOut?: boolean }>>;
  base: string;
  head: string;
  outcome: "passed" | "failed" | "incomplete";
  detail?: string;
  ms: number;
  budgetMs: number;
  files: string[];
  added: string[];
  reused?: boolean;
  working?: boolean;
  timedOut?: boolean;
  scopes: { phase: string; file?: string; outcome: string; ms: number }[];
}

import type { RuleInputs } from "../runner/input-receipts.js";

export interface RunResult {
  inputs?: RuleInputs;
  review?: ReviewVerification;
  guardrail: string;
  status: "pass" | "fail" | "killed" | "error" | "not-applicable";
  problem?: string;
  violations: Violation[];
  ms: number;
  overBudget?: boolean;
  command?: string;
  recovery?: string;
  shared?: SharedPass;
  files?: number;
  bytes?: number;
  ruleMs?: number;
  inputShas?: ReadonlyMap<string, string>;
  judgedFiles?: ReadonlyMap<string, string>;
  judgment?: { model: string; input: string; probability: number; verdict: "pass" | "fail" | "needs-review"; source: "live" | "cache"; liveMs: number };
}

export function checkedTarget(violations: Violation[], eligible: boolean, reason: string): Pick<RunResult, "status" | "problem"> {
  if (violations.length) return { status: "fail" };
  return eligible ? { status: "pass" } : { status: "not-applicable", problem: reason };
}

export interface RunContext {
  root: string;
  generatedDir: string;
  unbudgeted?: boolean;
  cpuTime?: boolean;
  hangMs?: number;
  base?: string;
  mergeBase?: string;
  comparisonCommit?: string;
  checkPaths?: readonly string[];
  audit?: boolean;
  snapshotGlobs?: readonly string[];
  selectedGuardrails?: readonly Guardrail[];
  settingsOf?: (g: Guardrail) => Record<string, unknown> | undefined;
  signal?: AbortSignal;
  captureLintSource?: boolean;
  lockedTscConfig?: LockedTscConfig;
  omitTscProgramSize?: boolean;
  eslintBenchmarkScope?: object;
  projectInventory?: { nonRegular: string[]; discoveryMs: number };
  toolCommands?: string[];
  agentCommand?: string;
  unitStructure?: { units: (Unit & { kindRecord: UnitKind })[]; ignoreCase: boolean; termDefinitions?: Pick<Term, "id" | "definition">[] };
  isolate?: boolean;
  onGroup?: (adapter: string, guardrails: string[]) => void;
}

export const limitedByClock = (ctx: RunContext): boolean => ctx.unbudgeted !== true && ctx.cpuTime !== true;

export interface Adapter {
  id: string;
  wholeTree?: boolean;
  independentRules?: true;
  needs?: Need[];
  emit(gs: Guardrail[], set: RecordSet): Record<string, string>;
  run(gs: Guardrail[], files: string[], ctx: RunContext): Promise<RunResult[]>;
}

export const PARSE_ERROR = "warden:parse-error";
