import { wardenVersion } from "../compiler/compile.js";
import { type Daemon } from "../runner/daemon-runtime.js";
import { type Detection, HEARTBEAT_MS, STALE_MS, heartbeatFile, readHeartbeat } from "../runner/daemon-state.js";
import { UNWIRED } from "../runner/daemon-alerts.js";
import { enrollmentPolicyDir } from "../runner/enrollment-record.js";
import { withInputEvidence, type Evidence, readEvidence } from "../runner/evidence.js";
import { HttpError } from "./daemon-http.js";
import { type ProjectEntry, projectCheckout, projectEvidence, projectPolicyRoot, projectsOf, signingEntry } from "./daemon-projects.js";
import { enrollmentReview } from "./enrollment-signing.js";
import { ACTIVATABLE_PACK, packActivation } from "./pack-activation.js";
import { packSettings } from "./pack-settings.js";
import { bundledPackCatalog, bundledRuleCatalog } from "./packs.js";
import { currentRuleDetails, projectFailures, runEvidence } from "./run-evidence.js";
import { runRecords } from "./runs.js";
import { recordingOf } from "./video.js";
import { BANDS, packViolations } from "./view-packs.js";
import { bandCounts } from "./view-determinism.js";
import { loadView } from "./view.js";

interface Api {
  daemon: Daemon;
  wardenRoot: string;
  url: URL;
  projects: ProjectEntry[];
}

type Handler = (api: Api) => unknown;

const pick = ({ url, projects }: Api): ProjectEntry => {
  const name = url.searchParams.get("project");
  if (name === null) throw new HttpError(400, `${url.pathname} needs ?project=<name>`, `add ?project= with a name from GET /api/projects`);
  const found = projects.find((p) => p.project === name);
  if (found === undefined) throw new HttpError(404, `the daemon watches no project named ${name}`, "pick a project name from GET /api/projects");
  return found;
};

const openAlerts = (daemon: Daemon, project?: string, repo?: string): Detection[] => [...daemon.projects.values()]
  .filter((w) => (project === undefined || w.project === project) && (repo === undefined || w.repo === repo))
  .flatMap((w) => [...w.open.values()]);

const health = async ({ daemon, wardenRoot, projects }: Api): Promise<unknown> => {
  const beat = await readHeartbeat();
  return { status: "ok", pid: process.pid, version: await wardenVersion(wardenRoot), startedAt: daemon.startedAt, heartbeatAt: beat?.at ?? null, heartbeatFile: heartbeatFile(), intervalMs: HEARTBEAT_MS, staleAfterMs: STALE_MS, port: beat?.port ?? null, projects: projects.length, openAlerts: openAlerts(daemon).length };
};

const projectsRoute = (api: Api): unknown => {
  const { daemon, projects, url } = api;
  if (url.searchParams.get("view") === "directory") return { projects };
  const entries = url.searchParams.has("project") ? [pick(api)] : projects;
  if (url.searchParams.get("view") === "cards") {
    return { projects: entries.map((entry) => projectCard(daemon, entry, runRecords(projectEvidence(entry)).at(-1))) };
  }
  return { projects: entries.map((entry) => projectSummary(daemon, entry)) };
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
  openAlerts: p.repositories.reduce((sum, r) => sum + r.openAlerts, 0),
  unwired: [...new Map(openAlerts(daemon, p.project).filter((d) => UNWIRED.has(d.detail)).map((d) => [`${d.repo}\0${d.detail}\0${d.file}`, d])).values()],
});

const projectSummary = (daemon: Daemon, p: ProjectEntry) => {
  const runs = runRecords(projectEvidence(p));
  const mainRuns = mainRunsOf(p, runs);
  const latestReports = new Map(runs.flatMap((run) => run.report === undefined ? [] : [[run.report.adapter, run]]));
  const latest = mainRuns.at(-1);
  const revisionRuns = mainRuns.filter((run) => run.commit === latest?.commit && run.ref === latest?.ref && run.root === latest?.root);
  return {
    ...p,
    lastRun: runSummary(runs.at(-1)),
    lastMainAudit: latest ?? null,
    mainReports: [...latestReports.values()].map(runSummary),
    mainAuditRuns: ["edit", "boundary"].flatMap((tier) => revisionRuns.filter((run) => run.tier === tier).slice(-1)),
    mode: p.auditOnly === undefined ? modeOf(runs) : "audit",
    ...projectAlertSummary(daemon, p),
  };
};

