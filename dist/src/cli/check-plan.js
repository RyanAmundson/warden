import { pathExists, pathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { join, relative, resolve } from "node:path";
import { RecordError } from "../records/load.js";
import { enabledOn, pathGroups } from "../records/paths.js";
import { matchesRule } from "../records/select.js";
import { projectInventory } from "../runner/baseline.js";
import { changedFiles, hasPathCommitIndex, sparseMode, stagedFiles, stagedMismatch, trackedFiles, unstagedFiles } from "../runner/changed.js";
import { waitingRules } from "../runner/needs.js";
import { finish, report } from "./check-record.js";
import { cacheableFileLint } from "./check-run.js";
const selectGuardrails = (set, rule) => {
    const gs = set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.filter((g) => g.kind !== "instruction" && (rule === undefined || matchesRule(x, g, rule)))));
    if (rule !== undefined && gs.length === 0)
        throw new RecordError("", "/rule", `no Practice or Guardrail has id "${rule}"`);
    return gs;
};
const guardrailsOf = (set, implementation) => selectGuardrails(set, undefined).filter((g) => g.implementation === implementation);
const scannedFiles = (root, base, paths) => {
    if (paths === undefined)
        return changedFiles(root, base).filter((f) => readSnapshot(pathExists(join(root, f))) && readSnapshot(pathStatus(join(root, f))).isFile());
    return paths.map((p) => {
        const file = relative(root, resolve(root, p));
        if (file.startsWith("..") || !readSnapshot(pathExists(join(root, file))) || !readSnapshot(pathStatus(join(root, file))).isFile()) {
            throw new RecordError("", "/paths", `${p} is not a file in ${root}`);
        }
        return file;
    });
};
const refuseSnapshot = ({ snapshotPack, paths, rule }, audit, pack) => {
    if (snapshotPack !== undefined && (!audit || pack === undefined || paths !== undefined || rule !== undefined)) {
        throw new RecordError("", "/snapshot-pack", "Choose one enabled pack for a full snapshot audit.");
    }
};
const waitingOf = (due, idle) => due.flatMap((g) => {
    const needs = idle.get(g.id);
    return needs === undefined ? [] : [{ guardrail: g.id, needs }];
});
const refuseOtherTier = ({ audit, live, opts }, matching, due) => {
    const { rule } = opts;
    if (!audit || rule === undefined || due.length > 0)
        return;
    const otherTier = live.tier === "edit" ? "boundary" : "edit";
    const action = matching.some((g) => g.runs.includes(otherTier)) ? `run warden audit --tier ${otherTier} --rule ${rule}` : "choose a rule that runs at the edit or boundary tier";
    throw new RecordError("", "/rule", `${rule} does not run in the ${live.tier} tier. Next action: ${action}.`);
};
const selectionOf = ({ set, live }, chosen) => {
    const selected = new Set(chosen.map((g) => g.id));
    const comments = guardrailsOf(set, "eslint:warden/no-comments");
    const directives = guardrailsOf(set, "eslint:warden/no-suppressions");
    if (comments.some((g) => selected.has(g.id))) {
        for (const g of directives)
            if (g.runs.includes(live.tier))
                selected.add(g.id);
    }
    return selected;
};
export const planOf = (s) => {
    const { set, opts, audit, live } = s;
    const all = selectGuardrails(set, undefined);
    const pack = opts.snapshotPack === undefined ? undefined : set.packs.find(({ id }) => id === opts.snapshotPack);
    refuseSnapshot(opts, audit, pack);
    const matching = selectGuardrails(pack === undefined ? set : { ...set, packs: [pack] }, opts.rule);
    const due = matching.filter((g) => g.runs.includes(live.tier));
    const idle = waitingRules(set, s.root, { mergeBase: s.mergeBase, applies: (g) => g.runs.includes(live.tier) || cacheableFileLint(g) });
    const chosen = due.filter((g) => !idle.has(g.id));
    refuseOtherTier(s, matching, due);
    const selected = selectionOf(s, chosen);
    const lintChosen = pack === undefined && chosen.some(cacheableFileLint);
    const guardrails = all.filter((g) => !idle.has(g.id) && (lintChosen && cacheableFileLint(g) || selected.has(g.id)));
    return { known: new Set(all.map((g) => g.id)), pack, chosen, waiting: waitingOf(due, idle), selected, guardrails };
};
const listedOf = async ({ root, comparison, opts, set }, pack) => {
    if (pack === undefined)
        return scannedFiles(root, comparison, opts.paths);
    const inventory = await projectInventory(root);
    const nonRegular = new Set(inventory.nonRegular);
    const paths = set.config.packs.find((configured) => configured.id === pack.id)?.paths ?? [];
    const groups = pathGroups([], paths);
    return inventory.entries.filter((file) => !nonRegular.has(file) && enabledOn(file, groups));
};
const indexedLintOnly = (onlyCommit, opts, guardrails, blobRules) => onlyCommit && opts.paths === undefined && blobRules.length > 0 && guardrails.every((g) => g.scope !== "project" && blobRules.includes(g));
const uncheckedOf = (s, guardrails, listed) => {
    const { live, opts, root } = s;
    const commit = live.tier === "commit";
    const unstaged = new Set(commit ? unstagedFiles(root) : []);
    const onlyCommit = commit && opts.trigger === "git-commit" && hasPathCommitIndex(root);
    const blobRules = guardrails.filter((g) => g.kind === "lint" && g.implementation.startsWith("eslint:"));
    const indexedLint = indexedLintOnly(onlyCommit, opts, guardrails, blobRules);
    const committing = indexedLint ? new Set(stagedFiles(root)) : undefined;
    const tracked = committing === undefined ? undefined : trackedFiles(root, listed);
    const scanned = committing === undefined ? listed : listed.filter((f) => tracked?.has(f) === true && (committing.has(f) || !unstaged.has(f)));
    return { scanned, unstaged, onlyCommit, indexedLint, blobRules };
};
const unstagedRun = (s, scanned, notes) => finish(s, { project: s.project, outcome: "unstaged", files: scanned, judged: { set: s.set, notes } }, report({ failures: [], set: s.set, opts: s.opts, notes, audit: false, advisory: s.advisory }));
const refuseUnstaged = async (s, u) => {
    if (s.live.tier !== "commit")
        return { ...u, absent: [], inherited: [] };
    const differing = u.scanned.filter((f) => u.unstaged.has(f));
    if (differing.length > 0)
        return unstagedRun(s, u.scanned, { unstaged: differing, base: s.base, sparse: sparseMode(s.root) });
    const mismatch = stagedMismatch(s.root, s.comparison, u.indexedLint);
    if (mismatch.paths.length > 0)
        return unstagedRun(s, u.scanned, { unstaged: mismatch.paths, hidden: mismatch.hidden, base: s.base, sparse: sparseMode(s.root) });
    return { ...u, absent: s.opts.paths === undefined ? mismatch.absent : [], inherited: mismatch.inherited ?? [] };
};
const withoutInherited = ({ scanned, ...rest }) => {
    if (rest.inherited.length === 0)
        return { scanned, ...rest };
    const projected = new Set(rest.inherited.map(({ path }) => path));
    return { ...rest, scanned: scanned.filter((file) => !projected.has(file)) };
};
export const scopeOf = async (s, plan) => {
    const listed = await listedOf(s, plan.pack);
    const scope = await refuseUnstaged(s, uncheckedOf(s, plan.guardrails, listed));
    return typeof scope === "number" ? scope : withoutInherited(scope);
};
