import { monotonicTime, wallTime } from "../runner/sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { pathStatus } from "../io/sources/paths.js";
import { join } from "node:path";
import { agentNote } from "../adapters/claude.js";
import { headCommit, indexTree } from "../runner/changed.js";
import { RUN_TOTAL, appendEvidence } from "../runner/evidence.js";
import { formatFeedback } from "../runner/feedback.js";
import { describeRules, recordedRuleIds } from "../runner/rule-details.js";
export const MAX_RECORDED_FAILURES = 10;
export const AUDIT_MODE = "Warden is in audit mode, so it recorded this and does not block.";
export const closeStep = (live, state, extra = {}) => {
    if (live.open === undefined || live.project === undefined)
        return;
    const ms = readSnapshot(monotonicTime()) - live.open.at;
    live.steps[live.open.step] = (live.steps[live.open.step] ?? 0) + ms;
    appendEvidence(live.project, { at: new Date(readSnapshot(wallTime())).toISOString(), kind: "step", run: live.run, step: live.open.step, state, ms, ...extra });
    live.open = undefined;
};
export const openStep = (live, step, extra = {}) => {
    closeStep(live, "done");
    if (live.project === undefined)
        return;
    appendEvidence(live.project, { at: new Date(readSnapshot(wallTime())).toISOString(), kind: "step", run: live.run, step, state: "start", ms: 0, tier: live.tier, trigger: live.trigger, ...extra });
    live.open = { step, at: readSnapshot(monotonicTime()) };
};
export const nextOf = (message) => {
    const at = message.indexOf("Next action: ");
    return at === -1 ? undefined : message.slice(at + "Next action: ".length).replace(/\.$/, "");
};
const treeOf = (root) => {
    const tree = indexTree(root);
    return tree === undefined ? {} : { tree };
};
export const baselineTotal = (b) => Object.values(b).reduce((n, e) => n + Object.values(e).reduce((a, x) => a + x, 0), 0);
const kindCounts = (failures, set) => {
    const kindOf = new Map(set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.map((g) => [g.id, g.kind]))));
    const counts = {};
    for (const v of failures) {
        const kind = kindOf.get(v.guardrail) ?? "unknown";
        counts[kind] = (counts[kind] ?? 0) + 1;
    }
    return counts;
};
export const failedOf = (failures, notes) => failures.length > 0 || [notes.tampered, notes.killed, notes.errors, notes.unstaged].some((list) => (list ?? []).length > 0);
const anyListed = (notes, key) => (notes[key] ?? []).length > 0;
const incomplete = (notes) => [notes.tampered, notes.killed, notes.unstaged, notes.outside].some((list) => (list ?? []).length > 0);
const printsFeedback = ({ opts, notes, audit }, failed) => failed || opts.format === "json" || anyListed(notes, "overBudget") || (opts.format === "text" && (anyListed(notes, "waiting") || Object.values(notes.ruleOutcomes ?? {}).some((r) => r.status === "not-applicable"))) || (audit && anyListed(notes, "outside"));
const agentReport = ({ failures, set, notes }, failed, advisory) => {
    if (failed && !advisory)
        process.stdout.write(agentNote("PostToolUse", formatFeedback(failures, set, "agent", notes)));
    return 0;
};
const advisoryReport = ({ opts }, failed) => {
    if (failed && opts.format === "text")
        process.stdout.write(`${AUDIT_MODE}\n`);
    return 0;
};
export const report = (input) => {
    const { failures, set, opts, notes, audit, advisory } = input;
    const failed = failedOf(failures, notes);
    if (opts.hook === "claude")
        return agentReport(input, failed, advisory);
    if (audit && opts.format === "text")
        process.stdout.write(`Warden audit reported ${failures.length} findings.\n`);
    if (printsFeedback(input, failed))
        process.stdout.write(`${formatFeedback(failures, set, opts.format, notes)}\n`);
    if (advisory)
        return advisoryReport(input, failed);
    if (anyListed(notes, "errors"))
        return 2;
    return (audit ? incomplete(notes) : failed) ? 1 : 0;
};
const alertMessage = (alert) => `Warden's daemon holds an open tamper alert for this repository: ${alert.detail} ${alert.file} in ${alert.root}. Next action: ${alert.next}`;
export const reportAlert = (alert, opts) => {
    const message = alertMessage(alert);
    if (opts.hook === "claude") {
        process.stdout.write(agentNote("PostToolUse", message));
        return 0;
    }
    process.stderr.write(`${message}\n`);
    return 1;
};
export const noteAlerts = ({ advisory, opts }, open) => {
    if (!advisory || opts.hook === "claude")
        return;
    for (const d of open)
        process.stderr.write(`${alertMessage(d)}\n`);
};
const isFeedback = (value) => typeof value === "object" && value !== null && "failures" in value && Array.isArray(value.failures) && "next" in value && (value.next === null || typeof value.next === "string");
const feedbackOf = (judged, failures) => {
    const parsed = JSON.parse(formatFeedback(failures, judged.set, "json", judged.notes));
    if (!isFeedback(parsed))
        throw new TypeError("Warden's JSON feedback held no failures or next action.");
    return parsed;
};
const recordedOf = (feedback) => (feedback?.failures ?? []).slice(0, MAX_RECORDED_FAILURES).map(({ file, line, guardrail, practice, doThis }) => ({ file, line, guardrail, practice, ...(doThis === undefined ? {} : { doThis }) }));
const ruleLists = (judged, failures) => ({
    failedRules: [...new Set(failures.map((v) => v.guardrail))],
    killedRules: (judged?.notes.killed ?? []).map((k) => k.guardrail),
    erroredRules: (judged?.notes.errors ?? []).map((e) => e.guardrail),
    waitingRules: (judged?.notes.waiting ?? []).map((w) => w.guardrail),
});
const findingsOf = (judged, outcome, feedback, recorded) => ({
    ...(recorded.length === 0 ? {} : { failures: recorded }),
    ...(outcome === "ran" && judged !== undefined ? { kinds: kindCounts(judged.failures ?? [], judged.set) } : {}),
    ...(feedback?.next == null ? {} : { next: feedback.next.replace(/\.$/, "") }),
});
const recordedInputs = (judged) => judged?.extra?.inputs?.map((row) => {
    const config = judged.set.config.packs.find(({ id }) => id === row.pack);
    const pack = judged.set.packs.find(({ id }) => id === row.pack);
    return {
        ...row,
        settings: Object.entries(config?.settings ?? {}).map(([name, value]) => {
            const override = judged.set.explicitSettings?.[row.pack]?.includes(name);
            return {
                name, value,
                source: override ? "config" : "pack default",
                sourcePath: override ? ".warden/config.yaml" : pack?.file ?? "pack.yaml",
                validation: "passed",
            };
        }),
    };
});
const ruleEvidence = (judged, lists) => {
    const inputs = recordedInputs(judged);
    const ruleIds = recordedRuleIds({ ...judged?.extra, ...lists });
    return {
        ...(!inputs?.length ? {} : { inputs }),
        ...(lists.failedRules.length === 0 ? {} : { failedRules: lists.failedRules }),
        ...(lists.killedRules.length === 0 ? {} : { killedRules: lists.killedRules }),
        ...(lists.erroredRules.length === 0 ? {} : { erroredRules: lists.erroredRules }),
        ...(lists.waitingRules.length === 0 ? {} : { waitingRules: lists.waitingRules }),
        ...(judged === undefined || ruleIds.size === 0 ? {} : { ruleDetails: describeRules(judged.set.packs, ruleIds) }),
    };
};
const hasVerdict = (judged) => !judged.notes.ruleOutcomes || Object.values(judged.notes.ruleOutcomes).some((r) => r.status === "pass" || r.status === "fail");
const resultOf = (outcome, { audit, judged, failed, code }) => outcome === "refused" && audit
    ? { result: "fail" }
    : outcome === "ran" && judged !== undefined && (failed || hasVerdict(judged))
        ? { result: failed || (audit && code !== 0) ? "fail" : "pass" }
        : {};
