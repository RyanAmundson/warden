import { appendFileSync, linkSync, mkdirSync, renameSync, rmSync, temporaryDirectory, writeFileSync } from "../io/sinks/files.js";
import { directoryNames, pathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { descriptorBytes, descriptorStatus, fileDescriptor, fileText, releaseDescriptor } from "../io/sources/file-contents.js";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Kind, Tier } from "../records/types.js";
import type { RunResult } from "../adapters/types.js";

const eventKinds = ["disputed", "fired", "resolved", "cost", "tampered", "stalled", "scaling", "step", "registered", "plugin", "commit", "change", "gate-off", "mutation", "hollow", "coverage", "audit-review", "command"] as const;

export interface RuleOutcome {
  comparison?: { head: string; base: string; committed: boolean };
  status: RunResult["status"] | "needs-input";
  reason?: string;
}

export interface Evidence {
  ruleOutcomes?: Record<string, RuleOutcome>;
  at: string;
  kind: typeof eventKinds[number];
  guardrail?: string;
  file?: string;
  status?: string;
  ms?: number;
  shared?: string;
  guardrails?: number;
  members?: string[];
  detail?: string;
  dispute?: string;
  attempts?: string[];
  triggered?: boolean;
  run?: string;
  report?: { adapter: string; warnings: number };
  sourceRun?: string;
  session?: string;
  policy?: string;
  mutations?: { caught: string[]; missed: string[] };
  judgment?: RunResult["judgment"];
  review?: RunResult["review"];
  tier?: Tier;
  pack?: string;
  packs?: string[];
  files?: number;
  bytes?: number;
  rules?: Record<string, number>;
  inputs?: import("./input-receipts.js").RuleInputs[];
  hasInputEvidence?: true;
  ruleDetails?: Record<string, RuleDetail>;
  outcome?: Outcome;
  commit?: string;
  k?: number;
  verdict?: Verdict;
  points?: [number, number][];
  f?: number;
  warden?: string;
  previous?: Measurement;
  trigger?: Trigger;
  cached?: number;
  exit?: number;
  result?: "pass" | "fail";
  next?: string;
  failures?: RunFailure[];
  kinds?: Partial<Record<Kind | "unknown", number>>;
  ratchet?: [number, number];
  ratchetFrom?: "head" | "uncommitted";
  base?: string;
  ref?: string;
  mergeBase?: string;
  step?: Step;
  state?: "start" | "done" | "fail";
  passes?: Record<string, number>;
  cachedRules?: string[];
  steps?: Partial<Record<Step, number>>;
  baseVerificationMs?: number;
  root?: string;
  repo?: string;
  attemptedRoot?: string;
  tree?: string;
  scope?: "full" | "partial";
  sparseCoverage?: Record<string, Kind[]>;
  sparseProjectFiles?: number;
  alert?: string;
  mode?: "audit";
  failedRules?: string[];
  killedRules?: string[];
  erroredRules?: string[];
  waitingRules?: string[];
}

export type Trigger = "agent-edit" | "git-commit" | "manual" | "daemon" | "audit" | "main audit" | "pack activation";

export type Step = "rules-intact" | "tools-ready" | "rules" | "verdict";

export interface RuleDetail {
  name: string;
  description: string;
}

export interface RunFailure {
  file: string;
  line: number;
  guardrail: string;
  practice: string;
  doThis?: string;
}

export type Verdict = "fixed-input" | "constant" | "sublinear" | "linear" | "superlinear";

export interface Measurement {
  verdict: Verdict;
  timing?: "live-model";
  k?: number;
  points: [number, number][];
  f: number;
  waits?: { k: number; files: number; clockMs: number; cpuMs: number };
}

export type Outcome = "ran" | "tampered" | "unstaged" | "empty" | "error" | "refused";

export const RUN_TOTAL = "run";

export const ESLINT_PASS = "eslint-pass";

export const wardenHome = (): string => process.env.WARDEN_HOME ?? join(homedir(), ".warden");

export const evidenceFile = (project: string): string => join(wardenHome(), "evidence", `${project}.jsonl`);

export function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}

export const previousEvidenceFile = (project: string): string => join(wardenHome(), "evidence", `${project}.1.jsonl`);

export const ROTATE_BYTES = 16 * 1024 * 1024;

export const LOOP_TAIL_BYTES = 1024 * 1024;

const sizeOf = (file: string): number => {
  try {
    return readSnapshot(pathStatus(file)).size;
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return 0;
    throw cause;
  }
};


