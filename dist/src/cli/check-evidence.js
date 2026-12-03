import { existingLinkStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileBytes } from "../io/sources/file-contents.js";
import { join } from "node:path";
import { claudeSession, hookTriggers } from "../adapters/claude.js";
import { PARSE_ERROR } from "../adapters/types.js";
import { canonicalJson, sha256 } from "../compiler/lock.js";
import { LOOP_TAIL_BYTES, appendEvidence, readEvidenceTail } from "../runner/evidence.js";
const sizeOf = ({ run, tier }, r) => ({
    run,
    tier,
    ...(r.files === undefined ? {} : { files: r.files }),
    ...(r.bytes === undefined ? {} : { bytes: r.bytes }),
});
const recordOwn = ({ log, packOf, ...head }, r) => {
    if (r.guardrail !== PARSE_ERROR && r.status !== "error")
        log.rules[r.guardrail] = (log.rules[r.guardrail] ?? 0) + r.ms;
    const pack = packOf.get(r.guardrail);
    appendEvidence(head.project, { at: head.at, kind: "cost", guardrail: r.guardrail, status: r.overBudget === true ? "over-budget" : r.status, ms: r.ms, ...sizeOf(head, r), ...(r.review === undefined ? {} : { review: r.review }), ...(pack === undefined ? {} : { pack }), ...(r.judgment === undefined ? {} : { judgment: r.judgment }) });
};
const recordShared = ({ log, ...head }, measured, r, shared) => {
    const members = measured.filter((x) => x.shared === shared && x.guardrail !== PARSE_ERROR);
    const over = members.some((x) => x.overBudget === true);
    const rules = Object.fromEntries(members.map((x) => [x.guardrail, x.ruleMs ?? 0]));
    for (const [rule, ms] of Object.entries(rules))
        log.rules[rule] = (log.rules[rule] ?? 0) + ms;
    log.passes[shared.id] = (log.passes[shared.id] ?? 0) + r.ms - Object.values(rules).reduce((a, b) => a + b, 0);
    appendEvidence(head.project, { at: head.at, kind: "cost", shared: shared.id, guardrails: shared.guardrails, members: shared.members, status: over ? "over-budget" : (members.find((x) => !["pass", "not-applicable"].includes(x.status)) ?? members.find((x) => x.status === "pass") ?? r).status, ms: r.ms, ...sizeOf(head, r), rules });
};
const packsOf = (set) => new Map(set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.map((g) => [g.id, p.id]))));
export const recordCosts = (s, execution) => {
    const { at, run, tier } = s.live;
    const log = { rules: {}, passes: {} };
    const head = { at, run, tier, project: s.project };
    const packOf = packsOf(s.set);
    const measured = [...execution.ran.ran, ...execution.blobRun];
    const sharedPasses = new Set();
    for (const r of measured) {
        const { shared } = r;
        if (shared === undefined || shared.guardrails === 1)
            recordOwn({ ...head, log, packOf }, r);
        else if (!sharedPasses.has(shared)) {
            sharedPasses.add(shared);
            recordShared({ ...head, log }, measured, r, shared);
        }
    }
    return log;
};
const triggersOf = (s, scanned) => new Set(s.opts.hook === "claude" ? (s.opts.hookInput === undefined ? [] : hookTriggers(s.root, s.opts.hookInput)) : s.opts.paths === undefined ? [] : scanned);
const contentSha = (f, { guardrail, file }) => f.byRule.get(guardrail)?.get(file) ?? f.shas.get(file) ?? (file !== "" && readSnapshot(existingLinkStatus(join(f.root, file)))?.isFile() ? sha256(readSnapshot(fileBytes(join(f.root, file)))) : "");
const recordFire = (f, { guardrail, file }, detail) => {
    const judgedSha = f.byRule.get(guardrail)?.get(file);
    const pack = f.packOf.get(guardrail);
    const triggered = f.trigger.has(file);
    appendEvidence(f.project, { at: f.at, kind: "fired", guardrail, file, status: "fail", detail, triggered, root: f.root, tier: f.tier, run: f.run, ...(f.session === undefined ? {} : { session: f.session }), ...(judgedSha === undefined ? {} : { policy: f.policy }), ...(pack === undefined ? {} : { pack }) });
    return triggered;
};
const sameFire = (e, { guardrail, file }, detail) => e.kind === "fired" && e.status === "fail" && e.triggered === true && e.guardrail === guardrail && e.file === file && e.detail === detail;
const worse = (f, { guardrail, file }, n) => {
    if (n >= f.repeats && (f.repeated === undefined || n > f.repeated.n))
        f.repeated = { guardrail, file, n };
};
export const recordFired = (s, run, perFile, failures) => {
    const { at, run: name, tier } = s.live;
    const fired = {
        root: s.root,
        at,
        run: name,
        tier,
        project: s.project,
        prior: readEvidenceTail(s.project, LOOP_TAIL_BYTES),
        policy: sha256(canonicalJson([run.lockSha, s.running, s.live.base])),
        trigger: triggersOf(s, run.scope.scanned),
        session: s.opts.hook === "claude" && s.opts.hookInput !== undefined ? claudeSession(s.opts.hookInput, "PostToolUse") : undefined,
        byRule: new Map(perFile.map((r) => [r.guardrail, r.judgedFiles])),
        shas: run.shas,
        packOf: packsOf(s.set),
        repeats: s.set.config.loopBreakerRepeats,
        repeated: undefined,
    };
    for (const v of [...new Map(failures.map((x) => [`${x.guardrail}\0${x.file}`, x])).values()]) {
        const detail = contentSha(fired, v);
        if (!recordFire(fired, v, detail))
            continue;
        worse(fired, v, fired.prior.filter((e) => sameFire(e, v, detail)).length + 1);
    }
    return fired;
};
