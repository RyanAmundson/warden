import type { FSWatcher } from "node:fs";
import { readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { commonDir } from "./changed.js";
import { addWatch, auditEnrolled, followEvidence, setWatch, withEnrollmentAudit } from "./daemon-audit.js";
import { type Daemon, type DaemonOptions, type Runtime, type Watched, isPaused, saveState } from "./daemon-runtime.js";
import { type Index, HEARTBEAT_MS, heartbeatFile, now, readAuditOnly, readHeartbeat, readState } from "./daemon-state.js";
import { discover, discoverInBackground, heartbeat, scan, tick } from "./daemon-watching.js";
import { TRUST_SIGNERS } from "./trust.js";
import { type WatchSettings, readWatchSettings } from "./watch-settings.js";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const stderr = (e: Error): void => {
  process.stderr.write(`${e.message}\n`);
};

const runningVersion = async (wardenRoot: string): Promise<unknown> => {
  const file = join(wardenRoot, "package.json");
  const value: unknown = JSON.parse(await readFile(file, "utf8"));
  if (value === null) throw new Error(`${file} holds null, which names no Warden version. Next action: install Warden again`);
  return isRecord(value) ? value.version : undefined;
};

const forgetExcluded = (rt: Runtime): boolean => {
  let changed = false;
  for (const [root, saved] of Object.entries(rt.state.roots)) {
    if (!saved.open.some(({ repo, project }) => rt.excludedRepos.has(repo) || isPaused(rt, project))) continue;
    delete rt.state.roots[root];
    changed = true;
  }
  for (const repo of rt.excludedRepos) {
    if (!(repo in rt.state.repos)) continue;
    delete rt.state.repos[repo];
    changed = true;
  }
  return changed;
};

const runtimeOf = async (opts: DaemonOptions): Promise<Runtime> => {
  const auditOnly = await readAuditOnly();
  for (const project of auditOnly.values()) project.root = await realpath(project.root);
  const rt: Runtime = {
    opts,
    debounce: opts.debounceMs ?? 200,
    report: (cause: unknown): void => (opts.onError ?? stderr)(cause instanceof Error ? cause : new Error(String(cause))),
    projects: new Map<string, Watched>(),
    auditOnly,
    excludedRepos: new Set([...auditOnly.values()].map(({ root }) => commonDir(root))),
    indexes: new Map<string, Index>(),
    state: await readState(),
    settings: readWatchSettings(),
    startedAt: now(),
    running: undefined,
    trustSigners: join(opts.wardenRoot, TRUST_SIGNERS),
    verified: new Set<string>(),
    evidenceMergedSinceStart: new Set<string>(),
    stopped: false,
    scanQueue: Promise.resolve(),
    rootDiscovery: new Set(),
    discoveries: new Map<string, Promise<void>>(),
    audits: new Map(),
    auditErrors: new Map<string, string>(),
  };
  if (forgetExcluded(rt)) saveState(rt);
  rt.running = await runningVersion(opts.wardenRoot);
  return rt;
};

interface Handles {
  evidenceWatcher: FSWatcher;
  interval: NodeJS.Timeout;
}

const rescan = async (rt: Runtime): Promise<void> => {
  for (const w of rt.projects.values()) w.filesChanged = true;
  await Promise.all([...rt.projects.values()].map((w) => scan(rt, w)));
  await Promise.all([...rt.projects.values()].map((w) => scan(rt, w)));
};

const settled = async (rt: Runtime): Promise<void> => {
  while (rt.rootDiscovery.size > 0 || rt.discoveries.size > 0 || [...rt.projects.values()].some((w) => w.scanning !== undefined || w.timer !== undefined)) await new Promise((r) => setTimeout(r, 20));
};

const stop = async (rt: Runtime, { evidenceWatcher, interval }: Handles): Promise<void> => {
  rt.stopped = true;
  clearInterval(interval);
  for (const { abort } of rt.audits.values()) abort.abort();
  await Promise.all([...rt.audits.values()].map(({ done }) => done));
  await Promise.allSettled(rt.rootDiscovery);
  await Promise.all(rt.discoveries.values());
  evidenceWatcher.close();
  for (const w of rt.projects.values()) {
    clearTimeout(w.timer);
    w.timer = undefined;
    for (const watcher of w.watchers.values()) watcher.close();
  }
  await Promise.all([...rt.projects.values()].map((w) => w.scanning));
  const beat = await readHeartbeat();
  if (beat?.pid === process.pid && beat.port === rt.opts.port) await rm(heartbeatFile(), { force: true });
};

const daemonOf = (rt: Runtime, handles: Handles): Daemon => ({
  projects: rt.projects,
  auditOnly: rt.auditOnly,
  startedAt: rt.startedAt,
  get watchSettings(): WatchSettings { return rt.settings; },
  addWatch: (path: string) => addWatch(rt, path),
  setWatch: (project: string, watching: boolean) => setWatch(rt, project, watching),
  withEnrollmentAudit: <T>(project: string, action: (signal: AbortSignal) => Promise<T>): Promise<T> => withEnrollmentAudit(rt, project, action),
  heartbeat: () => heartbeat(rt),
  discover: () => discover(rt),
  rescan: () => rescan(rt),
  settled: () => settled(rt),
  stop: () => stop(rt, handles),
});

export async function startWatching(opts: DaemonOptions): Promise<Daemon> {
  const rt = await runtimeOf(opts);
  const evidenceWatcher = await followEvidence(rt);
  await tick(rt);
  auditEnrolled(rt);
  const interval = setInterval(() => {
    void tick(rt).catch(rt.report);
    discoverInBackground(rt);
    auditEnrolled(rt);
  }, opts.intervalMs ?? HEARTBEAT_MS);
  return daemonOf(rt, { evidenceWatcher, interval });
}
