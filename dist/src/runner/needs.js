import { accessSync, constants, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { posix, delimiter, isAbsolute, join } from "node:path";
import { LOCK_PATH, canonicalJson, locksTypes, readLockFile } from "../compiler/lock.js";
import { findWardenRoot } from "../records/load.js";
import { matchesPath } from "../records/paths.js";
import { isRepository, treeFiles, worktreeFiles } from "./changed.js";
import { adapters, prefixOf } from "./run.js";
export function accessibleFile(file, mode) {
    try {
        accessSync(file, mode);
        return statSync(file).isFile();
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
export const missingTlcJar = () => {
    const checker = createRequire(import.meta.url)(join(findWardenRoot(), "packs/tla/check.js"));
    try {
        checker.pinnedTlcJar();
        return undefined;
    }
    catch (error) {
        if (!(error instanceof Error))
            throw error;
        return error.message;
    }
};
const missingTool = (need) => {
    if ("tool" in need)
        return missingTlcJar();
    if ("env" in need && !process.env[need.env])
        return `the environment variable ${need.env}`;
    if ("command" in need && !onPath(need.command))
        return `${need.command} on PATH`;
    return undefined;
};
export const missingTools = (g) => needsOf(g).flatMap((need) => missingTool(need) ?? []);
const isEmpty = (value) => value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
const PLACEHOLDER = /\{(\w+)\}/g;
const isRecord = (value) => typeof value === "object" && value !== null;
const propertiesOf = (pack) => {
    const properties = pack.settings?.properties;
    return isRecord(properties) ? properties : {};
};
const defaultOf = (property) => isRecord(property) ? property.default : undefined;
const valuesFor = (key, properties, settings) => {
    const fallback = defaultOf(properties[key]);
    const value = settings?.[key] ?? fallback;
    if (canonicalJson(value ?? null) !== canonicalJson(fallback ?? null))
        return undefined;
    return (Array.isArray(value) ? value : [value]).map(String);
};
const fileGlobs = (pattern, pack, settings) => {
    const properties = propertiesOf(pack);
    let globs = [pattern];
    for (const [placeholder, key] of pattern.matchAll(PLACEHOLDER)) {
        if (key === undefined || !(key in properties))
            continue;
        const values = valuesFor(key, properties, settings);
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
    const globs = fileGlobs(pattern, w.pack, w.settings);
    if (globs === undefined)
        return undefined;
    const found = (files, onDisk) => globs.some((glob) => files.some((file) => matchesPath(file, glob) && (!onDisk || existsSync(join(w.root, file)))));
    return found(w.now(), true) || found(w.before(), false) ? undefined : named(globs);
};
const missingNeed = (need, w) => {
    if ("units" in need)
        return w.set.config.units === undefined ? "a Unit under units in .warden/config.yaml" : undefined;
    if ("setting" in need)
        return isEmpty(w.settings?.[need.setting]) ? `a value for the ${need.setting} setting of pack ${w.pack.id} in .warden/config.yaml` : undefined;
    if ("file" in need)
        return missingFile(need.file, w);
    return missingTool(need);
};
const firstMissing = (g, w) => {
    for (const need of needsOf(g)) {
        const thing = missingNeed(need, w);
        if (thing !== undefined)
            return thing;
    }
    return undefined;
};
const needsTypes = (g, waiting) => !waiting.has(g.id) && g.kind !== "instruction" && prefixOf(g) === "tsc";
const noteWaits = (g, w) => {
    const thing = firstMissing(g, w);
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
export function waitingRules(set, root, { mergeBase, lockFile = join(root, LOCK_PATH), applies = () => true } = {}) {
    const untyped = existsSync(lockFile) && !locksTypes(readLockFile(lockFile));
    const state = { set, root, applies, untyped, waiting: new Map(), ...lazyFiles(root, mergeBase) };
    for (const pack of set.packs)
        notePack(pack, state);
    return state.waiting;
}
