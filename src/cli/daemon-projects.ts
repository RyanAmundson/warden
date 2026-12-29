import { retainedEvidenceReader } from "../runner/evidence-reader.js";
import { fileStatus } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { dirname, join } from "node:path";
import { UNWIRED } from "../runner/daemon-alerts.js";
import { type AuditOnlyProject, type Detection } from "../runner/daemon-state.js";
import { type Daemon } from "../runner/daemon-runtime.js";
import { type Evidence } from "../runner/evidence.js";
import { resourceAlerts } from "./resource-discipline.js";
import { runStatus } from "./daemon-runs.js";
import { HttpError } from "./daemon-http.js";
import { PackSettingsError } from "./pack-settings.js";
import { runRecords } from "./runs.js";

export interface ProjectEntry {
  project: string;
  roots: string[];
  repositories: RepositoryEntry[];
  auditOnly?: AuditOnlyProject;
}

interface RepositoryEntry {
  repo: string;
  roots: string[];
  openAlerts: number;
}

export const projectsOf = (daemon: Daemon): ProjectEntry[] => {
  const byName = new Map<string, Map<string, RepositoryEntry>>();
  for (const w of daemon.projects.values()) {
    const repositories = byName.get(w.project) ?? new Map<string, RepositoryEntry>();
    const entry = repositories.get(w.repo) ?? { repo: w.repo, roots: [], openAlerts: 0 };
    entry.roots.push(w.root);
    entry.openAlerts += w.open.size;
    repositories.set(w.repo, entry);
    byName.set(w.project, repositories);
  }
  const watched: ProjectEntry[] = [...byName].map(([project, repos]) => {
    const repositories = [...repos.values()];
    return { project, roots: repositories.flatMap((r) => r.roots), repositories };
  });
  for (const auditOnly of daemon.auditOnly.values()) {
    if (!daemon.watchSettings.paused.includes(auditOnly.project)) watched.push({ project: auditOnly.project, roots: [], repositories: [], auditOnly });
  }
  return watched.sort((a, b) => a.project.localeCompare(b.project));
};

interface ProjectEvidence {
  scope: string;
  events: Evidence[];
  runs: Evidence[];
  reports: Set<string>;
}

const auditEvidence = ({ root, ref }: AuditOnlyProject, events: Evidence[]) => events.filter((run) =>
  run.root === root && run.ref === ref && (run.trigger === "main audit" || run.trigger === "pack activation"));

export function dashboardEvidence() {
  const reader = retainedEvidenceReader();
  const active = new Set<string>();
  const snapshot = (project: string) => reader(project, active.has(project));
  const snapshots = new WeakMap<Evidence[], ProjectEvidence>();
  const additions = new WeakMap<Evidence[], { previous: WeakRef<Evidence[]>; added: Evidence[] }>();
  const appendRuns = (last: ProjectEvidence | undefined, added: Evidence[]) => {
    if (last === undefined) return added;
    if (added.length === 0) return last.runs;
    const runs = [...last.runs, ...added];
    additions.set(runs, { previous: new WeakRef(last.runs), added });
    return runs;
  };
  const matching = (raw: Evidence[], scope: string) => {
    const found = snapshots.get(raw);
    return found?.scope === scope ? found : undefined;
  };
  const incomingEvents = (raw: Evidence[], scope: string, delta?: { previous: Evidence[]; events: Evidence[] }) => {
    const last = delta ? matching(delta.previous, scope) : undefined;
    return { last, incoming: last && delta ? delta.events : raw };
  };
  const forProject = ({ project, auditOnly }: ProjectEntry) => {
    const { events: raw, delta } = snapshot(project);
    const scope = auditOnly === undefined ? "" : `${auditOnly.root}\0${auditOnly.ref}`;
    const known = matching(raw, scope);
    if (known) return known;
    const { last, incoming } = incomingEvents(raw, scope, delta);
    const fresh = auditOnly ? auditEvidence(auditOnly, incoming) : incoming;
    const events = auditOnly ? [...(last?.events ?? []), ...fresh] : raw;
    const reports = last?.reports ?? new Set<string>();
    const runs = appendRuns(last, runRecords(fresh, reports));
    const next = { scope, events, runs, reports };
    snapshots.set(raw, next);
    return next;
  };
  const track = (project: string, watched: boolean): void => {
    if (watched) active.add(project);
    else {
      active.delete(project);
      reader.forget(project);
    }
  };
  return { read: (project: string) => snapshot(project).events, forProject, additions, track };
}

