import { firstValueFrom } from "rxjs";
import { join } from "node:path";
import { nextEventLoopTurn } from "./sources/event-loop.js";
import { afterDelay } from "./sources/clock.js";
import { CHAT_GLOSSARY } from "../compiler/emit.js";
import { commonDir, worktrees } from "./changed.js";
import { discoverRoots } from "./daemon-alerts.js";
import { scanRoot } from "./daemon-findings.js";
import { type Detection, type Heartbeat, heartbeatFile, now } from "./daemon-state.js";
import { type Runtime, type Watched, active, exists, isPaused, projectOf, saveState, subscribeToDirectory, watchSpecs } from "./daemon-runtime.js";
import { appendEvidence, writeAtomic } from "./evidence.js";

const SELF_CHECK_MARKER = ".warden-self-check";

const key = (d: { root?: string; file?: string; detail?: string }): string => `${d.root ?? ""}\0${d.file ?? ""}\0${d.detail ?? ""}`;

export const schedule = (rt: Runtime, w: Watched): void => {
  if (!active(rt, w)) return;
  w.timer?.unsubscribe();
  w.timer = afterDelay(rt.debounce).subscribe(() => {
    w.timer = undefined;
    void scan(rt, w);
  });
};

const ensureWatchers = async (rt: Runtime, w: Watched): Promise<boolean> => {
  const had = w.watchers.size;
  for (const spec of w.specs) {
    if (w.watchers.has(spec.path) || !(await exists(spec.path))) continue;
    if (!active(rt, w)) return false;
    if (w.watchers.has(spec.path)) continue;
    const watcher = subscribeToDirectory(spec.path, spec.recursive, ({ name }) => {
      if (spec.accept !== undefined && (name === null || !spec.accept(name))) return;
      if (spec.changes === true && name !== null && !name.includes(".warden-tmp-")) w.changes.add(`.warden/${name}`);
      w.filesChanged = true;
      schedule(rt, w);
    }, () => {
      w.watchers.delete(spec.path);
      w.filesChanged = true;
      schedule(rt, w);
    });
    w.watchers.set(spec.path, watcher);
  }
  return w.watchers.size > had;
};

const announce = (rt: Runtime, w: Watched, found: Detection[]): Map<string, Detection> => {
  const current = new Map(found.map((d) => [key(d), d]));
  for (const [k, d] of current) {
    if (w.open.has(k)) continue;
    appendEvidence(w.project, { at: now(), kind: "tampered", trigger: "daemon", root: w.root, repo: w.repo, file: d.file, detail: d.detail, next: d.next });
    rt.opts.onDetection?.(d);
  }
  return current;
};

const settleFindings = (rt: Runtime, w: Watched, found: Detection[]): void => {
  if (!active(rt, w)) return;
  const previous = w.open;
  w.open = announce(rt, w, found);
  if ([...previous.keys()].some((key) => !w.open.has(key))) rt.opts.onAlerts?.(w.project);
  (rt.state.roots[w.root] ??= { open: [] }).open = [...w.open.values()];
  saveState(rt);
};

const scanOnce = async (rt: Runtime, w: Watched): Promise<void> => {
  if (!active(rt, w)) return;
  await firstValueFrom(nextEventLoopTurn());
  if (!active(rt, w)) return;
  const present = await exists(w.root);
  if (!active(rt, w)) return;
  if (!present) {
    drop(rt, w);
    return;
  }
  await ensureWatchers(rt, w);
  if (!active(rt, w)) return;
  for (const file of w.changes) appendEvidence(w.project, { at: now(), kind: "change", trigger: "daemon", root: w.root, file });
  w.changes.clear();
  settleFindings(rt, w, await scanRoot(rt, w));
};

const settleScan = (rt: Runtime, w: Watched): void => {
  w.scanning = undefined;
  if (w.again === true && active(rt, w)) {
    w.again = false;
    void scan(rt, w);
  }
};

export const scan = (rt: Runtime, w: Watched): Promise<void> => {
  if (w.scanning !== undefined) {
    w.again = true;
    return w.scanning;
  }
  w.scanning = rt.scanQueue
    .then(() => scanOnce(rt, w))
    .catch(rt.report)
    .finally(() => settleScan(rt, w));
  rt.scanQueue = w.scanning;
  return w.scanning;
};

export const drop = (rt: Runtime, w: Watched): void => {
  w.timer?.unsubscribe();
  w.timer = undefined;
  for (const watcher of w.watchers.values()) watcher.unsubscribe();
  rt.projects.delete(w.root);
  rt.opts.onProjects?.(w.project);
  delete rt.state.roots[w.root];
  saveState(rt);
  const next = [...rt.projects.values()].find((x) => x.repo === w.repo);
  if (next !== undefined) schedule(rt, next);
};

