import { rm } from "../io/sinks/files.js";
import { join } from "node:path";
import { type Subscription, filter, firstValueFrom } from "rxjs";
import { canonicalCheckout, runningVersion } from "./sources/watch-targets.js";
import { clockTicks } from "./sources/clock.js";
import { commonDir } from "./changed.js";
import { addWatch, auditEnrolled, followEvidence, setWatch, withEnrollmentAudit } from "./daemon-audit.js";
import { type Daemon, type DaemonOptions, type Runtime, type Watched, isPaused, saveState } from "./daemon-runtime.js";
import { type Detection, type Index, HEARTBEAT_MS, heartbeatFile, now, readAuditOnly, readHeartbeat, readState } from "./daemon-state.js";
import { discover, discoverInBackground, heartbeat, scan, tick } from "./daemon-watching.js";
import { TRUST_SIGNERS } from "./trust.js";
import { type WatchSettings, readWatchSettings } from "./watch-settings.js";

const stderr = (e: Error): void => {
  process.stderr.write(`${e.message}\n`);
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
  const enrollments = await readAuditOnly();
  const auditOnly = new Map([...enrollments].filter(([, entry]) => !entry.keepLocal));
  for (const project of enrollments.values()) project.root = await firstValueFrom(canonicalCheckout(project.root));
  const auditRepos = new Map([...enrollments.values()].map(({ project, root }) => [project, commonDir(root)]));
  const rt: Runtime = {
    opts,
    debounce: opts.debounceMs ?? 200,
    report: (cause: unknown): void => (opts.onError ?? stderr)(cause instanceof Error ? cause : new Error(String(cause))),
    projects: new Map<string, Watched>(),
    enrollments,
    auditOnly,
    excludedRepos: new Set([...auditOnly.values()].map(entry => commonDir(entry.root))),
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
    auditRepos,
    auditAlerts: new Map<string, Detection>(),
  };
  if (forgetExcluded(rt)) saveState(rt);
  rt.running = await firstValueFrom(runningVersion(opts.wardenRoot));
  return rt;
};

interface Handles {
  evidenceWatcher: Subscription;
  ticks: Subscription;
}

const rescan = async (rt: Runtime): Promise<void> => {
  for (const w of rt.projects.values()) w.filesChanged = true;
  await Promise.all([...rt.projects.values()].map((w) => scan(rt, w)));
  await Promise.all([...rt.projects.values()].map((w) => scan(rt, w)));
};

const isSettled = (rt: Runtime): boolean =>
  rt.rootDiscovery.size === 0 && rt.discoveries.size === 0 && [...rt.projects.values()].every((w) => w.scanning === undefined && w.timer === undefined);

const settled = async (rt: Runtime): Promise<void> => {
  if (!isSettled(rt)) await firstValueFrom(clockTicks(20).pipe(filter(() => isSettled(rt))));
};

const stop = async (rt: Runtime, { evidenceWatcher, ticks }: Handles): Promise<void> => {
  rt.stopped = true;
  ticks.unsubscribe();
  for (const { abort } of rt.audits.values()) abort.abort();
  await Promise.all([...rt.audits.values()].map(({ done }) => done));
  await Promise.allSettled(rt.rootDiscovery);
  await Promise.all(rt.discoveries.values());
  evidenceWatcher.unsubscribe();
  for (const w of rt.projects.values()) {
    w.timer?.unsubscribe();
    w.timer = undefined;
    for (const watcher of w.watchers.values()) watcher.unsubscribe();
  }
  await Promise.all([...rt.projects.values()].map((w) => w.scanning));
  const beat = await readHeartbeat();
  if (beat?.pid === process.pid && beat.port === rt.opts.port) await rm(heartbeatFile(), { force: true });
};

const daemonOf = (rt: Runtime, handles: Handles): Daemon => ({
  projects: rt.projects,
  auditOnly: rt.auditOnly,
  auditAlerts: rt.auditAlerts,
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
  const ticks = clockTicks(opts.intervalMs ?? HEARTBEAT_MS).subscribe(() => {
    void tick(rt).catch(rt.report);
    discoverInBackground(rt);
    auditEnrolled(rt);
  });
  return daemonOf(rt, { evidenceWatcher, ticks });
}