const runStatus = ({ at, run, trigger, outcome, result, alert, mode, exit, steps }: Evidence) => ({
  at, run, trigger, outcome, result, alert, mode, exit, steps,
});

const projectCard = (daemon: Daemon, entry: ProjectEntry, lastRun: Evidence | undefined) => ({
  project: entry.project,
  auditOnly: entry.auditOnly,
  lastRun: lastRun === undefined ? null : runStatus(lastRun),
  ...projectAlertSummary(daemon, entry),
});

const recentRun = (record: Evidence) => ({
  ...runStatus(record),
  tier: record.tier, root: record.root, attemptedRoot: record.attemptedRoot, ref: record.ref,
  file: record.file, files: record.files, ms: record.ms, ratchet: record.ratchet,
  failures: record.failures?.slice(0, 1),
});

const OVERVIEW_RUN_LIMIT = 50;
const overview = ({ daemon, projects }: Api): unknown => {
  const candidates: { project: string; run: Evidence }[] = [];
  const summaries = projects.map((entry) => {
    const runs = runRecords(projectEvidence(entry));
    for (const run of runs.slice(-OVERVIEW_RUN_LIMIT).reverse()) candidates.push({ project: entry.project, run });
    return projectCard(daemon, entry, runs.at(-1));
  });
  const recent = new Map<string, ReturnType<typeof recentRun>[]>();
  candidates.sort((a, b) => b.run.at.localeCompare(a.run.at));
  for (const { project, run } of candidates.slice(0, OVERVIEW_RUN_LIMIT)) {
    const group = recent.get(project) ?? [];
    group.push(recentRun(run));
    recent.set(project, group);
  }
  return { projects: summaries, runs: Object.fromEntries(recent), tamper: { open: openAlerts(daemon) } };
};

type CheckResult = { at: string; run?: string; status: string };

const statusesOf = (run: Evidence) => ({
  failures: new Set([...(run.failedRules ?? []), ...(run.failures ?? []).map(({ guardrail }) => guardrail)]),
  killed: new Set(run.killedRules),
  errored: new Set(run.erroredRules),
});

const statusOf = (id: string, { failures, killed, errored }: ReturnType<typeof statusesOf>): string =>
  errored.has(id) ? "Could not run" : killed.has(id) ? "Timed out" : failures.has(id) ? "Findings" : "Passed";

function recordOutcomes(run: Evidence, results: Map<string, CheckResult>): void {
  const labels = { pass: "Passed", fail: "Findings", error: "Could not run", killed: "Timed out", "not-applicable": "Not applicable", "needs-input": "Needs input" };
  for (const [id, outcome] of Object.entries(run.ruleOutcomes ?? {})) {
    results.set(id, { at: run.at, ...(run.run ? { run: run.run } : {}), status: labels[outcome.status], ...(outcome.reason ? { reason: outcome.reason } : {}) });
  }
}

const checkResults = (runs: Evidence[]): Map<string, CheckResult> => {
  const results = new Map<string, CheckResult>();
  for (const run of runs) {
    if (run.ruleOutcomes && (run.outcome === "ran" || run.outcome === "empty")) {
      recordOutcomes(run, results);
      continue;
    }
    if (run.outcome !== "ran") continue;
    const status = statusesOf(run);
    for (const id of new Set([...Object.keys(run.rules ?? {}), ...status.failures, ...status.killed, ...status.errored])) {
      results.set(id, { at: run.at, ...(run.run === undefined ? {} : { run: run.run }), status: statusOf(id, status) });
    }
  }
  return results;
};

