import { readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { commonDir } from "./changed.js";
import { addWatch, auditEnrolled, followEvidence, setWatch, withEnrollmentAudit } from "./daemon-audit.js";
import { isPaused, saveState } from "./daemon-runtime.js";
import { HEARTBEAT_MS, heartbeatFile, now, readAuditOnly, readHeartbeat, readState } from "./daemon-state.js";
import { discover, discoverInBackground, heartbeat, scan, tick } from "./daemon-watching.js";
import { TRUST_SIGNERS } from "./trust.js";
import { readWatchSettings } from "./watch-settings.js";
const isRecord = (value) => typeof value === "object" && value !== null;
const stderr = (e) => {
    process.stderr.write(`${e.message}\n`);
};
const runningVersion = async (wardenRoot) => {
    const file = join(wardenRoot, "package.json");
    const value = JSON.parse(await readFile(file, "utf8"));
    if (value === null)
        throw new Error(`${file} holds null, which names no Warden version. Next action: install Warden again`);
    return isRecord(value) ? value.version : undefined;
};
const forgetExcluded = (rt) => {
    let changed = false;
    for (const [root, saved] of Object.entries(rt.state.roots)) {
        if (!saved.open.some(({ repo, project }) => rt.excludedRepos.has(repo) || isPaused(rt, project)))
            continue;
        delete rt.state.roots[root];
        changed = true;
    }
    for (const repo of rt.excludedRepos) {
        if (!(repo in rt.state.repos))
            continue;
        delete rt.state.repos[repo];
        changed = true;
    }
    return changed;
};
const runtimeOf = async (opts) => {
    const auditOnly = await readAuditOnly();
    for (const project of auditOnly.values())
        project.root = await realpath(project.root);
    const rt = {
        opts,
        debounce: opts.debounceMs ?? 200,
        report: (cause) => (opts.onError ?? stderr)(cause instanceof Error ? cause : new Error(String(cause))),
        projects: new Map(),
        auditOnly,
        excludedRepos: new Set([...auditOnly.values()].map(({ root }) => commonDir(root))),
        indexes: new Map(),
        state: await readState(),
        settings: readWatchSettings(),
        startedAt: now(),
        running: undefined,
        trustSigners: join(opts.wardenRoot, TRUST_SIGNERS),
        verified: new Set(),
        evidenceMergedSinceStart: new Set(),
        stopped: false,
        scanQueue: Promise.resolve(),
        rootDiscovery: new Set(),
        discoveries: new Map(),
        audits: new Map(),
        auditErrors: new Map(),
    };
    if (forgetExcluded(rt))
        saveState(rt);
    rt.running = await runningVersion(opts.wardenRoot);
    return rt;
};
const rescan = async (rt) => {
    for (const w of rt.projects.values())
        w.filesChanged = true;
    await Promise.all([...rt.projects.values()].map((w) => scan(rt, w)));
    await Promise.all([...rt.projects.values()].map((w) => scan(rt, w)));
};
const settled = async (rt) => {
    while (rt.rootDiscovery.size > 0 || rt.discoveries.size > 0 || [...rt.projects.values()].some((w) => w.scanning !== undefined || w.timer !== undefined))
        await new Promise((r) => setTimeout(r, 20));
};
const stop = async (rt, { evidenceWatcher, interval }) => {
    rt.stopped = true;
    clearInterval(interval);
    for (const { abort } of rt.audits.values())
        abort.abort();
    await Promise.all([...rt.audits.values()].map(({ done }) => done));
    await Promise.allSettled(rt.rootDiscovery);
    await Promise.all(rt.discoveries.values());
    evidenceWatcher.close();
    for (const w of rt.projects.values()) {
        clearTimeout(w.timer);
        w.timer = undefined;
        for (const watcher of w.watchers.values())
            watcher.close();
    }
    await Promise.all([...rt.projects.values()].map((w) => w.scanning));
    const beat = await readHeartbeat();
    if (beat?.pid === process.pid && beat.port === rt.opts.port)
        await rm(heartbeatFile(), { force: true });
};
const daemonOf = (rt, handles) => ({
    projects: rt.projects,
    auditOnly: rt.auditOnly,
    startedAt: rt.startedAt,
    get watchSettings() { return rt.settings; },
    addWatch: (path) => addWatch(rt, path),
    setWatch: (project, watching) => setWatch(rt, project, watching),
    withEnrollmentAudit: (project, action) => withEnrollmentAudit(rt, project, action),
    heartbeat: () => heartbeat(rt),
    discover: () => discover(rt),
    rescan: () => rescan(rt),
    settled: () => settled(rt),
    stop: () => stop(rt, handles),
});
export async function startWatching(opts) {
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