const prepareGlossary = async (rt: Runtime, root: string): Promise<void> => {
  if (await exists(join(root, CHAT_GLOSSARY))) {
    const { prepareReviewers } = await import("../glossary/readiness.js");
    const state = await prepareReviewers();
    if (!state.ready.length) rt.report(new Error(state.issues.join(" ")));
  }
};

const watchRoot = async (rt: Runtime, root: string): Promise<void> => {
  if (rt.projects.has(root)) return;
  const repo = commonDir(root);
  if (rt.excludedRepos.has(repo)) return;
  const project = await projectOf(root);
  if (rt.auditOnly.has(project) || isPaused(rt, project)) return;
  const specs = await watchSpecs(root, repo);
  if (rt.stopped || isPaused(rt, project) || rt.projects.has(root)) return;
  const saved = rt.state.roots[root]?.open ?? [];
  const w: Watched = { root, project, repo, specs, open: new Map(saved.map((d) => [key(d), d])), watchers: new Map(), changes: new Set(), filesChanged: true, recordFound: [] };
  registerRoot(rt, w);
  void scan(rt, w);
  await prepareGlossary(rt, root);
};

const registerRoot = (rt: Runtime, watched: Watched): void => {
  rt.projects.set(watched.root, watched);
  rt.opts.onProjects?.(watched.project);
};

const worktreeRoots = async (rt: Runtime, repo: string): Promise<string[]> => {
  try {
    const present: string[] = [];
    for (const { path } of await worktrees(repo)) {
      if (await exists(join(path, ".warden/config.yaml")) && !(await exists(join(path, SELF_CHECK_MARKER)))) present.push(path);
    }
    return present;
  } catch (cause) {
    rt.report(cause);
    return [];
  }
};

const watchRoots = async (rt: Runtime, roots: Iterable<string>): Promise<void> => {
  for (const root of roots) {
    if (rt.stopped) return;
    try {
      if (!rt.projects.has(root) && await exists(join(root, ".warden/config.yaml"))) await watchRoot(rt, root);
    } catch (cause) {
      rt.report(cause);
    }
  }
};

export const discoverCheckouts = (rt: Runtime): Promise<void> => {
  const known = new Set([...discoverRoots(rt.auditOnly), ...Object.keys(rt.state.roots), ...rt.settings.added.map(({ root }) => root)]);
  for (const entry of rt.enrollments.values()) if (entry.keepLocal) known.add(entry.root);
  const run = watchRoots(rt, known).finally(() => rt.rootDiscovery.delete(run));
  rt.rootDiscovery.add(run);
  return run;
};

export const discoverWorktrees = (rt: Runtime): Promise<void> => {
  if (rt.stopped) return Promise.resolve();
  const repositories = new Set([...rt.projects.values()].map((w) => w.repo));
  return Promise.all([...repositories].map((repo) => {
    const pending = rt.discoveries.get(repo);
    if (pending !== undefined) return pending;
    const discovery = worktreeRoots(rt, repo)
      .then((roots) => watchRoots(rt, roots))
      .finally(() => { rt.discoveries.delete(repo); });
    rt.discoveries.set(repo, discovery);
    return discovery;
  })).then(() => {});
};

export const discover = async (rt: Runtime): Promise<void> => {
  if (rt.stopped) return;
  await discoverCheckouts(rt);
  await discoverWorktrees(rt);
};

export const discoverInBackground = (rt: Runtime): void => {
  void discover(rt).catch(rt.report);
};

export const heartbeat = (rt: Runtime): Heartbeat => {
  const beat = { pid: process.pid, at: now(), startedAt: rt.startedAt, port: rt.opts.port };
  writeAtomic(heartbeatFile(), `${JSON.stringify(beat)}\n`);
  return beat;
};

export const tick = async (rt: Runtime): Promise<void> => {
  try {
    heartbeat(rt);
  } catch (cause) {
    rt.report(cause);
  }
  for (const w of [...rt.projects.values()]) {
    const present = await exists(w.root);
    if (!active(rt, w)) continue;
    if (!present) {
      if (w.scanning === undefined) drop(rt, w);
      continue;
    }
    try {
      if (await ensureWatchers(rt, w)) {
        w.filesChanged = true;
        schedule(rt, w);
      }
    } catch (cause) {
      rt.report(cause);
    }
  }
};