const projectChecks = async (api: Api): Promise<unknown> => {
  const entry = pick(api);
  const { daemon, wardenRoot } = api;
  const enrollment = entry.auditOnly;
  const root = enrollment?.root ?? await projectPolicyRoot(daemon, entry);
  const settings = await packSettings(root, entry.project, wardenRoot, enrollment && enrollmentPolicyDir(enrollment.dir));
  const { root: _root, ...packs } = settings;
  return {
    ...packs,
    results: Object.fromEntries(checkResults(runRecords(projectEvidence(entry)))),
    bands: BANDS,
    needsSignature: enrollment !== undefined,
    ...(enrollment === undefined ? {} : { activatablePack: ACTIVATABLE_PACK }),
  };
};

const limitOf = (url: URL): number => {
  const asked = url.searchParams.get("limit");
  const limit = Number(asked ?? "20");
  if (!Number.isInteger(limit) || limit < 1) throw new HttpError(400, `limit must be a positive integer, not ${asked}`, "pass ?limit= with a positive integer");
  return limit;
};

const askedRun = (url: URL, records: Evidence[]): string | null => url.searchParams.get("run") ?? (url.searchParams.has("detail") ? records.at(-1)?.run ?? null : null);

const withVideo = (project: string) => (run: Evidence) => {
  const video = run.run === undefined ? undefined : recordingOf(project, run.run);
  return video === undefined ? run : { ...run, video };
};

const ruleDetailsOf = async ({ wardenRoot }: Api, entry: ProjectEntry, detail: ReturnType<typeof runEvidence>, run: Evidence | undefined): Promise<ReturnType<typeof currentRuleDetails>> => {
  const { project } = entry;
  const enrollment = entry.auditOnly;
  const root = run?.root;
  if (detail === undefined || run === undefined || run.report !== undefined || root === undefined || (enrollment === undefined && !entry.roots.includes(root))) return undefined;
  return currentRuleDetails(run, detail.findings, { project, root, wardenRoot, ...(enrollment === undefined ? {} : { policyDir: enrollmentPolicyDir(enrollment.dir) }) });
};

const runsRoute = async (api: Api): Promise<unknown> => {
  const entry = pick(api);
  const { project } = entry;
  const { url } = api;
  const limit = limitOf(url);
  const evidence = projectEvidence(entry);
  const records = runRecords(evidence);
  const id = askedRun(url, records);
  const detail = id === null ? undefined : runEvidence(evidence, id, limit);
  const runs = id === null ? records.slice(-limit).reverse() : (detail?.runs ?? []);
  const ruleDetails = await ruleDetailsOf(api, entry, detail, detail?.runs[0]);
  return { project, ...detail, ...(ruleDetails === undefined ? {} : { currentRuleDetails: ruleDetails }), runs: runs.map((run) => withVideo(project)(run.run === id ? withInputEvidence(project, run) : run)) };
};

const projectAlerts = (api: Api): unknown => {
  const { daemon } = api;
  const { project } = pick(api);
  return { alerts: openAlerts(daemon, project) };
};

const failuresRoute = (api: Api): unknown => {
  const entry = pick(api);
  const { daemon } = api;
  const { project, roots, auditOnly } = entry;
  return { project, ...projectFailures(projectEvidence(entry), auditOnly === undefined ? roots : [auditOnly.root]), alerts: openAlerts(daemon, project) };
};

const checkout = async (api: Api) => {
  const entry = pick(api);
  const { daemon, wardenRoot, url } = api;
  const root = await projectCheckout(daemon, entry, url);
  return { project: entry.project, root, model: await loadView(root, wardenRoot) };
};

const layers = async (api: Api): Promise<unknown> => {
  const { project, root, model } = await checkout(api);
  const { wardenRoot, url } = api;
  const promoted = new Set(model.practices.filter((p) => p.promote).map((p) => p.practice));
  return {
    project,
    root,
    bands: BANDS.map((b) => ({ band: b.name.toLowerCase(), kinds: b.kinds.map((kind) => ({ kind, rules: model.layers.filter((r) => r.kind === kind).map((r) => ({ ...r, promote: promoted.has(r.practice) })) })) })),
    practices: model.practices,
    packs: model.packList,
    ...(url.searchParams.get("edit") === "1" ? { packSettings: await packSettings(root, project, wardenRoot) } : {}),
  };
};

