import { resourceAlerts, resourceReport } from "./resource-discipline.js";
import { wardenVersion } from "../compiler/compile.js";
import { type Daemon } from "../runner/daemon-runtime.js";
import { HEARTBEAT_MS, STALE_MS, heartbeatFile, readHeartbeat } from "../runner/daemon-state.js";
import { enrollmentPolicyDir } from "../runner/enrollment-record.js";
import type { Evidence } from "../runner/evidence.js";
import { basename, join } from "node:path";
import { worktrees } from "../runner/changed.js";
import { HttpError } from "./daemon-http.js";
import { dashboardProjects, dashboardAlerts, projectCard, type dashboardEvidence, type ProjectEntry, projectCheckout, projectPolicyRoot, projectsOf, signingEntry } from "./daemon-projects.js";
import { enrollmentReview } from "./enrollment-signing.js";
import { ACTIVATABLE_PACK, packActivation } from "./pack-activation.js";
import { packSettings, packSetup } from "./pack-settings.js";
import { bundledPackCatalog, bundledRuleCatalog } from "./packs.js";
import { projectFailures } from "./run-evidence.js";
import { historyRow, projectRuns, recentRun } from "./daemon-runs.js";
import { BANDS, packViolations } from "./view-packs.js";
import { bandCounts } from "./view-determinism.js";
import { loadPolicyView } from "./view.js";

interface Api {
  daemon: Daemon;
  wardenRoot: string;
  url: URL;
  projects: ProjectEntry[];
  evidence: ReturnType<typeof dashboardEvidence>;
}

type Handler = (api: Api) => unknown;

const pick = ({ url, projects }: Api): ProjectEntry => {
  const name = url.searchParams.get("project");
  if (name === null) throw new HttpError(400, `${url.pathname} needs ?project=<name>`, `add ?project= with a name from GET /api/projects`);
  const found = projects.find((p) => p.project === name);
  if (found === undefined) throw new HttpError(404, `the daemon watches no project named ${name}`, "pick a project name from GET /api/projects");
  return found;
};

const health = async ({ daemon, wardenRoot, projects }: Api): Promise<unknown> => {
  const beat = await readHeartbeat();
  return { status: "ok", pid: process.pid, version: await wardenVersion(wardenRoot), startedAt: daemon.startedAt, heartbeatAt: beat?.at ?? null, heartbeatFile: heartbeatFile(), intervalMs: HEARTBEAT_MS, staleAfterMs: STALE_MS, port: beat?.port ?? null, projects: projects.length, openAlerts: dashboardAlerts(daemon).length + resourceAlerts(daemon).length };
};

const projectsRoute = (api: Api): unknown => {
  const { daemon, projects, url, evidence } = api;
  const view = url.searchParams.get("view");
  if (view === "directory") return { projects };
  return dashboardProjects(daemon, url.searchParams.has("project") ? [pick(api)] : projects, view, evidence);
};