export function linkRecord(path: string, value: object): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temp = readSnapshot(temporaryDirectory(join(directory, ".pending-")));
  try {
    const candidate = join(temp, "record.json");
    writeFileSync(candidate, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flush: true });
    linkSync(candidate, path);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const inputEvidencePath = (project: string, run: string, home: string): string =>
  join(home, "evidence", "inputs", `project-${encodeURIComponent(project)}`, `${encodeURIComponent(run)}.json`);

export function withInputEvidence(project: string, run: Evidence, home = wardenHome()): Evidence {
  if (run.hasInputEvidence !== true || run.run === undefined) return run;
  const file = inputEvidencePath(project, run.run, home);
  try {
    const inputs: unknown = JSON.parse(readSnapshot(fileText(file, "utf8")));
    if (!Array.isArray(inputs)) throw new Error(`Input evidence at ${file} must contain a list of rule inputs.`);
    return { ...run, inputs };
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return run;
    throw cause;
  }
}

const rotate = (project: string): void => {
  const previous = previousEvidenceFile(project);
  const expired = parseEvidence(tailOf(previous, Number.POSITIVE_INFINITY).toString("utf8"), (line) => line.includes('"hasInputEvidence":true'));
  try {
    renameSync(evidenceFile(project), previous);
  } catch (cause) {
    if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT")) throw cause;
    return;
  }
  for (const { run, hasInputEvidence } of expired) {
    if (run !== undefined && hasInputEvidence === true) rmSync(inputEvidencePath(project, run, wardenHome()), { force: true });
  }
};

export function appendEvidence(project: string, e: Evidence): void {
  if (!e.inputs?.length || e.run === undefined) {
    appendEvidenceJson(project, e);
    return;
  }
  const { inputs, ...summary } = e;
  writeAtomic(inputEvidencePath(project, e.run, wardenHome()), JSON.stringify(inputs));
  appendEvidenceJson(project, { ...summary, hasInputEvidence: true });
}

export function appendEvidenceJson(project: string, value: unknown): void {
  mkdirSync(join(wardenHome(), "evidence"), { recursive: true });
  if (sizeOf(evidenceFile(project)) >= ROTATE_BYTES) rotate(project);
  appendFileSync(evidenceFile(project), `${JSON.stringify(value)}\n`);
}

export function evidenceProjects(): string[] {
  try {
    return readSnapshot(directoryNames(join(wardenHome(), "evidence")))
      .filter((f) => f.endsWith(".jsonl") && !f.endsWith(".1.jsonl"))
      .map((f) => f.slice(0, -".jsonl".length));
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return [];
    throw cause;
  }
}

const tailOf = (file: string, bytes: number): Buffer => {
  let fd: number;
  try {
    fd = readSnapshot(fileDescriptor(file));
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return Buffer.alloc(0);
    throw cause;
  }
  try {
    const size = readSnapshot(descriptorStatus(fd)).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    readSnapshot(descriptorBytes(fd, buffer, length, size - length));
    return buffer;
  } finally {
    readSnapshot(releaseDescriptor(fd));
  }
};

const isEvent = (value: unknown): value is Evidence =>
  typeof value === "object" && value !== null && "at" in value && typeof value.at === "string" &&
  "kind" in value && eventKinds.some((kind) => kind === value.kind);

export const parseEvidence = (text: string, include?: (line: string) => boolean): Evidence[] =>
  text.split("\n").flatMap((l) => {
    try {
      if (l === "" || include?.(l) === false) return [];
      const value: unknown = JSON.parse(l);
      return isEvent(value) ? [value] : [];
    } catch {
      return [];
    }
  });

export function readEvidenceTail(project: string, bytes: number, include?: (line: string) => boolean): Evidence[] {
  const current = tailOf(evidenceFile(project), bytes + 1);
  const tail = Buffer.concat([tailOf(previousEvidenceFile(project), bytes + 1 - current.length), current]);
  return parseEvidence((tail.length <= bytes ? tail : tail.subarray(tail.indexOf("\n") + 1)).toString("utf8"), include);
}

export function readEvidence(project: string, include?: (line: string) => boolean): Evidence[] {
  return readEvidenceTail(project, Number.POSITIVE_INFINITY, include);
}

export function readEvidenceFrom(project: string, offset: number): { events: Evidence[]; offset: number } {
  const size = sizeOf(evidenceFile(project));
  if (offset === 0 || size < offset) return { events: readEvidence(project), offset: size };
  const fd = readSnapshot(fileDescriptor(evidenceFile(project)));
  try {
    const buffer = Buffer.alloc(size - offset);
    readSnapshot(descriptorBytes(fd, buffer, buffer.length, offset));
    const end = buffer.lastIndexOf("\n") + 1;
    return { events: parseEvidence(buffer.subarray(0, end).toString("utf8")), offset: offset + end };
  } finally {
    readSnapshot(releaseDescriptor(fd));
  }
}
