import { directoryItems, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileBytes, fileText } from "../io/sources/file-contents.js";
import { processResult } from "../io/sources/process-output.js";
import { dirname, join } from "node:path";
import { TSC_CONFIG_SOURCE } from "../adapters/tsc-config.js";
import { expectedOutputs } from "../compiler/compile.js";
import { LOCK_PATH, locksTypes, PROJECT_SOURCE, canonicalJson, olderThan, readLock, sha256 } from "../compiler/lock.js";
import { RecordError, readText } from "../records/load.js";
import { BASELINE_PATH, projectWideEntries, readBaseline } from "./baseline.js";
import { containsHead, headCommit, lastCommittedText, showAtCommit, trackedFiles } from "./changed.js";
import { historyOf, mergeBase, mergeBaseForScan, resolveBaseCommit } from "./changed-git.js";
import { changeSignaturesAt } from "./changed-signatures.js";
import { configLoosened, guardrailTampering, lockLoosened, loosenedBaselines, loosenedBySources, parsedOrSkipped, readBaseLockAt, ruleSets, withSources } from "./tamper-lock.js";
const SETTINGS_FILES = [".claude/settings.json", ".claude/settings.local.json"];
export const SIGNERS_FILE = "allowed_signers";
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const field = (value, key) => (isObject(value) ? value[key] : undefined);
const tempsIn = (root, dir, recursive) => {
    if (!readSnapshot(pathExists(join(root, dir))))
        return [];
    return readSnapshot(directoryItems(join(root, dir), { withFileTypes: true })).flatMap((entry) => {
        const path = dir === "." ? entry.name : `${dir}/${entry.name}`;
        if (entry.isDirectory())
            return recursive ? tempsIn(root, path, true) : [];
        return entry.name.includes(".warden-tmp-") ? [path] : [];
    });
};
const leftoverTemps = (root, lock) => {
    const parents = Object.keys(lock?.generated ?? {}).map((key) => dirname(key));
    const shallow = [...new Set(parents)].flatMap((dir) => tempsIn(root, dir, false));
    return [...new Set([...tempsIn(root, ".warden", true), ...shallow])].sort();
};
const readJson = async (root, file) => {
    const text = await readText(join(root, file));
    if (text === undefined)
        return undefined;
    try {
        return JSON.parse(text);
    }
    catch (cause) {
        throw new RecordError(file, "", `not valid JSON: ${isObject(cause) ? cause.message : undefined}. Next action: fix the JSON in ${file}, then run warden check again`);
    }
};
export function recordedBases(root) {
    return historyOf(root, LOCK_PATH).flatMap((text) => parsedOrSkipped(text).flatMap((lock) => {
        const value = field(field(lock, "config"), "base");
        return typeof value === "string" ? [value] : [];
    }));
}
export function readBaseLock(root, comparison) {
    return readBaseLockAt(root, comparison, mergeBase(root, comparison));
}
const configuredBase = (head) => {
    if (head === null || head === undefined)
        throw new Error(`${LOCK_PATH} at HEAD parses to ${JSON.stringify(head)} instead of a lock`);
    return field(field(head, "config"), "base");
};
const movedFrom = (before, head) => before.config.base !== undefined && before.config.base !== configuredBase(head);
const movedBase = (w, comparison, heads) => {
    const differentBases = heads.filter((head) => movedFrom(w.before, head));
    if (differentBases.length === 0)
        return [];
    const base = typeof comparison === "string" ? comparison : comparison.name;
    const restoring = base === recordedBases(w.root).at(-1) && containsHead(w.root, comparison);
    if (!restoring || differentBases.some((head) => configuredBase(head) !== base))
        return [{ file: LOCK_PATH, detail: "base-moved" }];
    return [];
};
const loosened = async ({ set, wardenRoot, comparison, at, lock }) => {
    const { root } = set;
    const before = readBaseLockAt(root, comparison, at);
    if (before === undefined)
        return [];
    const w = { root, lock, before };
    const tiers = Object.keys(lock.config.tierBudgetMs);
    const committed = lastCommittedText(root, LOCK_PATH);
    const heads = [lock, ...(committed === undefined ? [] : parsedOrSkipped(committed))];
    const found = [
        ...movedBase(w, comparison, heads),
        ...(configLoosened(w, tiers) ? lockLoosened() : []),
        ...guardrailTampering(w, ruleSets(set, wardenRoot, before)),
        ...loosenedBySources(w),
    ];
    return withSources([...found, ...await loosenedBaselines(w, at)], w);
};
const unsignedChanges = ({ root, at, head, wardenRoot, staged }) => {
    const signers = join(wardenRoot, SIGNERS_FILE);
    const listed = readSnapshot(pathExists(signers)) && readSnapshot(fileText(signers, "utf8")).trim() !== "";
    const { files, restore } = changeSignaturesAt({ root, at, head, dir: ".warden", allowedSignersFile: signers, staged, alongside: [BASELINE_PATH] });
    const failed = [...files].filter(([file]) => file !== BASELINE_PATH);
    if (!listed)
        return failed.map(([file]) => ({ file, detail: "no-allowed-signers" }));
    if (failed.some(([, status]) => status !== "N") && readSnapshot(processResult("ssh-keygen", ["-?"])).error !== undefined) {
        throw new RecordError("", "", "ssh-keygen is not on PATH, so signatures on .warden changes cannot be checked. Next action: install OpenSSH so ssh-keygen is on PATH, then run warden check again.");
    }
    return failed.map(([file, status]) => ({ file, detail: status === "N" ? "unsigned" : "untrusted-signature", restore }));
};
const committedByOlder = (root, head, lock, expected) => {
    if (head === undefined || !/^\d+\.\d+\.\d+$/.test(lock.warden) || !olderThan(lock.warden, expected.warden))
        return false;
    const committed = showAtCommit(root, head, LOCK_PATH);
    return committed !== undefined && committed === readSnapshot(fileText(join(root, LOCK_PATH), "utf8")) &&
        canonicalJson(lock) === canonicalJson(JSON.parse(committed));
};
const samePolicy = (lock, expected) => {
    const policy = ({ generated, ...rest }) => canonicalJson({ ...rest, tools: null, warden: null, generated: Object.keys(generated).sort() });
    return policy(lock) === policy(expected);
};
const BUNDLED_SOURCE = "packs/";
const disabledHooks = async (root) => {
    const found = [];
    for (const file of SETTINGS_FILES) {
        const value = await readJson(root, file);
        if (isObject(value) && value.disableAllHooks === true)
            found.push({ file, detail: "hooks-disabled" });
    }
    return found;
};
const unchanged = (s, file) => file.startsWith(PROJECT_SOURCE) &&
    s.expected.sources[file] === undefined &&
    readSnapshot(pathExists(join(s.root, file))) &&
    sha256(readSnapshot(fileBytes(join(s.root, file))).toString("latin1")) === s.lock.sources[file];
