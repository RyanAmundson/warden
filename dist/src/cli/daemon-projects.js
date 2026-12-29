import { retainedEvidenceReader } from "../runner/evidence-reader.js";
import { fileStatus } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { dirname, join } from "node:path";
import { UNWIRED } from "../runner/daemon-alerts.js";
import { resourceAlerts } from "./resource-discipline.js";
import { runStatus } from "./daemon-runs.js";
import { HttpError } from "./daemon-http.js";
import { PackSettingsError } from "./pack-settings.js";
import { runRecords } from "./runs.js";
export const projectsOf = (daemon) => {
    const byName = new Map();
    for (const w of daemon.projects.values()) {
        const repositories = byName.get(w.project) ?? new Map();
        const entry = repositories.get(w.repo) ?? { repo: w.repo, roots: [], openAlerts: 0 };
        entry.roots.push(w.root);
        entry.openAlerts += w.open.size;
        repositories.set(w.repo, entry);
        byName.set(w.project, repositories);
    }
    const watched = [...byName].map(([project, repos]) => {
        const repositories = [...repos.values()];
        return { project, roots: repositories.flatMap((r) => r.roots), repositories };
    });
    for (const auditOnly of daemon.auditOnly.values()) {
        if (!daemon.watchSettings.paused.includes(auditOnly.project))
            watched.push({ project: auditOnly.project, roots: [], repositories: [], auditOnly });
    }
    return watched.sort((a, b) => a.project.localeCompare(b.project));
};
const auditEvidence = ({ root, ref }, events) => events.filter((run) => run.root === root && run.ref === ref && (run.trigger === "main audit" || run.trigger === "pack activation"));
export function dashboardEvidence() {
    const reader = retainedEvidenceReader();
    const active = new Set();
    const snapshot = (project) => reader(project, active.has(project));
    const snapshots = new WeakMap();
    const additions = new WeakMap();
    const appendRuns = (last, added) => {
        if (last === undefined)
            return added;
        if (added.length === 0)
            return last.runs;
        const runs = [...last.runs, ...added];
        additions.set(runs, { previous: new WeakRef(last.runs), added });
        return runs;
    };
    const matching = (raw, scope) => {
        const found = snapshots.get(raw);
        return found?.scope === scope ? found : undefined;
    };
    const incomingEvents = (raw, scope, delta) => {
        const last = delta ? matching(delta.previous, scope) : undefined;
        return { last, incoming: last && delta ? delta.events : raw };
    };
    const forProject = ({ project, auditOnly }) => {
        const { events: raw, delta } = snapshot(project);
        const scope = auditOnly === undefined ? "" : `${auditOnly.root}\0${auditOnly.ref}`;
        const known = matching(raw, scope);
        if (known)
            return known;
        const { last, incoming } = incomingEvents(raw, scope, delta);
        const fresh = auditOnly ? auditEvidence(auditOnly, incoming) : incoming;
        const events = auditOnly ? [...(last?.events ?? []), ...fresh] : raw;
        const reports = last?.reports ?? new Set();
        const runs = appendRuns(last, runRecords(fresh, reports));
        const next = { scope, events, runs, reports };
        snapshots.set(raw, next);
        return next;
    };
    const track = (project, watched) => {
        if (watched)
            active.add(project);
        else {
            active.delete(project);
            reader.forget(project);
        }
    };
    return { read: (project) => snapshot(project).events, forProject, additions, track };
}
const isPresent = (path) => firstValueFrom(fileStatus(path)).then(() => true, () => false);
const withConfig = async (roots) => {
    const found = [];
    for (const root of roots) {
        if (await isPresent(join(root, ".warden", "config.yaml")))
            found.push(root);
    }
    return found;
};
export const projectCheckout = async (daemon, entry, url) => {
    if (entry.auditOnly !== undefined)
        throw new HttpError(409, "This project audits a published ref and has no watched checkouts.", "open GET /api/runs or GET /api/failures for the published audit");
    const selected = url.searchParams.get("root");
    if (selected !== null && !entry.roots.includes(selected)) {
        throw new PackSettingsError(404, "This checkout is not watched for the selected project.");
    }
    const roots = await withConfig(entry.roots);
    const root = selected ?? roots.find((path) => daemon.projects.get(path)?.repo === join(path, ".git")) ?? roots[0];
    if (!root || !roots.includes(root))
        throw new PackSettingsError(409, "The selected project's config is unavailable. Reload the project list.");
    return root;
};
export const projectPolicyRoot = async (daemon, entry) => {
    const primary = await withConfig([...new Set(entry.repositories.map(({ repo }) => dirname(repo)))]);
    const registered = await withConfig(daemon.watchSettings.added.filter(({ project, root }) => project === entry.project && entry.roots.includes(root)).map(({ root }) => root));
    const preferred = primary.filter((root) => registered.some((added) => daemon.projects.get(added)?.repo === join(root, ".git")));
    const [only, ...others] = preferred.length > 0 ? preferred : primary.length > 0 ? primary : [...new Set(registered.length > 0 ? registered : await withConfig(entry.roots))];
    if (others.length === 0 && only !== undefined)
        return only;
    throw new PackSettingsError(409, others.length === 0 ? "The project has no readable Warden configuration." : "Multiple repositories use this Warden project name. Give each repository a distinct project name.");
};
export const signingEntry = (daemon, url) => {
    const entry = daemon.auditOnly.get(url.searchParams.get("project") ?? "");
    if (entry === undefined)
        throw new PackSettingsError(404, "Select a project with a published audit.");
    return entry;
};
export const dashboardAlerts = (daemon, project, repo) => {
    const asked = (found) => (project === undefined || found.project === project) && (repo === undefined || found.repo === repo);
    return [...[...daemon.projects.values()].filter(asked).flatMap((w) => [...w.open.values()]), ...[...daemon.auditAlerts.values()].filter(asked)];
};
export const dashboardProjects = (daemon, entries, view, evidence) => {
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
const runSummary = (run) => {
    if (run?.report === undefined)
        return run ?? null;
    const { failures: _failures, ...summary } = run;
    return summary;
};
const modeOf = (runs) => {
    const last = runs.filter((run) => run.trigger !== "audit" && run.trigger !== "main audit" && run.steps?.["tools-ready"] !== undefined).at(-1);
    return last === undefined ? null : last.mode ?? "enforce";
};
const mainRunsOf = (p, runs) => p.auditOnly === undefined
    ? runs.filter((run) => run.trigger === "main audit" && run.root !== undefined && p.roots.includes(run.root))
    : runs.filter((run) => run.trigger === "main audit" && run.report === undefined);
const projectAlertSummary = (daemon, p) => ({
    openAlerts: p.repositories.reduce((sum, r) => sum + r.openAlerts, resourceAlerts(daemon, p.project).length + (daemon.auditAlerts.has(p.project) ? 1 : 0)),
    unwired: [...new Map(dashboardAlerts(daemon, p.project).filter((d) => UNWIRED.has(d.detail)).map((d) => [`${d.repo}\0${d.detail}\0${d.file}`, d])).values()],
});
const historySummary = (p, runs) => {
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
const cachedSummaries = new WeakMap();
const summaryOf = (p, runs) => {
    const scope = JSON.stringify(p.auditOnly ? p.auditOnly.root : p.roots);
    let cached = cachedSummaries.get(runs);
    if (cached?.scope !== scope) {
        cached = { scope, summary: historySummary(p, runs) };
        cachedSummaries.set(runs, cached);
    }
    return cached.summary;
};
const projectSummary = (daemon, p, runs) => ({
    ...p, ...summaryOf(p, runs), ...projectAlertSummary(daemon, p),
});
const auditRow = ({ at, run, trigger, outcome, result, alert, ref, tier }) => ({
    at, run, trigger, outcome, result, alert, ref, tier,
});
export const projectCard = (daemon, entry, lastRun) => ({
    project: entry.project,
    auditOnly: entry.auditOnly,
    lastRun: lastRun === undefined ? null : runStatus(lastRun),
    ...projectAlertSummary(daemon, entry),
});