const OVERVIEW_RUN_LIMIT = 50;
const overview = ({ daemon, projects, evidence }: Api): unknown => {
  const candidates: { project: string; run: Evidence }[] = [];
  const summaries = projects.map((entry) => {
    const runs = evidence.forProject(entry).runs;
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
  return { projects: summaries, runs: Object.fromEntries(recent), tamper: { open: dashboardAlerts(daemon) } };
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

const cachedResults = new WeakMap<Evidence[], Map<string, Record<string, CheckResult>>>();
const inCheckout = (runs: Evidence[], root: string | undefined) => root === undefined ? runs : runs.filter((run) => run.root === root);
const resultsOf = (evidence: Api["evidence"], runs: Evidence[], root?: string) => {
  const key = root ?? "";
  const byRoot = cachedResults.get(runs) ?? new Map<string, Record<string, CheckResult>>();
  cachedResults.set(runs, byRoot);
  const cached = byRoot.get(key);
  if (cached !== undefined) return cached;
  const changes = evidence.additions.get(runs);
  const previous = changes?.previous.deref();
  const base = previous === undefined ? undefined : cachedResults.get(previous)?.get(key);
  const result = base === undefined || changes === undefined
    ? Object.fromEntries(checkResults(inCheckout(runs, root)))
    : { ...base, ...Object.fromEntries(checkResults(inCheckout(changes.added, root))) };
  byRoot.set(key, result);
  return result;
};

const FAILING = new Set(["Findings", "Could not run", "Timed out"]);
const checkoutCounts = (results: Record<string, CheckResult>) => ({
  checked: Object.keys(results).length,
  failing: Object.entries(results).filter(([, r]) => FAILING.has(r.status)).map(([id]) => id),
});

const branchesOf = async (entry: ProjectEntry) => {
  const branches = new Map<string, string>();
  for (const { roots: [first] } of entry.repositories) {
    const trees = first === undefined ? [] : await worktrees(first);
    for (const tree of trees) if (tree.branch !== undefined) branches.set(tree.path, tree.branch);
  }
  return branches;
};

const checkoutsOf = async (api: Api, entry: ProjectEntry, runs: Evidence[]) => {
  const branches = await branchesOf(entry);
  return entry.roots.map((root) => ({
    root,
    main: api.daemon.projects.get(root)?.repo === join(root, ".git"),
    label: branches.get(root) ?? basename(root),
    ...checkoutCounts(resultsOf(api.evidence, runs, root)),
  })).sort((a, b) => Number(b.main) - Number(a.main) || a.label.localeCompare(b.label));
};

const checkoutResults = async (api: Api, entry: ProjectEntry) => {
  const { runs } = api.evidence.forProject(entry);
  if (entry.auditOnly !== undefined) return { results: resultsOf(api.evidence, runs) };
  const checkouts = await checkoutsOf(api, entry, runs);
  const main = checkouts.find((c) => c.main)?.root;
  const checkout = api.url.searchParams.has("root") ? await projectCheckout(api.daemon, entry, api.url) : main;
  return {
    checkout, checkouts,
    results: resultsOf(api.evidence, runs, checkout),
    ...(main === undefined || checkout === main ? {} : { mainResults: resultsOf(api.evidence, runs, main) }),
  };
};

const scopedPolicy = async (api: Api) => {
  const entry = pick(api);
  const { daemon, url } = api;
  const enrollment = entry.auditOnly;
  const root = enrollment?.root ?? (url.searchParams.has("root") ? await projectCheckout(daemon, entry, url) : await projectPolicyRoot(daemon, entry));
  return { entry, root, policy: enrollment === undefined ? {} : { publishedPolicy: enrollmentPolicyDir(enrollment.dir) } };
};

const projectChecks = async (api: Api): Promise<unknown> => {
  const { entry, root, policy } = await scopedPolicy(api);
  const { wardenRoot, url } = api;
  const view = url.searchParams.get("view");
  const settings = await packSettings(root, entry.project, wardenRoot, { ...policy, view: view === "status" || view === "checks" ? view : "full" });
  const { root: _root, ...packs } = settings;
  return {
    ...packs,
    ...(view === "checks" ? {} : await checkoutResults(api, entry)),
    bands: BANDS,
    needsSignature: entry.auditOnly !== undefined,
    ...(entry.auditOnly === undefined ? {} : { activatablePack: ACTIVATABLE_PACK }),
  };
};

const projectPackSetup = async (api: Api): Promise<unknown> => {
  const { entry, root, policy } = await scopedPolicy(api);
  return packSetup({ root, project: entry.project, wardenRoot: api.wardenRoot, ...policy }, api.url.searchParams.get("pack") ?? "");
};

const latestMatching = (runs: Evidence[], predicate: (run: Evidence) => boolean): Evidence | undefined => {
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i];
    if (run && predicate(run)) return run;
  }
  return undefined;
};

const projectAlerts = (api: Api): unknown => {
  const { daemon } = api;
  const { project } = pick(api);
  return { alerts: [...dashboardAlerts(daemon, project), ...resourceAlerts(daemon, project)] };
};

const cachedFailures = new WeakMap<Evidence[], { scope: string; findings: ReturnType<typeof projectFailures> }>();
const failuresOf = (events: Evidence[], roots: string[], runs: Evidence[]) => {
  const scope = JSON.stringify(roots);
  const cached = cachedFailures.get(events);
  if (cached?.scope === scope) return cached.findings;
  const findings = projectFailures(events, roots, runs);
  cachedFailures.set(events, { scope, findings });
  return findings;
};

const failuresRoute = (api: Api): unknown => {
  const entry = pick(api);
  const { daemon } = api;
  const { project, roots, auditOnly } = entry;
  const { events, runs } = api.evidence.forProject(entry);
  return { project, ...failuresOf(events, auditOnly === undefined ? roots : [auditOnly.root], runs), alerts: [...dashboardAlerts(daemon, project), ...resourceAlerts(daemon, project)] };
};

const checkout = async (api: Api) => {
  const entry = pick(api);
  const { daemon, url } = api;
  const root = await projectCheckout(daemon, entry, url);
  return { entry, project: entry.project, root };
};

const layers = async (api: Api): Promise<unknown> => {
  const { project, root } = await checkout(api);
  const { wardenRoot, url, evidence } = api;
  if (url.searchParams.get("view") === "settings") {
    const packSettingsView = await packSettings(root, project, wardenRoot, { view: "list" });
    return { project, root, packs: "packList" in packSettingsView ? packSettingsView.packList : [], packSettings: packSettingsView };
  }
  const model = await loadPolicyView(root, wardenRoot, evidence.read);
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
  const { entry, project, root } = await checkout(api);
  const model = await loadPolicyView(root, api.wardenRoot, api.evidence.read);
  const { runs } = api.evidence.forProject(entry);
  return {
    project,
    availablePacks: model.packList,
    ratchet: latestMatching(runs.slice(-50), (run) => run.ratchet !== undefined)?.ratchet ?? null,
    packs: packViolations(model, runs).map((p) => ({ pack: p.label, baselined: p.old, new: p.fresh ?? null, lastRun: p.run === undefined ? null : { at: p.run.at, trigger: p.run.trigger ?? null, run: p.run.run ?? null }, guardrails: p.rows.map((r) => ({ guardrail: r.label.trim(), baselined: r.old, new: r.fresh ?? null })) })),
  };
};

const bandsOf = (run: Evidence): Record<string, number> => {
  const counts = bandCounts(run);
  return Object.fromEntries([...BANDS.map((b) => b.name.toLowerCase()), "unknown"].map((name, i) => [name, counts[i] ?? 0]));
};

const determinismProject = (project: string, runs: Evidence[]) => {
  const run = latestMatching(runs, (entry) => entry.outcome === "ran");
  const recent = runs.slice(-100);
  const stops = new Map([["tampered", 0], ["refused", 0], ["error", 0], ["unstaged", 0]]);
  let latest;
  for (const entry of recent) {
    const key = entry.outcome ?? "";
    const count = stops.get(key);
    if (count === undefined) continue;
    stops.set(key, count + 1);
    latest = historyRow(entry);
  }
  return { project, run: run?.run ?? null, at: run?.at ?? null, counts: run === undefined ? null : bandsOf(run), stops: Object.fromEntries(stops), latest, depth: recent.length };
};

const determinism = ({ projects, evidence }: Api): unknown => ({ projects: projects.map((entry) => determinismProject(entry.project, evidence.forProject(entry).runs)) });

const recentTamper = (entries: ProjectEntry[], read: Api["evidence"]["read"], repo: string | undefined) => entries.flatMap((entry) => {
  const roots = new Set(entry.repositories.find((r) => r.repo === repo)?.roots);
  return read(entry.project).filter((e) => e.kind === "tampered" &&
    (repo === undefined || (e.repo === undefined ? e.root !== undefined && roots.has(e.root) : e.repo === repo)))
    .map((e) => ({ project: entry.project, ...e }));
});

const tamper = (api: Api): unknown => {
  const { daemon, url, projects, evidence } = api;
  const project = url.searchParams.get("project") ?? undefined;
  const repo = url.searchParams.get("repo") ?? undefined;
  const entries = project === undefined ? projects : [pick(api)];
  if (repo !== undefined && !entries.some((entry) => entry.repositories.some((r) => r.repo === repo))) {
    throw new HttpError(404, "the selected repository is not watched", "pick a repository from GET /api/projects");
  }
  const open = dashboardAlerts(daemon, project, repo);
  const recent = recentTamper(entries, evidence.read, repo);
  return { open, recent: recent.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50) };
};

