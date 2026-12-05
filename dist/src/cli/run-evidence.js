import { loadRecords, RecordError } from "../records/load.js";
import { describeRules, recordedRuleIds } from "../runner/rule-details.js";
import { codeOf } from "./errno.js";
import { runRecords } from "./runs.js";
const findingKey = ({ guardrail, file }) => JSON.stringify([guardrail, file]);
const sourceRoot = (run) => run.root ?? run.attemptedRoot;
const sourceOf = (run) => {
    const root = sourceRoot(run);
    return {
        ...(run.run === undefined ? {} : { run: run.run }),
        at: run.at,
        ...(root === undefined ? {} : { root }),
        ...(run.tier === undefined ? {} : { tier: run.tier }),
        ...(run.trigger === undefined ? {} : { trigger: run.trigger }),
        ...(run.ref === undefined ? {} : { ref: run.ref }),
    };
};
const audit = (run) => ["main audit", "audit", "continuous audit"].some((trigger) => trigger === run.trigger);
const slotOf = (root, tier, finding) => JSON.stringify([root, tier, findingKey(finding)]);
function firedByRun(evidence) {
    const fired = new Map();
    for (const event of evidence) {
        if (event.kind !== "fired" || event.status !== "fail" || event.run === undefined)
            continue;
        const events = fired.get(event.run) ?? [];
        events.push(event);
        fired.set(event.run, events);
    }
    return fired;
}
function findingsOf(run, fired) {
    const recorded = run.failures ?? [];
    const keys = new Set(recorded.map(findingKey));
    const additional = [];
    for (const { guardrail, file } of fired) {
        if (guardrail === undefined || file === undefined)
            continue;
        const key = findingKey({ guardrail, file });
        if (keys.has(key))
            continue;
        keys.add(key);
        additional.push({ guardrail, file });
    }
    return [...recorded, ...additional];
}
export function runEvidence(evidence, id, limit, runs = runRecords(evidence)) {
    const index = runs.findIndex((run) => run.run === id);
    const run = runs[index];
    if (run === undefined)
        return undefined;
    const events = evidence.filter((event) => event.run === id);
    return {
        runs: runs.slice(Math.max(0, index - limit + 1), index + 1).reverse(),
        findings: findingsOf(run, firedByRun(events).get(id) ?? []),
        steps: events.filter((event) => event.kind === "step").map(({ at, step, state, ms }) => ({ at, step, state, ms })),
    };
}
export async function currentRuleDetails(run, findings, { project, root, wardenRoot, policyDir }) {
    const ids = recordedRuleIds(run, findings);
    if (ids.size === 0 || run.ruleDetails !== undefined)
        return undefined;
    try {
        const { config, packs } = await loadRecords(root, wardenRoot, undefined, policyDir);
        if (config.project !== project)
            return undefined;
        const details = describeRules(packs, ids);
        return Object.keys(details).length ? details : undefined;
    }
    catch (cause) {
        if (cause instanceof RecordError || ["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(codeOf(cause) ?? ""))
            return undefined;
        throw cause;
    }
}
const resolves = (event, open) => {
    if (event.kind !== "resolved" || event.file === undefined || event.guardrail === undefined || event.sourceRun === undefined)
        return;
    const slot = slotOf(event.root, event.tier, { file: event.file, guardrail: event.guardrail });
    const current = open.get(slot)?.[0];
    if (current?.source.run === event.sourceRun && current.policy === event.policy)
        open.delete(slot);
};
const dropCovered = (event, open) => {
    if (event.kind !== "coverage")
        return;
    const covered = new Set(event.members);
    for (const [slot, [finding]] of open) {
        if (finding?.unverified && finding.source.root === event.root && finding.source.tier === event.tier && covered.has(finding.guardrail))
            open.delete(slot);
    }
};
const policiesOf = (events) => new Map(events.flatMap(({ file, guardrail, policy }) => file === undefined || guardrail === undefined ? [] : [[findingKey({ file, guardrail }), policy]]));
const groupOf = (findings, source, policies) => {
    const groups = new Map();
    for (const finding of findings) {
        const slot = slotOf(source.root, source.tier, finding);
        const group = groups.get(slot) ?? [];
        const policy = policies.get(findingKey(finding));
        group.push({ ...finding, source, ...(policy === undefined ? { unverified: true } : { policy }) });
        groups.set(slot, group);
    }
    return groups;
};
const noteAttempt = (state, event) => {
    const source = sourceOf(event);
    const events = event.run === undefined ? [] : state.fired.get(event.run) ?? [];
    const findings = findingsOf(event, events);
    const scope = JSON.stringify([source.root, source.trigger, source.tier, source.ref, event.report?.adapter]);
    state.attempts.set(scope, { run: event, findingCount: findings.length });
    if (event.outcome !== "ran")
        return;
    if (audit(event)) {
        state.audits.set(scope, findings.map((finding) => ({ ...finding, source })));
        return;
    }
    const groups = groupOf(findings, source, policiesOf(events));
    for (const [slot, group] of groups)
        state.open.set(slot, group);
};
export function projectFailures(evidence, roots, records = runRecords(evidence)) {
    const fired = firedByRun(evidence);
    const runs = records.filter((run) => {
        const root = sourceRoot(run);
        return run.trigger !== "pack activation" && (root === undefined || roots.includes(root));
    });
    const state = { fired, included: new Set(runs), open: new Map(), audits: new Map(), attempts: new Map() };
    for (const event of evidence) {
        resolves(event, state.open);
        dropCovered(event, state.open);
        if (!state.included.has(event) || event.outcome === "empty")
            continue;
        noteAttempt(state, event);
    }
    const findings = [...state.open.values(), ...state.audits.values()].flat()
        .sort((a, b) => b.source.at.localeCompare(a.source.at))
        .map(({ policy: _policy, ...finding }) => finding);
    const problems = [...state.attempts.values()]
        .filter(({ run, findingCount }) => run.outcome !== "ran" || run.alert !== undefined || (run.result !== "pass" && findingCount === 0))
        .map(({ run }) => run)
        .sort((a, b) => b.at.localeCompare(a.at));
    return { checked: runs.length > 0, findings, problems };
}