const sizesOf = (root, judged, done, failures) => {
    const inputs = [...done.files, ...(done.blobs?.paths ?? [])];
    const bytes = done.files.reduce((n, f) => n + readSnapshot(pathStatus(join(root, f))).size, done.blobs?.bytes ?? 0);
    return { inputs, bytes, failed: judged === undefined ? false : failedOf(failures, judged.notes) };
};
const factsOf = ({ live, audit, root }, done, sizes, code) => {
    const { inputs } = sizes;
    const commit = headCommit(root);
    return {
        ...(live.tier === "commit" && done.judged?.extra?.sparseCoverage === undefined ? treeOf(root) : {}),
        outcome: done.outcome,
        ...resultOf(done.outcome, { audit, judged: done.judged, failed: sizes.failed, code }),
        exit: code,
        ms: readSnapshot(monotonicTime()) - live.started,
        steps: live.steps,
        ...(live.baseVerificationMs === undefined ? {} : { baseVerificationMs: live.baseVerificationMs }),
        files: inputs.length,
        ...(inputs.length === 1 && inputs[0] !== undefined ? { file: inputs[0] } : {}),
        bytes: sizes.bytes,
        ...(commit === undefined ? {} : { commit }),
    };
};
export const finish = ({ live, audit, root }, done, code) => {
    const { judged } = done;
    const failures = judged?.failures ?? [];
    const feedback = judged === undefined ? undefined : feedbackOf(judged, failures);
    appendEvidence(done.project, {
        at: live.at,
        kind: "cost",
        guardrail: RUN_TOTAL,
        run: live.run,
        tier: live.tier,
        trigger: live.trigger,
        root,
        ...factsOf({ live, audit, root }, done, sizesOf(root, judged, done, failures), code),
        ...live.base,
        ...findingsOf(judged, done.outcome, feedback, recordedOf(feedback)),
        ...(live.advisory === true ? { mode: "audit" } : {}),
        ...judged?.extra,
        ...ruleEvidence(judged, ruleLists(judged, failures)),
    });
    return code;
};
export const recordFailure = ({ live, root }, project, next) => {
    const commit = headCommit(root);
    appendEvidence(project, { at: live.at, kind: "cost", guardrail: RUN_TOTAL, run: live.run, tier: live.tier, trigger: live.trigger, attemptedRoot: root, outcome: "error", exit: live.advisory === true ? 0 : 2, ...(live.advisory === true ? { mode: "audit" } : {}), ms: readSnapshot(monotonicTime()) - live.started, steps: live.steps, ...(live.baseVerificationMs === undefined ? {} : { baseVerificationMs: live.baseVerificationMs }), files: 0, bytes: 0, ...(next === undefined ? {} : { next }), ...(commit === undefined ? {} : { commit }), ...live.base });
};