const routes: Record<string, Handler> = {
  "/api/resources": ({ daemon }) => resourceReport(daemon),
  "/api/health": health,
  "/api/pack-activation": ({ daemon, wardenRoot, url }) => packActivation(signingEntry(daemon, url), wardenRoot),
  "/api/enrollment-signing": ({ daemon, wardenRoot, url }) => enrollmentReview(signingEntry(daemon, url), wardenRoot),
  "/api/pack-catalog": ({ wardenRoot }) => bundledPackCatalog(wardenRoot),
  "/api/rule-catalog": ({ wardenRoot }) => bundledRuleCatalog(wardenRoot, ACTIVATABLE_PACK),
  "/api/watch": ({ daemon }) => daemon.watchSettings,
  "/api/projects": projectsRoute,
  "/api/overview": overview,
  "/api/project-checks": projectChecks,
  "/api/project-pack-setup": projectPackSetup,
  "/api/runs": (api) => projectRuns(pick(api), api.url, api.wardenRoot, api.evidence),
  "/api/project-alerts": projectAlerts,
  "/api/failures": failuresRoute,
  "/api/layers": layers,
  "/api/violations": violations,
  "/api/determinism": determinism,
  "/api/tamper": tamper,
};

export const route = async (daemon: Daemon, wardenRoot: string, url: URL, evidence: Api["evidence"]): Promise<unknown> => {
  const handler = routes[url.pathname];
  if (handler === undefined) throw new HttpError(404, `no route ${url.pathname}`, "GET /api/health, /api/projects, /api/runs, /api/video, /api/failures, /api/layers, /api/violations, /api/determinism, /api/tamper, /api/watch, or /api/events");
  return handler({ daemon, wardenRoot, url, projects: projectsOf(daemon), evidence });
};
