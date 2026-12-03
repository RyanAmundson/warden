import { fileStatus } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { dirname, join } from "node:path";
import { readEvidence } from "../runner/evidence.js";
import { HttpError } from "./daemon-http.js";
import { PackSettingsError } from "./pack-settings.js";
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
export const projectEvidence = ({ project, auditOnly }) => {
    const evidence = readEvidence(project);
    return auditOnly === undefined ? evidence : evidence.filter((run) => (run.trigger === "main audit" || run.trigger === "pack activation") && run.root === auditOnly.root && run.ref === auditOnly.ref);
};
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
