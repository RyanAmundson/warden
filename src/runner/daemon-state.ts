import { wallTime } from "./sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { firstValueFrom } from "rxjs";
import { optionalRecordText } from "./sources/record-files.js";
import { canonicalCheckout, legacyAuditPresent } from "./sources/watch-targets.js";
import { join } from "node:path";
import { RecordError } from "../records/load.js";
import { type Committed, commonDir, covers } from "./changed.js";
import type { PluginState } from "./doctor.js";
import { type Evidence, RUN_TOTAL, readEvidenceFrom, wardenHome } from "./evidence.js";
import { type EnrolledProject, readEnrollments } from "./enrollment-record.js";

export const DEFAULT_PORT = 7419;

export const HEARTBEAT_MS = 10_000;

export const STALE_MS = 30_000;

const SKEW_MS = 5_000;

const START_DAEMON = "start the daemon: warden daemon install";

export interface Heartbeat {
  pid: number;
  at: string;
  startedAt: string;
  port: number;
}

export interface Detection {
  project: string;
  root: string;
  repo: string;
  file: string;
  detail: string;
  next: string;
}

export interface RootState {
  open: Detection[];
  plugin?: PluginState["state"];
  pluginEnabled?: boolean;
}

export interface RepoState {
  tips: string[];
  unchecked: Committed[];
  boundary?: string[];
  flagged?: string[];
  trusted?: UnhonoredTrusted[];
}

interface UnhonoredTrusted {
  commit: string;
  reason: string;
  at: string;
}

export interface State {
  roots: Record<string, RootState>;
  repos: Record<string, RepoState>;
}

export const heartbeatFile = (): string => join(wardenHome(), "daemon", "heartbeat.json");

export const stateFile = (): string => join(wardenHome(), "daemon", "state.json");

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const hasCode = (cause: unknown, code: string): boolean => cause instanceof Error && "code" in cause && cause.code === code;

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const isHeartbeat = (value: unknown): value is Heartbeat =>
  isRecord(value) && typeof value.pid === "number" && typeof value.at === "string" && !Number.isNaN(Date.parse(value.at)) && typeof value.port === "number";

export async function readHeartbeat(): Promise<Heartbeat | null | undefined> {
  const text = await firstValueFrom(optionalRecordText(heartbeatFile()));
  if (text === undefined) return undefined;
  const value = parsed(text);
  return isHeartbeat(value) ? value : null;
}

const alive = (pid: number): boolean => {
  if (pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return hasCode(cause, "EPERM");
  }
};

export async function heartbeatProblem(now?: number): Promise<string | undefined> {
  const sampledAt = now ?? await firstValueFrom(wallTime());
  const beat = await readHeartbeat();
  const file = heartbeatFile();
  if (beat === undefined) return `Warden's daemon is not running: ${file} is missing. Next action: ${START_DAEMON}`;
  if (beat === null) return `${file} does not hold a heartbeat. Next action: ${START_DAEMON}`;
  const age = sampledAt - Date.parse(beat.at);
  if (age < -SKEW_MS) return `Warden's daemon heartbeat is dated ${Math.round(-age / 1000)} s in the future, so the daemon did not write it. Next action: ${START_DAEMON}`;
  if (age > STALE_MS) return `Warden's daemon heartbeat is ${Math.round(age / 1000)} s old; it is stale after ${STALE_MS / 1000} s. Next action: ${START_DAEMON}`;
  if (!alive(beat.pid)) return `Warden's daemon heartbeat names process ${beat.pid}, which is not a running daemon. Next action: ${START_DAEMON}`;
  return undefined;
}

const isSection = (value: unknown): boolean => value === undefined || value === null || isRecord(value);

const isStateFile = (value: unknown): value is Partial<State> => isRecord(value) && isSection(value.roots) && isSection(value.repos);

const unreadableState = (file: string, shape: string): RecordError =>
  new RecordError(file, "", `is not ${shape}. Next action: delete ${file} and restart the daemon; it rebuilds the file from git and Evidence`);