const violations = async (api: Api): Promise<unknown> => {
  const { project, model } = await checkout(api);
  return {
    project,
    packs: packViolations(model).map((p) => ({ pack: p.label, baselined: p.old, new: p.fresh ?? null, lastRun: p.run === undefined ? null : { at: p.run.at, trigger: p.run.trigger ?? null, run: p.run.run ?? null }, guardrails: p.rows.map((r) => ({ guardrail: r.label.trim(), baselined: r.old, new: r.fresh ?? null })) })),
  };
};

const lastRan = (evidence: Evidence[]): Evidence | undefined => runRecords(evidence).filter((e) => e.outcome === "ran").at(-1);

const bandsOf = (run: Evidence): Record<string, number> => Object.fromEntries([...BANDS.map((b) => b.name.toLowerCase()), "unknown"].map((name, i) => [name, bandCounts(run)[i] ?? 0]));

const lastRunOf = (entry: ProjectEntry) => {
  const { project } = entry;
  const run = lastRan(projectEvidence(entry));
  return { project, run: run?.run ?? null, at: run?.at ?? null, counts: run === undefined ? null : bandsOf(run) };
};

const determinism = ({ projects }: Api): unknown => ({ projects: projects.map(lastRunOf) });

const recentTamper = (entries: ProjectEntry[], repo: string | undefined) => entries.flatMap((entry) => {
  const roots = new Set(entry.repositories.find((r) => r.repo === repo)?.roots);
  return readEvidence(entry.project).filter((e) => e.kind === "tampered" &&
    (repo === undefined || (e.repo === undefined ? e.root !== undefined && roots.has(e.root) : e.repo === repo)))
    .map((e) => ({ project: entry.project, ...e }));
});

const tamper = (api: Api): unknown => {
  const { daemon, url, projects } = api;
  const project = url.searchParams.get("project") ?? undefined;
  const repo = url.searchParams.get("repo") ?? undefined;
  const entries = project === undefined ? projects : [pick(api)];
  if (repo !== undefined && !entries.some((entry) => entry.repositories.some((r) => r.repo === repo))) {
    throw new HttpError(404, "the selected repository is not watched", "pick a repository from GET /api/projects");
  }
  const open = openAlerts(daemon, project, repo);
  const recent = recentTamper(entries, repo);
  return { open, recent: recent.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50) };
};

const routes: Record<string, Handler> = {
  "/api/health": health,
  "/api/pack-activation": ({ daemon, wardenRoot, url }) => packActivation(signingEntry(daemon, url), wardenRoot),
  "/api/enrollment-signing": ({ daemon, wardenRoot, url }) => enrollmentReview(signingEntry(daemon, url), wardenRoot),
  "/api/pack-catalog": ({ wardenRoot }) => bundledPackCatalog(wardenRoot),
  "/api/rule-catalog": ({ wardenRoot }) => bundledRuleCatalog(wardenRoot, ACTIVATABLE_PACK),
  "/api/watch": ({ daemon }) => daemon.watchSettings,
  "/api/projects": projectsRoute,
  "/api/overview": overview,
  "/api/project-checks": projectChecks,
  "/api/runs": runsRoute,
  "/api/project-alerts": projectAlerts,
  "/api/failures": failuresRoute,
  "/api/layers": layers,
  "/api/violations": violations,
  "/api/determinism": determinism,
  "/api/tamper": tamper,
};

export const route = async (daemon: Daemon, wardenRoot: string, url: URL): Promise<unknown> => {
  const handler = routes[url.pathname];
  if (handler === undefined) throw new HttpError(404, `no route ${url.pathname}`, "GET /api/health, /api/projects, /api/runs, /api/video, /api/failures, /api/layers, /api/violations, /api/determinism, /api/tamper, /api/watch, or /api/events");
  return handler({ daemon, wardenRoot, url, projects: projectsOf(daemon) });
};