const isPresent = (path: string): Promise<boolean> => firstValueFrom(fileStatus(path)).then(() => true, () => false);

const withConfig = async (roots: string[]): Promise<string[]> => {
  const found: string[] = [];
  for (const root of roots) {
    if (await isPresent(join(root, ".warden", "config.yaml"))) found.push(root);
  }
  return found;
};

export const projectCheckout = async (daemon: Daemon, entry: ProjectEntry, url: URL): Promise<string> => {
  if (entry.auditOnly !== undefined) throw new HttpError(409, "This project audits a published ref and has no watched checkouts.", "open GET /api/runs or GET /api/failures for the published audit");
  const selected = url.searchParams.get("root");
  if (selected !== null && !entry.roots.includes(selected)) {
    throw new PackSettingsError(404, "This checkout is not watched for the selected project.");
  }
  const roots = await withConfig(entry.roots);
  const root = selected ?? roots.find((path) => daemon.projects.get(path)?.repo === join(path, ".git")) ?? roots[0];
  if (!root || !roots.includes(root)) throw new PackSettingsError(409, "The selected project's config is unavailable. Reload the project list.");
  return root;
};

export const projectPolicyRoot = async (daemon: Daemon, entry: ProjectEntry): Promise<string> => {
  const primary = await withConfig([...new Set(entry.repositories.map(({ repo }) => dirname(repo)))]);
  const registered = await withConfig(daemon.watchSettings.added.filter(({ project, root }) => project === entry.project && entry.roots.includes(root)).map(({ root }) => root));
  const preferred = primary.filter((root) => registered.some((added) => daemon.projects.get(added)?.repo === join(root, ".git")));
  const [only, ...others] = preferred.length > 0 ? preferred : primary.length > 0 ? primary : [...new Set(registered.length > 0 ? registered : await withConfig(entry.roots))];
  if (others.length === 0 && only !== undefined) return only;
  throw new PackSettingsError(409, others.length === 0 ? "The project has no readable Warden configuration." : "Multiple repositories use this Warden project name. Give each repository a distinct project name.");
};

export const signingEntry = (daemon: Daemon, url: URL): AuditOnlyProject => {
  const entry = daemon.auditOnly.get(url.searchParams.get("project") ?? "");
  if (entry === undefined) throw new PackSettingsError(404, "Select a project with a published audit.");
  return entry;
};

export const dashboardAlerts = (daemon: Daemon, project?: string, repo?: string): Detection[] => {
  const asked = (found: { project: string; repo: string }): boolean => (project === undefined || found.project === project) && (repo === undefined || found.repo === repo);
  return [...[...daemon.projects.values()].filter(asked).flatMap((w) => [...w.open.values()]), ...[...daemon.auditAlerts.values()].filter(asked)];
};