const differingSources = (s) => [...new Set([...Object.keys(s.lock.sources), ...Object.keys(s.expected.sources)])].sort()
    .filter((file) => s.lock.sources[file] !== s.expected.sources[file] && !unchanged(s, file));
const inheritanceOf = async (d, differing, historical) => {
    const older = historical && committedByOlder(d.root, d.head, d.lock, d.expected);
    return { older, at: older && differing.some((file) => file.startsWith(BUNDLED_SOURCE)) ? await mergeBaseForScan(d.root, d.comparison, d.head) : undefined };
};
const inheritedLock = (d, at) => at !== undefined && showAtCommit(d.root, at, LOCK_PATH) === readSnapshot(fileText(join(d.root, LOCK_PATH), "utf8"));
const driftTampering = (d, differing, inherited) => {
    const drift = differing.filter((file) => !inherited || !file.startsWith(BUNDLED_SOURCE));
    const tracked = trackedFiles(d.root, drift.filter((file) => file.startsWith(".warden/") && readSnapshot(pathExists(join(d.root, file)))));
    return drift.map((file) => file.startsWith(TSC_CONFIG_SOURCE)
        ? { file: file.slice(TSC_CONFIG_SOURCE.length), detail: "typescript-config-drift" }
        : { file, detail: "source-drift", ...(file.startsWith(".warden/") && readSnapshot(pathExists(join(d.root, file))) && !tracked.has(file) ? { untracked: true } : {}) });
};
const lockDrift = (d, drift, inheritance, inherited) => {
    const lockDiffers = canonicalJson({ ...d.lock, tools: null }) !== canonicalJson({ ...d.expected, tools: null });
    return drift.length === 0 && lockDiffers && !inherited && !(inheritance.older && samePolicy(d.lock, d.expected));
};
const generatedDrift = async (d) => {
    const found = [];
    for (const [file, hash] of Object.entries(d.lock.generated)) {
        const actual = await readText(join(d.root, file));
        if (actual === undefined || sha256(actual) !== hash)
            found.push({ file, detail: "generated-drift" });
    }
    return found;
};
export async function findTampering(set, wardenRoot, base, { staged, historicalLock = false }) {
    const root = set.root;
    const head = headCommit(root);
    const lock = readSnapshot(pathExists(join(root, LOCK_PATH))) ? readLock(root) : undefined;
    const found = leftoverTemps(root, lock).map((file) => ({ file, detail: "leftover-temp" }));
    found.push(...await disabledHooks(root));
    if (lock === undefined)
        return [...found, { file: LOCK_PATH, detail: "missing-lock" }];
    const expected = await expectedOutputs(set, root, wardenRoot, locksTypes(lock));
    const sources = { root, lock, expected: expected.lock };
    const differing = differingSources(sources);
    const d = { ...sources, head, comparison: typeof base === "string" ? (resolveBaseCommit(root, base) ?? base) : base };
    const inheritance = await inheritanceOf(d, differing, historicalLock);
    const inherited = inheritedLock(d, inheritance.at);
    const drift = driftTampering(d, differing, inherited);
    found.push(...drift);
    if (lockDrift(d, drift, inheritance, inherited))
        found.push({ file: LOCK_PATH, detail: "lock-drift" });
    found.push(...await generatedDrift(d));
    found.push(...projectWideEntries(readBaseline(root)).map((guardrail) => ({ file: BASELINE_PATH, detail: "loosened", guardrail })));
    const at = inheritance.at ?? (await mergeBaseForScan(root, d.comparison, head));
    const weakened = await loosened({ set, wardenRoot, comparison: d.comparison, at, lock });
    const unsigned = unsignedChanges({ root, at, head: head ?? "HEAD", wardenRoot, staged });
    if (headCommit(root) === head)
        return [...found, ...weakened, ...unsigned];
    throw new RecordError(root, "", "the checkout's HEAD changed during the rule integrity scan. Next action: rerun Warden against the current HEAD");
}