export async function readState(): Promise<State> {
  const file = stateFile();
  const text = await firstValueFrom(optionalRecordText(file));
  if (text === undefined) return { roots: {}, repos: {} };
  const value = parsed(text);
  if (value === undefined || !isRecord(value)) throw unreadableState(file, "valid JSON");
  if (!isStateFile(value)) throw unreadableState(file, "a map of watched checkouts and repositories to their saved alerts");
  return { roots: value.roots ?? {}, repos: value.repos ?? {} };
}

export type AuditOnlyProject = EnrolledProject;

export const readAuditOnly = async (): Promise<Map<string, AuditOnlyProject>> => {
  const legacy = join(wardenHome(), "daemon", "audit-only.json");
  if (await firstValueFrom(legacyAuditPresent(legacy))) process.stderr.write(`Warden no longer reads ${legacy}. Next action: for each repository it lists, run warden enroll migrate <repo> --ref <ref> and warden enroll sign <repo> --ref <ref> --key <your trust key>, then delete ${legacy} and restart the daemon.\n`);
  return readEnrollments();
};

export async function isAuditOnlyCheckout(root: string): Promise<boolean> {
  const projects = await readAuditOnly();
  if (projects.size === 0) return false;
  const repo = commonDir(root);
  for (const project of projects.values()) {
    if (project.keepLocal) continue;
    try {
      if (commonDir(await firstValueFrom(canonicalCheckout(project.root))) === repo) return true;
    } catch (error) {
      process.stderr.write(`Warden could not resolve the published audit checkout at ${project.root}: ${String(error)}\n`);
    }
  }
  return false;
}

export const HISTORY = "git history";

export const now = (): string => new Date(readSnapshot(wallTime())).toISOString();

const isRun = (e: Evidence): boolean => e.kind === "cost" && e.guardrail === RUN_TOTAL;

const judgedEveryRule = (e: Evidence): boolean =>
  e.outcome === "ran" && e.result === "fail" && (e.erroredRules ?? []).length === 0 && (e.killedRules ?? []).length === 0;

export interface Index {
  offset: number;
  stamps: Evidence[];
  gateOff: Evidence[];
  offRuns: Set<string | undefined>;
  lastGated: Map<string, string>;
  unchecked: Set<string>;
  enabledRoots: Set<string>;
}

export const emptyIndex = (): Index => ({ offset: 0, stamps: [], gateOff: [], offRuns: new Set(), lastGated: new Map(), unchecked: new Set(), enabledRoots: new Set() });

const noteGate = (ix: Index, e: Evidence): void => {
  if (e.kind !== "gate-off") return;
  ix.gateOff.push(e);
  ix.offRuns.add(e.run);
};

const noteCommit = (ix: Index, e: Evidence): void => {
  if (e.kind !== "commit" || e.commit === undefined) return;
  if (e.status === "unchecked") ix.unchecked.add(e.commit);
  else ix.unchecked.delete(e.commit);
};

const notePlugin = (ix: Index, e: Evidence): void => {
  if (e.kind === "plugin" && e.status === "enabled" && e.root !== undefined) ix.enabledRoots.add(e.root);
};

const stampsTree = (e: Evidence): boolean =>
  e.tree !== undefined && e.scope === "full" && (e.result === "pass" || e.outcome === "empty" || (e.mode === "audit" && e.outcome === "ran") || judgedEveryRule(e));

const noteRun = (ix: Index, e: Evidence): void => {
  if (!isRun(e) || e.tier !== "commit") return;
  if (stampsTree(e)) ix.stamps.push(e);
  if (e.root !== undefined && e.outcome !== "refused" && !ix.offRuns.has(e.run)) ix.lastGated.set(e.root, e.at);
};

export const refresh = (index: Index, project: string): Index => {
  const { events, offset } = readEvidenceFrom(project, index.offset);
  const ix = offset < index.offset ? emptyIndex() : index;
  ix.offset = offset;
  for (const e of events) {
    noteGate(ix, e);
    noteCommit(ix, e);
    notePlugin(ix, e);
    noteRun(ix, e);
  }
  return ix;
};

export const stamped = (root: string, index: Index, c: Committed): boolean => c.expectedTree === c.tree || index.stamps.some((s) => covers(root, s, c));