export const dashboardProjects = (daemon: Daemon, entries: ProjectEntry[], view: string | null, evidence: ReturnType<typeof dashboardEvidence>): unknown => {
  if (view === "cards") {
    return { projects: entries.map((entry) => projectCard(daemon, entry, evidence.forProject(entry).runs.at(-1))) };
  }
  if (view === "run-context" || view === "status") {
    return { projects: entries.map((entry) => {
      const { mode, lastMainAudit, mainAuditRuns } = summaryOf(entry, evidence.forProject(entry).runs);
      return view === "run-context"
        ? { project: entry.project, mode, ...projectAlertSummary(daemon, entry) }
        : {
          project: entry.project,
          lastMainAudit: lastMainAudit === null ? null : auditRow(lastMainAudit),
          mainAuditRuns: mainAuditRuns.map(auditRow),
        };
    }) };
  }
  return { projects: entries.map((entry) => projectSummary(daemon, entry, evidence.forProject(entry).runs)) };
};
const runSummary = (run: Evidence | undefined): Evidence | null => {
  if (run?.report === undefined) return run ?? null;
  const { failures: _failures, ...summary } = run;
  return summary;
};

const modeOf = (runs: Evidence[]): "enforce" | "audit" | null => {
  const last = runs.filter((run) => run.trigger !== "audit" && run.trigger !== "main audit" && run.steps?.["tools-ready"] !== undefined).at(-1);
  return last === undefined ? null : last.mode ?? "enforce";
};

const mainRunsOf = (p: ProjectEntry, runs: Evidence[]): Evidence[] => p.auditOnly === undefined
  ? runs.filter((run) => run.trigger === "main audit" && run.root !== undefined && p.roots.includes(run.root))
  : runs.filter((run) => run.trigger === "main audit" && run.report === undefined);

const projectAlertSummary = (daemon: Daemon, p: ProjectEntry) => ({
  openAlerts: p.repositories.reduce((sum, r) => sum + r.openAlerts, resourceAlerts(daemon, p.project).length + (daemon.auditAlerts.has(p.project) ? 1 : 0)),
  unwired: [...new Map(dashboardAlerts(daemon, p.project).filter((d) => UNWIRED.has(d.detail)).map((d) => [`${d.repo}\0${d.detail}\0${d.file}`, d])).values()],
});

const historySummary = (p: ProjectEntry, runs: Evidence[]) => {
  const mainRuns = mainRunsOf(p, runs);
  const latestReports = new Map(runs.flatMap((run) => run.report === undefined ? [] : [[run.report.adapter, run]]));
  const latest = mainRuns.at(-1);
  const revisionRuns = mainRuns.filter((run) => run.commit === latest?.commit && run.ref === latest?.ref && run.root === latest?.root);
  return {
    lastRun: runSummary(runs.at(-1)),
    lastMainAudit: latest ?? null,
    mainReports: [...latestReports.values()].map(runSummary),
    mainAuditRuns: ["edit", "boundary"].flatMap((tier) => revisionRuns.filter((run) => run.tier === tier).slice(-1)),
    mode: p.auditOnly === undefined ? modeOf(runs) : "audit",
  };
};

const cachedSummaries = new WeakMap<Evidence[], { scope: string; summary: ReturnType<typeof historySummary> }>();
const summaryOf = (p: ProjectEntry, runs: Evidence[]) => {
  const scope = JSON.stringify(p.auditOnly ? p.auditOnly.root : p.roots);
  let cached = cachedSummaries.get(runs);
  if (cached?.scope !== scope) {
    cached = { scope, summary: historySummary(p, runs) };
    cachedSummaries.set(runs, cached);
  }
  return cached.summary;
};
const projectSummary = (daemon: Daemon, p: ProjectEntry, runs: Evidence[]) => ({
  ...p, ...summaryOf(p, runs), ...projectAlertSummary(daemon, p),
});

const auditRow = ({ at, run, trigger, outcome, result, alert, ref, tier }: Evidence) => ({
  at, run, trigger, outcome, result, alert, ref, tier,
});

export const projectCard = (daemon: Daemon, entry: ProjectEntry, lastRun: Evidence | undefined) => ({
  project: entry.project,
  auditOnly: entry.auditOnly,
  lastRun: lastRun === undefined ? null : runStatus(lastRun),
  ...projectAlertSummary(daemon, entry),
});
