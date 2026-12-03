import { canonicalPath, linkStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileBytes, fileText } from "../io/sources/file-contents.js";
import { wallTime } from "../runner/sources/clock.js";
import { join, sep } from "node:path";
import { claudeSession } from "../adapters/claude.js";
import { sha256 } from "../compiler/lock.js";
import { parseConfig, RecordError } from "../records/load.js";
import { appendEvidence, readEvidence, RUN_TOTAL } from "../runner/evidence.js";
import { codeOf } from "./errno.js";
const carries = (event) => (event.file ?? "") !== "" && event.guardrail !== undefined && event.detail !== undefined && event.pack !== undefined && event.run !== undefined && event.policy !== undefined;
function confirmed(event, completed) {
    return carries(event) && event.kind === "fired" && event.status === "fail" && event.tier === "edit" && event.session !== undefined &&
        event.triggered === true && completed.has(event.run);
}
const stillPresent = (root, { file, detail }) => {
    const path = join(root, file);
    try {
        return readSnapshot(linkStatus(path)).isFile() && readSnapshot(canonicalPath(path)).startsWith(root + sep) && sha256(readSnapshot(fileBytes(path))) === detail;
    }
    catch (cause) {
        if (codeOf(cause) === "ENOENT")
            return false;
        throw cause;
    }
};
const projectOf = (root) => {
    const configPath = join(root, ".warden/config.yaml");
    return parseConfig(configPath, readSnapshot(fileText(configPath, "utf8"))).project;
};
const relevantRows = (project, root, session) => {
    const location = `"root":${JSON.stringify(root)}`;
    const owner = `"session":${JSON.stringify(session)}`;
    return readEvidence(project, (line) => line.includes(location) && (line.includes(owner) || line.includes('"kind":"fired"') || line.includes('"kind":"resolved"') ||
        line.includes('"kind":"disputed"') || (line.includes('"kind":"cost"') && line.includes('"guardrail":"run"') && line.includes('"result":"fail"')))).filter((e) => e.root === root);
};
const completedHere = (e) => e.kind === "cost" && e.guardrail === RUN_TOTAL && e.trigger === "agent-edit" && e.tier === "edit" && e.outcome === "ran" && e.result === "fail" && e.run !== undefined;
const completedRuns = (rows) => new Set(rows.flatMap((e) => (completedHere(e) ? [e.run] : [])));
const sameJudgment = (a, b) => a?.detail === b.detail && a.policy === b.policy;
const noteConfirmation = (event, key, stalls) => {
    stalls.latest.set(key, event);
    if (event.session === stalls.session && !sameJudgment(stalls.disputed.get(key), event))
        stalls.open.set(key, event);
};
const noteDispute = (event, key, stalls) => {
    if (event.kind !== "disputed" || event.status !== "open")
        return false;
    const judgment = stalls.latest.get(key);
    if (judgment !== undefined) {
        stalls.disputed.set(key, judgment);
        if (sameJudgment(stalls.open.get(key), judgment))
            stalls.open.delete(key);
    }
    return true;
};
const resolvesLatest = (event, latest) => event.kind === "resolved" && latest !== undefined && event.sourceRun === latest.run && event.policy === latest.policy;
const closes = (event, failure, session) => (event.kind === "stalled" && event.session === session) || (event.kind === "resolved" && event.policy === failure.policy);
const settle = (event, key, stalls) => {
    if (resolvesLatest(event, stalls.latest.get(key)))
        stalls.latest.delete(key);
    const failure = stalls.open.get(key);
    if (failure !== undefined && event.sourceRun === failure.run && closes(event, failure, stalls.session))
        stalls.open.delete(key);
};
const apply = (event, stalls) => {
    const key = JSON.stringify([event.pack, event.guardrail, event.file]);
    if (confirmed(event, stalls.completed))
        return noteConfirmation(event, key, stalls);
    if (noteDispute(event, key, stalls))
        return;
    settle(event, key, stalls);
};
const recordStall = ({ project, root, session }, failure) => {
    if (!stillPresent(root, failure))
        return;
    const { pack, guardrail, file, detail, run, policy } = failure;
    appendEvidence(project, {
        at: new Date(readSnapshot(wallTime())).toISOString(), kind: "stalled", status: "fail", tier: "edit", root, session,
        pack, guardrail, file, detail, sourceRun: run, policy,
    });
};
export function recordClaudeStalls(root, input) {
    const session = claudeSession(input, "SessionEnd");
    if (session === undefined)
        throw new RecordError("hook input", "/session_id", "Expected a Claude Code SessionEnd event with its session ID.");
    const project = projectOf(root);
    const rows = relevantRows(project, root, session);
    const stalls = { completed: completedRuns(rows), session, open: new Map(), latest: new Map(), disputed: new Map() };
    for (const event of rows)
        apply(event, stalls);
    for (const failure of stalls.open.values())
        recordStall({ project, root, session }, failure);
}
