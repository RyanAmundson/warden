import { wallTime } from "./sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { firstValueFrom } from "rxjs";
import { optionalRecordText } from "./sources/record-files.js";
import { canonicalCheckout, legacyAuditPresent } from "./sources/watch-targets.js";
import { join } from "node:path";
import { RecordError } from "../records/load.js";
import { commonDir, covers } from "./changed.js";
import { RUN_TOTAL, readEvidenceFrom, wardenHome } from "./evidence.js";
import { readEnrollments } from "./enrollment-record.js";
export const DEFAULT_PORT = 7419;
export const HEARTBEAT_MS = 10_000;
export const STALE_MS = 30_000;
const SKEW_MS = 5_000;
const START_DAEMON = "start the daemon: warden daemon install";
export const heartbeatFile = () => join(wardenHome(), "daemon", "heartbeat.json");
export const stateFile = () => join(wardenHome(), "daemon", "state.json");
const isRecord = (value) => typeof value === "object" && value !== null;
const hasCode = (cause, code) => cause instanceof Error && "code" in cause && cause.code === code;
const parsed = (text) => {
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
};
const isHeartbeat = (value) => isRecord(value) && typeof value.pid === "number" && typeof value.at === "string" && !Number.isNaN(Date.parse(value.at)) && typeof value.port === "number";
export async function readHeartbeat() {
    const text = await firstValueFrom(optionalRecordText(heartbeatFile()));
    if (text === undefined)
        return undefined;
    const value = parsed(text);
    return isHeartbeat(value) ? value : null;
}
const alive = (pid) => {
    if (pid <= 1)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (cause) {
        return hasCode(cause, "EPERM");
    }
};
export async function heartbeatProblem(now) {
    const sampledAt = now ?? await firstValueFrom(wallTime());
    const beat = await readHeartbeat();
    const file = heartbeatFile();
    if (beat === undefined)
        return `Warden's daemon is not running: ${file} is missing. Next action: ${START_DAEMON}`;
    if (beat === null)
        return `${file} does not hold a heartbeat. Next action: ${START_DAEMON}`;
    const age = sampledAt - Date.parse(beat.at);
    if (age < -SKEW_MS)
        return `Warden's daemon heartbeat is dated ${Math.round(-age / 1000)} s in the future, so the daemon did not write it. Next action: ${START_DAEMON}`;
    if (age > STALE_MS)
        return `Warden's daemon heartbeat is ${Math.round(age / 1000)} s old; it is stale after ${STALE_MS / 1000} s. Next action: ${START_DAEMON}`;
    if (!alive(beat.pid))
        return `Warden's daemon heartbeat names process ${beat.pid}, which is not a running daemon. Next action: ${START_DAEMON}`;
    return undefined;
}
const isSection = (value) => value === undefined || value === null || isRecord(value);
const isStateFile = (value) => isRecord(value) && isSection(value.roots) && isSection(value.repos);
const unreadableState = (file, shape) => new RecordError(file, "", `is not ${shape}. Next action: delete ${file} and restart the daemon; it rebuilds the file from git and Evidence`);
export async function readState() {
    const file = stateFile();
    const text = await firstValueFrom(optionalRecordText(file));
    if (text === undefined)
        return { roots: {}, repos: {} };
    const value = parsed(text);
    if (value === undefined || !isRecord(value))
        throw unreadableState(file, "valid JSON");
    if (!isStateFile(value))
        throw unreadableState(file, "a map of watched checkouts and repositories to their saved alerts");
    return { roots: value.roots ?? {}, repos: value.repos ?? {} };
}
export const readAuditOnly = async () => {
    const legacy = join(wardenHome(), "daemon", "audit-only.json");
    if (await firstValueFrom(legacyAuditPresent(legacy)))
        process.stderr.write(`Warden no longer reads ${legacy}. Next action: for each repository it lists, run warden enroll migrate <repo> --ref <ref> and warden enroll sign <repo> --ref <ref> --key <your trust key>, then delete ${legacy} and restart the daemon.\n`);
    return readEnrollments();
};
export async function isAuditOnlyCheckout(root) {
    const projects = await readAuditOnly();
    if (projects.size === 0)
        return false;
    const repo = commonDir(root);
    for (const project of projects.values()) {
        if (project.keepLocal)
            continue;
        try {
            if (commonDir(await firstValueFrom(canonicalCheckout(project.root))) === repo)
                return true;
        }
        catch (error) {
            process.stderr.write(`Warden could not resolve the published audit checkout at ${project.root}: ${String(error)}\n`);
        }
    }
    return false;
}
export const HISTORY = "git history";
export const now = () => new Date(readSnapshot(wallTime())).toISOString();
const isRun = (e) => e.kind === "cost" && e.guardrail === RUN_TOTAL;
const judgedEveryRule = (e) => e.outcome === "ran" && e.result === "fail" && (e.erroredRules ?? []).length === 0 && (e.killedRules ?? []).length === 0;
export const emptyIndex = () => ({ offset: 0, stamps: [], gateOff: [], offRuns: new Set(), lastGated: new Map(), unchecked: new Set(), enabledRoots: new Set() });
const noteGate = (ix, e) => {
    if (e.kind !== "gate-off")
        return;
    ix.gateOff.push(e);
    ix.offRuns.add(e.run);
};
const noteCommit = (ix, e) => {
    if (e.kind !== "commit" || e.commit === undefined)
        return;
    if (e.status === "unchecked")
        ix.unchecked.add(e.commit);
    else
        ix.unchecked.delete(e.commit);
};
const notePlugin = (ix, e) => {
    if (e.kind === "plugin" && e.status === "enabled" && e.root !== undefined)
        ix.enabledRoots.add(e.root);
};
const stampsTree = (e) => e.tree !== undefined && e.scope === "full" && (e.result === "pass" || e.outcome === "empty" || (e.mode === "audit" && e.outcome === "ran") || judgedEveryRule(e));
const noteRun = (ix, e) => {
    if (!isRun(e) || e.tier !== "commit")
        return;
    if (stampsTree(e))
        ix.stamps.push(e);
    if (e.root !== undefined && e.outcome !== "refused" && !ix.offRuns.has(e.run))
        ix.lastGated.set(e.root, e.at);
};
export const refresh = (index, project) => {
    const { events, offset } = readEvidenceFrom(project, index.offset);
    const ix = offset < index.offset ? emptyIndex() : index;
    ix.offset = offset;
    for (const e of events) {
        noteGate(ix, e);
        noteCommit(ix, e);
        notePlugin(ix, e);
        noteRun(ix, e);
    }
    return ix;
};
export const stamped = (root, index, c) => c.expectedTree === c.tree || index.stamps.some((s) => covers(root, s, c));
