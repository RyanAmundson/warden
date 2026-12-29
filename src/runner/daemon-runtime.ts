import { gitLines } from "./changed-git.js";
import { type Subscription, firstValueFrom } from "rxjs";
import { type DirectoryChange, directoryChanges } from "./sources/directory-changes.js";
import { configuredProject, watchTargetPresent } from "./sources/watch-targets.js";
import { basename, dirname, join, resolve } from "node:path";
import { RecordError } from "../records/load.js";
import { type AuditOnlyProject, type Detection, type Heartbeat, type Index, type State, stateFile } from "./daemon-state.js";
import { claudeDir } from "./doctor.js";
import { writeAtomic } from "./evidence.js";
import { trustDir } from "./trust.js";
import { type WatchSettings, writeWatchSettings } from "./watch-settings.js";

interface WatchSpec {
  path: string;
  recursive: boolean;
  accept?: (name: string) => boolean;
  changes?: boolean;
}

export function subscribeToDirectory(path: string, recursive: boolean, next: (change: DirectoryChange) => void, onError: (cause: unknown) => void): Subscription {
  let opening = true;
  let openingError: unknown;
  const subscription = directoryChanges(path, recursive).subscribe({
    next,
    error(cause: unknown) {
      if (opening) openingError = cause;
      else onError(cause);
    },
  });
  opening = false;
  if (subscription.closed) throw openingError;
  return subscription;
}

const REPO_FILE = /^(config|packed-refs|HEAD|refs\/heads\/.+|worktrees\/[^/]+\/HEAD)$/;

const named =
  (...names: string[]) =>
  (name: string): boolean =>
    names.includes(name);

export const gitPath = async (root: string, args: string[]): Promise<string> => resolve(root, (await gitLines(root, args)).join("\n").trim());

export const watchSpecs = async (root: string, repo: string): Promise<WatchSpec[]> => [
  { path: join(root, ".warden"), recursive: true, changes: true },
  { path: root, recursive: false, accept: named(".warden", ".claude") },
  { path: repo, recursive: true, accept: (name) => REPO_FILE.test(name) },
  { path: await gitPath(root, ["rev-parse", "--git-path", "hooks"]), recursive: false },
  { path: join(root, ".claude"), recursive: false, accept: named("settings.json", "settings.local.json") },
  { path: claudeDir(), recursive: false, accept: named("settings.json") },
  { path: dirname(trustDir()), recursive: true, accept: (name) => name.startsWith(`${basename(trustDir())}/`) },
];

export const projectOf = async (root: string): Promise<string> => {
  try {
    return await firstValueFrom(configuredProject(join(root, ".warden/config.yaml"), ".warden/config.yaml"));
  } catch (cause) {
    if (!(cause instanceof RecordError)) throw cause;
    return basename(root);
  }
};

export interface DaemonOptions {
  wardenRoot: string;
  port: number;
  intervalMs?: number;
  debounceMs?: number;
  onDetection?: (d: Detection) => void;
  onEvidence?: (project: string) => void;
  onProjects?: (project: string) => void;
  onAlerts?: (project: string) => void;
  onError?: (e: Error) => void;
  enrolledAudits?: boolean;
}

export interface Watched {
  root: string;
  project: string;
  repo: string;
  specs: WatchSpec[];
  open: Map<string, Detection>;
  watchers: Map<string, Subscription>;
  changes: Set<string>;
  filesChanged: boolean;
  recordFound: Detection[];
  base?: string;
  timer?: Subscription | undefined;
  scanning?: Promise<void> | undefined;
  again?: boolean;
}

export interface Daemon {
  projects: Map<string, Watched>;
  auditOnly: ReadonlyMap<string, AuditOnlyProject>;
  auditAlerts: ReadonlyMap<string, Detection>;
  startedAt: string;
  watchSettings: WatchSettings;
  addWatch(root: string): Promise<string>;
  setWatch(project: string, watching: boolean): Promise<void>;
  withEnrollmentAudit<T>(project: string, action: (signal: AbortSignal) => Promise<T>): Promise<T>;
  heartbeat(): Heartbeat;
  discover(): Promise<void>;
  rescan(): Promise<void>;
  settled(): Promise<void>;
  stop(): Promise<void>;
}

interface AuditRun {
  startedAt?: number;
  abort: AbortController;
  done: Promise<void>;
}

export interface Runtime {
  opts: DaemonOptions;
  debounce: number;
  report: (cause: unknown) => void;
  projects: Map<string, Watched>;
  enrollments: Map<string, AuditOnlyProject>;
  auditOnly: Map<string, AuditOnlyProject>;
  excludedRepos: ReadonlySet<string>;
  indexes: Map<string, Index>;
  state: State;
  settings: WatchSettings;
  startedAt: string;
  running: unknown;
  trustSigners: string;
  verified: Set<string>;
  evidenceMergedSinceStart: Set<string>;
  stopped: boolean;
  scanQueue: Promise<void>;
  rootDiscovery: Set<Promise<void>>;
  discoveries: Map<string, Promise<void>>;
  audits: Map<string, AuditRun>;
  auditErrors: Map<string, string>;
  auditRepos: ReadonlyMap<string, string>;
  auditAlerts: Map<string, Detection>;
  installMissingSince?: number | undefined;
}

export const active = (rt: Runtime, w: Watched): boolean => !rt.stopped && rt.projects.get(w.root) === w;

export const isPaused = (rt: Runtime, project: string): boolean => rt.settings.paused.includes(project);

export const updateSettings = (rt: Runtime, next: WatchSettings): void => {
  writeWatchSettings(next);
  rt.settings = next;
};

export const saveState = (rt: Runtime): void => writeAtomic(stateFile(), `${JSON.stringify(rt.state)}\n`);

export const exists = (path: string): Promise<boolean> => firstValueFrom(watchTargetPresent(path));
