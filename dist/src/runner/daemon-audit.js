import { watch } from "node:fs";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { RecordError, parseConfig } from "../records/load.js";
import { commonDir } from "./changed.js";
import { exists, gitPath, isPaused, updateSettings } from "./daemon-runtime.js";
import { discover, discoverCheckouts, discoverWorktrees, discoverInBackground, drop, schedule } from "./daemon-watching.js";
import { auditEnrollment, recordAuditFailure } from "./enrollment-audit.js";
import { wardenHome } from "./evidence.js";
const evidenceOf = (rt, file) => {
    if (file === null || !file.endsWith(".jsonl") || file.endsWith(".1.jsonl"))
        return;
    const project = file.slice(0, -".jsonl".length);
    rt.opts.onEvidence?.(project);
    if (rt.auditOnly.has(project))
        return;
    const known = [...rt.projects.values()].filter((w) => w.project === project);
    for (const w of known)
        schedule(rt, w);
    if (known.length === 0)
        discoverInBackground(rt);
};
export const followEvidence = async (rt) => {
    const dir = join(wardenHome(), "evidence");
    await mkdir(dir, { recursive: true });
    const watcher = watch(dir, (_event, file) => evidenceOf(rt, file));
    try {
        await discoverCheckouts(rt);
        void discoverWorktrees(rt).catch(rt.report);
    }
    catch (cause) {
        watcher.close();
        throw cause;
    }
    return watcher;
};
const forgotten = (rt, project, abort) => {
    if (rt.audits.get(project)?.abort === abort)
        rt.audits.delete(project);
};
const auditFailed = (rt, enrolled, abort, cause) => {
    if (abort.signal.aborted)
        return;
    const message = cause instanceof Error ? cause.message : String(cause);
    if (rt.auditErrors.get(enrolled.dir) === message)
        return;
    rt.auditErrors.set(enrolled.dir, message);
    rt.report(cause);
    recordAuditFailure(enrolled, message);
};
export const auditEnrolled = (rt) => {
    if (rt.opts.enrolledAudits === false)
        return;
    for (const enrolled of rt.auditOnly.values()) {
        if (rt.audits.has(enrolled.project) || isPaused(rt, enrolled.project))
            continue;
        const abort = new AbortController();
        const done = auditEnrollment(enrolled, { wardenRoot: rt.opts.wardenRoot, signal: abort.signal })
            .then(() => { rt.auditErrors.delete(enrolled.dir); }, (cause) => auditFailed(rt, enrolled, abort, cause))
            .finally(() => forgotten(rt, enrolled.project, abort));
        rt.audits.set(enrolled.project, { abort, done });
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
    }
    else {
        const audit = rt.audits.get(project);
        audit?.abort.abort();
        for (const checkout of watched)
            drop(rt, checkout);
        await Promise.all([...watched.map((checkout) => checkout.scanning), audit?.done]);
        if (!isPaused(rt, project))
            auditEnrolled(rt);
    }
    rt.opts.onEvidence?.(project);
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
    const root = await realpath(path);
    const config = join(root, ".warden", "config.yaml");
    if (!(await exists(config)))
        throw new RecordError(config, "", "This checkout has no Warden configuration. Next action: run warden init in the checkout before adding it");
    if (await gitRoot(root) !== root)
        throw new RecordError(root, "", "Choose the root of the Git checkout.");
    const project = parseConfig(config, await readFile(config, "utf8")).project;
    if (rt.excludedRepos.has(commonDir(root)) || rt.auditOnly.has(project))
        throw new RecordError(root, "", "This project uses a published audit. Resume it from the project list.");
    const entry = { project, root };
    updateSettings(rt, { added: [...rt.settings.added.filter((item) => item.root !== root), entry], paused: rt.settings.paused.filter((name) => name !== project) });
    await discover(rt);
    rt.opts.onEvidence?.(project);
    return project;
};
