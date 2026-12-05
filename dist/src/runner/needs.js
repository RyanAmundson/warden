import * as constants from "node:constants";
import { pathAccess, pathExists, pathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { posix, delimiter, isAbsolute, join } from "node:path";
import { LOCK_PATH, canonicalJson, locksTypes, readLockFile } from "../compiler/lock.js";
import { bundledTlcRule, missingTlcJar } from "./tlc.js";
import { matchesPath } from "../records/paths.js";
import { isRepository, treeFiles, worktreeFiles } from "./changed.js";
import { lazyWorktreeFiles } from "./changed-git.js";
import { adapters, prefixOf } from "./run.js";
export function accessibleFile(file, mode) {
    try {
        readSnapshot(pathAccess(file, mode));
        return readSnapshot(pathStatus(file)).isFile();
    }
    catch {
        return false;
    }
}
export const onPath = (name) => (process.env.PATH ?? "").split(delimiter)
    .some((dir) => isAbsolute(dir) && accessibleFile(join(dir, name), constants.X_OK));
const needsOf = (g) => g.kind === "instruction" ? [] : [
    ...(adapters.get(prefixOf(g))?.needs ?? []),
    ...(g.unitExample === undefined ? [] : [{ units: true }]),
    ...(g.needs ?? []),
];
const missingTool = (g, need) => {
    if ("env" in need && need.env === "WARDEN_TLC_JAR" && bundledTlcRule(g))
        return missingTlcJar();
    if ("env" in need && !process.env[need.env])
        return `the environment variable ${need.env}`;
    if ("command" in need && !onPath(need.command))
        return `${need.command} on PATH`;
    return undefined;
};
export const missingTools = (g) => needsOf(g).flatMap((need) => missingTool(g, need) ?? []);
const isEmpty = (value) => value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
const PLACEHOLDER = /\{(\w+)\}/g;
const isRecord = (value) => typeof value === "object" && value !== null;
const propertiesOf = (pack) => {
    const properties = pack.settings?.properties;
    return isRecord(properties) ? properties : {};
};
const defaultOf = (property) => isRecord(property) ? property.default : undefined;
const valuesFor = (key, properties, settings, enabling) => {
    const fallback = defaultOf(properties[key]);
    const value = settings?.[key] ?? fallback;
    if (!enabling && canonicalJson(value ?? null) !== canonicalJson(fallback ?? null))
        return undefined;
    return (Array.isArray(value) ? value : [value]).map(String);
};
const fileGlobs = (pattern, pack, settings, enabling) => {
    const properties = propertiesOf(pack);
    let globs = [pattern];
    for (const [placeholder, key] of pattern.matchAll(PLACEHOLDER)) {
        if (key === undefined || !(key in properties))
            continue;
        const values = valuesFor(key, properties, settings, enabling);
        if (values === undefined)
            return undefined;
        globs = globs.flatMap((glob) => values.map((v) => posix.normalize(glob.replace(placeholder, () => v))));
    }
    return globs;
};
const named = (globs) => `${globs.some((glob) => /[*?{[]/.test(glob)) ? "a file that matches" : "the file"} ${globs.join(" or ")}`;
const COMPILE_TYPES = "warden compile, because the lock does not hold tsconfig.json yet";
const lazyFiles = (root, mergeBase) => {
    let listed;
    let earlier;
    const now = () => listed ??= isRepository(root) ? worktreeFiles(root) : [];
    const before = () => earlier ??= mergeBase === undefined ? [] : treeFiles(root, mergeBase);
    return { now, before };
};
const missingFile = (pattern, w) => {
    const globs = fileGlobs(pattern, w.pack, w.settings, w.enabling);
    if (globs === undefined)
        return undefined;
    const found = (glob) => w.now().some((file) => matchesPath(file, glob) && readSnapshot(pathExists(join(w.root, file)))) ||
        w.before().some((file) => matchesPath(file, glob));
    const absent = globs.filter((glob) => !found(glob));
    if (!globs.length)
        return `a project path for ${pattern} in pack ${w.pack.id}`;
    if (w.enabling)
        return absent.map((glob) => named([glob])).join(" and ") || undefined;
    return absent.length === globs.length ? named(globs) : undefined;
};
const missingCompanion = ({ suffix, beside }, w) => {
    const paired = (files) => {
        const existing = new Set(files);
        return files.some((file) => file.endsWith(beside) && existing.has(file.slice(0, -beside.length) + suffix));
    };
    const candidates = w.now().filter((file) => (file.endsWith(suffix) || file.endsWith(beside)) && readSnapshot(pathExists(join(w.root, file))));
    return paired(candidates) || paired(w.before()) ? undefined : `a *${suffix} beside its matching *${beside}`;
};
const hasUnitLayout = (w) => !!w.set.config.units?.some((unit) => w.set.config.unitKinds?.[unit.kind]?.layout !== undefined);
const missingUnit = (need, w) => {
    if ("unitLayout" in need)
        return hasUnitLayout(w) ? undefined : "layout patterns for a declared Unit kind in .warden/config.yaml";
    if ("units" in need && !w.set.config.units?.length)
        return "a Unit under units in .warden/config.yaml";
    return undefined;
};
const missingNeed = (g, need, w) => {
    if ("companion" in need)
        return missingCompanion(need.companion, w);
    if ("setting" in need)
        return isEmpty(w.settings?.[need.setting]) ? `a value for the ${need.setting} setting of pack ${w.pack.id} in .warden/config.yaml` : undefined;
    if ("file" in need)
        return missingFile(need.file, w);
    return missingUnit(need, w) ?? missingTool(g, need);
};
const missingInputs = (g, w) => {
    const missing = needsOf(g).flatMap((need) => missingNeed(g, need, w) ?? []);
    return missing.length ? missing.join(" and ") : undefined;
};
const needsTypes = (g, waiting) => !waiting.has(g.id) && g.kind !== "instruction" && prefixOf(g) === "tsc";
const noteWaits = (g, w) => {
    const thing = missingInputs(g, w);
    if (thing !== undefined)
        w.waiting.set(g.id, thing);
    if (w.untyped && needsTypes(g, w.waiting))
        w.waiting.set(g.id, COMPILE_TYPES);
};
const notePack = (pack, state) => {
    const settings = state.set.config.packs.find((p) => p.id === pack.id)?.settings;
    const w = { ...state, pack, settings };
    for (const g of pack.practices.flatMap((x) => x.guardrails).filter(state.applies))
        noteWaits(g, w);
};
export function waitingRules(set, root, { enabling = false, mergeBase, lockFile = join(root, LOCK_PATH), applies = () => true, files } = {}) {
    const untyped = readSnapshot(pathExists(lockFile)) && !locksTypes(readLockFile(lockFile));
    const state = { set, root, applies, enabling, untyped, waiting: new Map(), ...lazyFiles(root, mergeBase) };
    if (files !== undefined)
        state.now = files;
    for (const pack of set.packs)
        notePack(pack, state);
    return state.waiting;
}
const needsWorktreeFiles = (set, pack, { applies, enabling = false }) => {
    const settings = set.config.packs.find(({ id }) => id === pack.id)?.settings;
    const rules = pack.practices.flatMap(({ guardrails }) => guardrails);
    return rules.some((rule) => applies?.(rule) !== false && needsOf(rule).some((need) => "companion" in need || ("file" in need && (fileGlobs(need.file, pack, settings, enabling)?.length ?? 0) > 0)));
};
export async function worktreeWaitingRules(set, root, scope, list = lazyWorktreeFiles(root)) {
    const files = set.packs.some((pack) => needsWorktreeFiles(set, pack, scope)) ? await list() : [];
    return waitingRules(set, root, { ...scope, files: () => files });
}
