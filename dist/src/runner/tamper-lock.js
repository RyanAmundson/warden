import { pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { join, sep } from "node:path";
import { LOCK_PATH, readLockFile, PROJECT_SOURCE, canonicalJson } from "../compiler/lock.js";
import { RecordError } from "../records/load.js";
import { ruleSplits } from "../records/splits.js";
import { KIND_LADDER, kindRank } from "../records/types.js";
import { BASELINE_PATH, carryRenames, parseBaseline, readBaseline } from "./baseline.js";
import { showAtCommit } from "./changed.js";
import { renamesAt } from "./changed-diff.js";
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const messageOf = (cause) => (isObject(cause) ? cause.message : undefined);
export const parsedOrSkipped = (text) => {
    try {
        return [JSON.parse(text)];
    }
    catch {
        return [];
    }
};
export function readBaseLockAt(root, comparison, at) {
    const text = showAtCommit(root, at, LOCK_PATH);
    const base = typeof comparison === "string" ? comparison : comparison.name;
    if (text === undefined)
        return undefined;
    try {
        return readLockFile(LOCK_PATH, text, base);
    }
    catch (cause) {
        if (!(cause instanceof SyntaxError))
            throw cause;
        throw new RecordError(LOCK_PATH, "", `at the merge base with ${base} is not valid JSON (${messageOf(cause)}). Next action: run warden compile on ${base} and commit the lock there, merge ${base} into this branch, then run warden check --base ${base} again.`);
    }
}
const benchLoosened = (was, now) => was !== undefined &&
    (now === undefined || now.linearMax > was.linearMax || now.constantMs > was.constantMs || now.minMarginalMs > was.minMarginalMs || now.maxFiles < was.maxFiles);
const partOf = (parts, i) => {
    const part = parts[i];
    if (part === undefined)
        throw new Error(`glob part ${i + 1} of "${parts.join("")}" is missing`);
    return part;
};
const globWidens = (now, was) => {
    const [a, b] = [now.split(/(\{[^{}]*\})/), was.split(/(\{[^{}]*\})/)];
    if (a.length !== b.length)
        return false;
    const [kept, dropped] = now.startsWith("!") ? [b, a] : [a, b];
    return a.every((part, i) => {
        if (part === b[i])
            return true;
        if (i % 2 === 0)
            return false;
        const members = new Set(partOf(kept, i).slice(1, -1).split(","));
        return partOf(dropped, i).slice(1, -1).split(",").every((m) => members.has(m));
    });
};
export const widens = (now, was) => {
    const [a, b] = [now.split(" & "), was.split(" & ")];
    if (a.length === 1 && b.length === 2)
        return b.includes(now);
    return a.length === b.length && a.every((glob, i) => globWidens(glob, partOf(b, i)));
};
const KINDS = KIND_LADDER.flat();
const TIERS = ["edit", "commit", "boundary"];
const oneOf = (value, options) => options.some((option) => option === value);
const rankOf = (kind) => (oneOf(kind, KINDS) ? kindRank(kind) : -1);
const isTier = (tier) => oneOf(tier, TIERS);
const changedFrom = (was, now) => was !== undefined && was !== now;
const strayRaised = (now, was, tier) => {
    const budget = Object.entries(now).find(([name]) => name === tier)?.[1];
    const previous = Object.entries(was).find(([name]) => name === tier)?.[1];
    return budget !== undefined && previous !== undefined && budget > previous;
};
const raisedTiers = ({ lock, before }, tiers) => tiers.some((tier) => (isTier(tier) ? lock.config.tierBudgetMs[tier] > before.config.tierBudgetMs[tier] : strayRaised(lock.config.tierBudgetMs, before.config.tierBudgetMs, tier)));
export const configLoosened = (w, tiers) => changedFrom(w.before.config.project, w.lock.config.project) ||
    w.lock.config.loopBreakerRepeats > w.before.config.loopBreakerRepeats ||
    (w.lock.config.mode === "audit" && w.before.config.mode !== "audit") ||
    benchLoosened(w.before.config.bench, w.lock.config.bench) ||
    raisedTiers(w, tiers);
export const ruleSets = (set, wardenRoot, before) => {
    const bundledPrinciples = "packs/principles/pack.yaml";
    const principles = before.sources?.[bundledPrinciples] === undefined ? undefined : set.packs.find((pack) => pack.file === join(wardenRoot, bundledPrinciples));
    return {
        upgrades: new Set([...ruleSplits].filter(([, split]) => {
            const source = `packs/${split.pack}/pack.yaml`;
            const practice = set.packs.find((p) => p.file === join(wardenRoot, source))?.practices.find((p) => p.id === split.practice);
            return before.sources?.[source] !== undefined && Object.entries(split.replacements).every(([id, target]) => !(id in before.guardrails) && practice?.guardrails.some((g) => g.id === id && g.implementation === target));
        }).map(([id]) => id)),
        reviewGates: new Set(set.packs.filter(p => p.file === join(wardenRoot, "packs/review/pack.yaml") && before.sources?.["packs/review/pack.yaml"] !== undefined)
            .flatMap(p => p.practices.flatMap(practice => practice.guardrails.map(rule => rule.id))).filter(id => ["review-candidate-tests", "review-regression-witness"].includes(id))),
        bundled: new Set(principles?.practices.flatMap((practice) => practice.guardrails.map((guardrail) => guardrail.id))),
        locals: new Set(set.packs.filter((pack) => !pack.file.startsWith(join(wardenRoot, "packs") + sep)).flatMap((pack) => pack.practices.flatMap((practice) => practice.guardrails.map((guardrail) => guardrail.id)))),
    };
};
const kindChange = (now, was) => {
    const known = was.kind !== undefined;
    if (!known)
        return { known, stronger: false, lintToRuntime: false };
    return {
        known,
        stronger: was.kind === "instruction" && rankOf(now.kind) < rankOf(was.kind),
        lintToRuntime: was.kind === "lint" && now.kind === "runtime" && now.implementation.startsWith("cmd:"),
    };
};
const weakenedKind = (now, was, id, change) => {
    if (!change.known || change.lintToRuntime || !(rankOf(now.kind) > rankOf(was.kind)))
        return [];
    return [{ file: LOCK_PATH, detail: "weakened-kind", guardrail: id, was: was.kind }];
};
const noLongerRuns = (now, was) => !was.runs.every((run) => now.runs.includes(run));
const noLongerCovers = (now, was) => !was.paths.every((path) => now.paths.some((candidate) => widens(candidate, path)));
const lostProjectScope = (now, was) => was.scope === "project" && now.scope !== "project";
const needsChanged = (now, was, local) => local && ((now.needs !== undefined && canonicalJson(now.needs) !== canonicalJson(was.needs ?? null)) ||
    (now.target !== undefined && canonicalJson(now.target) !== canonicalJson(was.target ?? null)));
const becameBenchmark = (now, was) => was.benchmark === undefined && now.benchmark === "fixed-input";
const preservesOptions = (now, was) => {
    if (canonicalJson(now.options) === canonicalJson(was.options))
        return true;
    if (was.implementation !== "eslint:no-restricted-syntax")
        return false;
    const previous = was.options;
    const current = now.options;
    if (!Array.isArray(previous) || !Array.isArray(current) || current.length <= previous.length)
        return false;
    return canonicalJson(current.slice(0, previous.length)) === canonicalJson(previous);
};
const differentlyBuilt = (now, was, settings) => now.implementation !== was.implementation ||
    !preservesOptions(now, was) ||
    canonicalJson(now.settings ?? null) !== canonicalJson(settings);
const weaker = (now, was, expected) => now.budgetMs > was.budgetMs ||
    noLongerRuns(now, was) ||
    lostProjectScope(now, was) ||
    needsChanged(now, was, expected.local) ||
    becameBenchmark(now, was) ||
    noLongerCovers(now, was) ||
    (!expected.stronger && differentlyBuilt(now, was, expected.settings));
const loosenedGuardrail = (guardrail) => [{ file: LOCK_PATH, detail: "loosened", guardrail }];
export const lockLoosened = () => [{ file: LOCK_PATH, detail: "loosened" }];
function expectedGateSettings(was, now) {
    if (!was.settings && !now.settings)
        return null;
    const settings = { ...was.settings };
    if (now.settings?.auditRequirements === undefined)
        delete settings.auditRequirements;
    else
        settings.auditRequirements = now.settings.auditRequirements;
    return settings;
}
const guardReview = (r) => {
    const { now, was, id } = r;
    if (now === undefined)
        return loosenedGuardrail(id);
    const change = kindChange(now, was);
    const settings = r.reviewGate ? expectedGateSettings(was, now) : was.settings ?? (r.bundled ? { contractExports: [] } : null);
    const expected = { local: r.local, settings, stronger: change.stronger };
    return [...weakenedKind(now, was, id, change), ...(weaker(now, was, expected) ? loosenedGuardrail(id) : [])];
};
const preservesRule = (now, was, target) => {
    if (!now || now.implementation !== target || now.budgetMs > was.budgetMs)
        return false;
    const { needs, ...current } = now;
    const { needs: previous, ...original } = was;
    const allowed = new Set((previous ?? []).map((need) => canonicalJson(need)));
    return (needs ?? []).every((need) => allowed.has(canonicalJson(need))) &&
        canonicalJson({ ...current, implementation: was.implementation, version: was.version, budgetMs: was.budgetMs }) === canonicalJson(original);
};
const replacedRule = ({ lock }, rules, id, was) => {
    const split = ruleSplits.get(id);
    return rules.upgrades.has(id) && lock.guardrails[id] === undefined && split?.previous === was.implementation &&
        Object.entries(split.replacements).every(([child, target]) => preservesRule(lock.guardrails[child], was, target));
};
export const guardrailTampering = (w, rules) => Object.entries(w.before.guardrails).flatMap(([id, was]) => replacedRule(w, rules, id, was) ? [] : guardReview({ now: w.lock.guardrails[id], was, id, local: rules.locals.has(id), bundled: rules.bundled.has(id), reviewGate: rules.reviewGates.has(id) }));
const editedSource = (key, { before, lock }) => ((/^\.warden\/packs\/[^/]+\/./.test(key) && !key.endsWith("/pack.yaml")) || key.startsWith(PROJECT_SOURCE)) && before.sources[key] !== lock.sources[key];
export const loosenedBySources = (w) => {
    const edited = Object.keys(w.before.sources ?? {}).filter((key) => editedSource(key, w));
    return edited.length === 0 ? [] : lockLoosened();
};
export const loosenedBaselines = async (w, at) => {
    const renames = await renamesAt(w.root, at);
    const baseBaseline = carryRenames(parseBaseline(showAtCommit(w.root, at, BASELINE_PATH) ?? "{}"), renames);
    const found = [];
    for (const [id, entries] of Object.entries(carryRenames(readBaseline(w.root), renames))) {
        if (id in w.lock.guardrails && !(id in w.before.guardrails))
            continue;
        for (const [file, n] of Object.entries(entries)) {
            if (!readSnapshot(pathExists(join(w.root, file))))
                continue;
            if (n > (baseBaseline[id]?.[file] ?? 0))
                found.push({ file: BASELINE_PATH, detail: "loosened", guardrail: id });
        }
    }
    return found;
};
const movedSources = ({ before, lock }) => Object.keys({ ...before.sources, ...lock.sources }).filter((key) => (key.startsWith(".warden/") || (key.startsWith(PROJECT_SOURCE) && key in (before.sources ?? {}))) && before.sources?.[key] !== lock.sources[key]);
export const withSources = (found, w) => {
    const sources = movedSources(w);
    return sources.length === 0 ? found : found.map((t) => (t.file === LOCK_PATH && t.detail === "loosened" ? { ...t, sources } : t));
};
