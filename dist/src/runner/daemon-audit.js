import { firstValueFrom } from "rxjs";
import { ensureEvidenceDirectory } from "./sinks/evidence-directory.js";
import { isAbsolute, join, sep } from "node:path";
import { snapshot } from "../io/bridges/snapshot.js";
import { RecordError } from "../records/load.js";
import { directoryEntries } from "./sources/directory-changes.js";
import { wallTime } from "./sources/clock.js";
import { canonicalCheckout, configuredProject } from "./sources/watch-targets.js";
import { commonDir } from "./changed.js";
import { exists, gitPath, isPaused, subscribeToDirectory, updateSettings } from "./daemon-runtime.js";
import { discover, discoverCheckouts, discoverWorktrees, discoverInBackground, drop, schedule } from "./daemon-watching.js";
import { auditEnrollment, recordAuditFailure } from "./enrollment-audit.js";
import { OVERDUE_MS } from "./audit-history.js";
import { failedAudit, failedAuditAction } from "./enrollment-checkpoint.js";
import { wardenHome } from "./evidence.js";
const evidenceOf = (rt, files) => {
    let discoverNew = false;
    for (const file of files) {
        if (file === null || !file.endsWith(".jsonl") || file.endsWith(".1.jsonl"))
            continue;
        const project = file.slice(0, -".jsonl".length);
        rt.opts.onEvidence?.(project);
        if (rt.auditOnly.has(project))
            continue;
        const known = [...rt.projects.values()].filter((w) => w.project === project);
        for (const w of known)
            schedule(rt, w);
        if (known.length === 0)
            discoverNew = true;
    }
    if (discoverNew)
        discoverInBackground(rt);
};
const watchEvidenceDirectory = async (rt, dir) => {
    let known = new Set(await firstValueFrom(directoryEntries(dir)));
    let reading = false;
    let changed = false;
    const reconcile = async () => {
        do {
            changed = false;
            const current = new Set(await firstValueFrom(directoryEntries(dir)));
            if (rt.stopped)
                return;
            const added = [...current].filter((file) => !known.has(file));
            for (const file of added)
                known.add(file);
            if (!changed)
                known = current;
            evidenceOf(rt, added);
        } while (changed);
    };
    return subscribeToDirectory(dir, false, ({ event, name: file }) => {
        if (file !== null)
            known.add(file);
        evidenceOf(rt, [file]);
        if (event !== "rename" && file !== null)
            return;
        changed = true;
        if (reading)
            return;
        reading = true;
        const read = reconcile().catch(rt.report).finally(() => {
            reading = false;
            rt.rootDiscovery.delete(read);
        });
        rt.rootDiscovery.add(read);
    }, rt.report);
};
export const followEvidence = async (rt) => {
    const dir = await ensureEvidenceDirectory(wardenHome());
    const watcher = await watchEvidenceDirectory(rt, dir);
    try {
        await discoverCheckouts(rt);
        void discoverWorktrees(rt).catch(rt.report);
    }
    catch (cause) {
        watcher.unsubscribe();
        throw cause;
    }
    return watcher;
};
const forgotten = (rt, project, abort) => {
    if (rt.audits.get(project)?.abort === abort)
        rt.audits.delete(project);
};
const showAudit = (rt, { project, root, ref }, next) => {
    if (next === undefined) {
        if (rt.auditAlerts.delete(project))
            rt.opts.onAlerts?.(project);
        return;
    }
    if (rt.auditAlerts.get(project)?.next === next)
        return;
    const alert = { project, root, repo: rt.auditRepos.get(project) ?? root, file: ref, detail: "main-audit-error", next };
    rt.auditAlerts.set(project, alert);
    rt.opts.onDetection?.(alert);
};
const UPDATE_MS = 60_000;
const missesInstall = (cause, wardenRoot) => cause instanceof Error && "code" in cause && cause.code === "ENOENT" && "path" in cause && String(cause.path).startsWith(`${wardenRoot}${sep}`);
const isUpdating = (rt, cause) => {
    if (!missesInstall(cause, rt.opts.wardenRoot)) {
        rt.installMissingSince = undefined;
        return false;
    }
    const now = snapshot(wallTime());
    rt.installMissingSince ??= now;
    return now - rt.installMissingSince < UPDATE_MS;
};
const auditFailed = (rt, enrolled, abort, cause) => {
    if (abort.signal.aborted || isUpdating(rt, cause))
        return;
    const message = cause instanceof Error ? cause.message : String(cause);
    showAudit(rt, enrolled, failedAuditAction(enrolled, message));
    if (rt.auditErrors.get(enrolled.dir) === message)
        return;
    rt.auditErrors.set(enrolled.dir, message);
    rt.report(cause);
    recordAuditFailure(enrolled, message);
};
export const auditEnrolled = (rt) => {
    if (rt.opts.enrolledAudits === false)
        return;
    for (const enrolled of rt.enrollments.values()) {
        const running = rt.audits.get(enrolled.project);
        const startedAt = snapshot(wallTime());
        if (running?.startedAt !== undefined && startedAt - running.startedAt >= OVERDUE_MS)
            showAudit(rt, enrolled, "Main audit overdue. Inspect daemon logs for " + enrolled.ref);
        if (running !== undefined || isPaused(rt, enrolled.project))
            continue;
        const abort = new AbortController();
        const done = auditEnrollment(enrolled, { wardenRoot: rt.opts.wardenRoot, signal: abort.signal })
            .then(() => failedAudit(enrolled))
            .then((next) => {
            rt.auditErrors.delete(enrolled.dir);
            rt.installMissingSince = undefined;
            if (!abort.signal.aborted)
                showAudit(rt, enrolled, next);
        })
            .catch((cause) => auditFailed(rt, enrolled, abort, cause))
            .finally(() => forgotten(rt, enrolled.project, abort));
        rt.audits.set(enrolled.project, { abort, done, startedAt });
    }
};
export const withEnrollmentAudit = (rt, project, action) => {
    if (rt.stopped || isPaused(rt, project))
        return Promise.reject(new Error("Resume watching the project before activating the pack."));
    const previous = rt.audits.get(project);
    const abort = new AbortController();
    abort.signal.addEventListener("abort", () => previous?.abort.abort(), { once: true });
    const run = Promise.resolve(previous?.done).then(() => {
        abort.signal.throwIfAborted();
        return action(abort.signal);
    });
    const done = run.then(() => { }, () => { }).finally(() => forgotten(rt, project, abort));
    rt.audits.set(project, { abort, done });
    return run;
};
export const setWatch = async (rt, project, watching) => {
    const watched = [...rt.projects.values()].filter((checkout) => checkout.project === project);
    if (watching === !isPaused(rt, project))
        return;
    const added = [...rt.settings.added, ...watched.filter(({ root }) => !rt.settings.added.some((entry) => entry.root === root)).map(({ root }) => ({ project, root }))];
    updateSettings(rt, { added, paused: watching ? rt.settings.paused.filter((name) => name !== project) : [...rt.settings.paused, project] });
    if (watching) {
        await discover(rt);
        auditEnrolled(rt);
        rt.opts.onProjects?.(project);
    }
    else {
        const audit = rt.audits.get(project);
        audit?.abort.abort();
        for (const checkout of watched)
            drop(rt, checkout);
        rt.opts.onProjects?.(project);
        await Promise.all([...watched.map((checkout) => checkout.scanning), audit?.done]);
        if (isPaused(rt, project))
            rt.auditAlerts.delete(project);
        else
            auditEnrolled(rt);
    }
};
const gitRoot = async (root) => {
    try {
        return await gitPath(root, ["rev-parse", "--show-toplevel"]);
    }
    catch {
        return undefined;
    }
};
export const addWatch = async (rt, path) => {
    if (!isAbsolute(path) || !(await exists(path)))
        throw new RecordError(path, "", "Choose an existing absolute checkout path.");
    const root = await firstValueFrom(canonicalCheckout(path));
    const config = join(root, ".warden", "config.yaml");
    if (!(await exists(config)))
        throw new RecordError(config, "", "This checkout has no Warden configuration. Next action: run warden init in the checkout before adding it");
    if (await gitRoot(root) !== root)
        throw new RecordError(root, "", "Choose the root of the Git checkout.");
    const project = await firstValueFrom(configuredProject(config));
    if (rt.excludedRepos.has(commonDir(root)) || rt.auditOnly.has(project))
        throw new RecordError(root, "", "This project uses a published audit. Resume it from the project list.");
    const entry = { project, root };
    updateSettings(rt, { added: [...rt.settings.added.filter((item) => item.root !== root), entry], paused: rt.settings.paused.filter((name) => name !== project) });
    await discover(rt);
    rt.opts.onProjects?.(project);
    return project;
};
