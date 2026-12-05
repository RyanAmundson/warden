import { waitingForAuditReview } from "../review/audit-requirements.js";
import { renameSync, unlinkSync, writeFileSync } from "../io/sinks/files.js";
import { canonicalPath, linkStatus, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileDescriptor, fileText, releaseDescriptor } from "../io/sources/file-contents.js";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { loadRecords, parseConfig } from "../records/load.js";
import { worktreeWaitingRules } from "../runner/needs.js";
import { lazyWorktreeFiles } from "../runner/changed-git.js";
import { jevReadiness, packDefinition, packDetails } from "./pack-details.js";
import { packCatalog } from "./packs.js";
import { configEntry, withRequired } from "./switch-on.js";
import { isRecord } from "./type-guards.js";
export class PackSettingsError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
const revisionOf = (text) => createHash("sha256").update(text).digest("hex");
function readConfig(root, project) {
    const folder = join(root, ".warden");
    if (!readSnapshot(linkStatus(root)).isDirectory() || readSnapshot(canonicalPath(root)) !== root || !readSnapshot(linkStatus(folder)).isDirectory()) {
        throw new PackSettingsError(422, "Use a real project checkout and a regular .warden directory.");
    }
    return readPolicyConfig(folder, project);
}
function readPolicyConfig(folder, project) {
    const file = join(folder, "config.yaml");
    const stat = readSnapshot(linkStatus(file));
    if (!stat.isFile() || stat.nlink !== 1)
        throw new PackSettingsError(422, "Use a regular project-owned config file.");
    const text = readSnapshot(fileText(file, "utf8"));
    const config = parseConfig(file, text);
    if (config.project !== project)
        throw new PackSettingsError(409, "The configuration belongs to a different Warden project.");
    return { file, folder, text, config, stat, revision: revisionOf(text) };
}
async function packContext({ root, project, wardenRoot, publishedPolicy }) {
    const { text, revision } = publishedPolicy === undefined ? readConfig(root, project) : readPolicyConfig(publishedPolicy, project);
    const catalog = await packCatalog(root, wardenRoot, text, publishedPolicy);
    const packs = catalog.map(({ row: { id, on } }) => ({ id, on, required: id === "core" && on }));
    return { catalog, text, revision, packs };
}
const waitingIn = async ({ root, wardenRoot, publishedPolicy }, text, packId) => {
    let waiting = {};
    if (readSnapshot(pathExists(root))) {
        const set = await loadRecords(root, wardenRoot, text, publishedPolicy);
        const selected = new Set(set.packs.find(({ id }) => id === packId)?.practices.flatMap(({ guardrails }) => guardrails) ?? []);
        const rules = await worktreeWaitingRules(set, root, { lockFile: join(publishedPolicy ?? join(root, ".warden"), "lock.json"), applies: (rule) => packId === undefined || selected.has(rule) });
        waiting = { ...Object.fromEntries(rules), ...(packId === undefined || packId === "review" ? await waitingForAuditReview(set) : {}) };
    }
    return waiting;
};
export async function packSettings(root, project, wardenRoot, options) {
    const policy = { root, project, wardenRoot, publishedPolicy: options?.publishedPolicy };
    const { catalog, text, revision, packs } = await packContext(policy);
    const view = options?.view ?? "full";
    if (view !== "full") {
        const visible = view === "list" ? [] : catalog.filter(({ row }) => view !== "status" || row.on);
        return { root, revision, packs, details: visible.map(({ pack }) => packDefinition(pack)), packList: catalog.map(({ row }) => ({ id: row.id, source: row.source, on: row.on, rules: Object.values(row.kinds).reduce((sum, count) => sum + count, 0) })) };
    }
    const details = catalog.map(({ pack }) => packDetails(root, pack));
    const waiting = await waitingIn(policy, text);
    const jevPackIds = details.filter(({ checks }) => checks.some(({ model }) => model?.startsWith("jev-"))).map(({ id }) => id);
    return {
        root,
        revision,
        packs,
        details,
        waiting,
        jev: { ...jevReadiness(), packIds: jevPackIds },
    };
}
export async function packSetup(policy, id) {
    const { catalog, text } = await packContext(policy);
    const selected = catalog.find(({ pack }) => pack.id === id);
    if (selected === undefined)
        throw new PackSettingsError(404, "This pack is unavailable in the selected project.");
    return { ...packDetails(policy.root, selected.pack), waiting: await waitingIn(policy, text, id) };
}
function invalidSettings(row) {
    return row.settings !== undefined && (!row.enabled || !isRecord(row.settings) || Array.isArray(row.settings));
}
function parseChanges(value) {
    if (!Array.isArray(value) || value.length === 0)
        throw new PackSettingsError(400, "Choose at least one pack change.");
    const seen = new Set();
    for (const row of value) {
        if (row === null || typeof row !== "object" || typeof row.id !== "string" || typeof row.enabled !== "boolean" || seen.has(row.id)) {
            throw new PackSettingsError(400, "Send each pack ID once with a boolean selection.");
        }
        if (invalidSettings(row))
            throw new PackSettingsError(400, "Supply pack settings as an object when enabling the pack.");
        seen.add(row.id);
    }
    return value;
}
function selectPacks(available, changes) {
    const packs = new Map(available.map(({ pack }) => [pack.id, pack]));
    const turnedOff = new Set(changes.filter((change) => !change.enabled).map(({ id }) => id));
    const turnedOn = withRequired(packs, changes.filter((change) => change.enabled).map(({ id }) => id));
    const wanted = new Map([...turnedOn.map((id) => [id, true]), ...[...turnedOff].map((id) => [id, false])]);
    const on = new Set(available.map(({ row }) => row).filter((row) => row.on).map(({ id }) => id));
    return { wanted, on, turnedOff };
}
function requireSupported(available, { wanted, on, turnedOff }) {
    for (const { pack } of available) {
        if (!(wanted.get(pack.id) ?? on.has(pack.id)))
            continue;
        const required = pack.requires?.find((id) => turnedOff.has(id));
        if (required !== undefined)
            throw new PackSettingsError(422, `Pack ${pack.id} uses ${required}. Turn ${pack.id} off first.`);
    }
}
async function setPack(document, { root, list, pack, index, enabled, settings }) {
    if (index === -1) {
        const entry = await configEntry(root, pack, list);
        document.addIn(["packs"], settings ? { ...entry, settings: { ...entry.settings, ...settings } } : entry);
    }
    else if (enabled)
        document.deleteIn(["packs", index, "enabled"]);
    else
        document.setIn(["packs", index, "enabled"], false);
    if (index >= 0 && settings) {
        for (const [key, value] of Object.entries(settings))
            document.setIn(["packs", index, "settings", key], value);
    }
}
async function revisedConfig(root, current, available, { wanted, changes, list }) {
    const packs = new Map(available.map(({ row, pack }) => [row.id, { row, pack }]));
    const document = parseDocument(current.text);
    let changed = false;
    for (const [id, enabled] of wanted) {
        const found = packs.get(id);
        if (!found)
            throw new PackSettingsError(422, `Pack ${id} is unavailable for this project.`);
        if (id === "core" && !enabled)
            throw new PackSettingsError(422, "Core protects the other rules and must stay enabled.");
        const settings = changes.find((change) => change.id === id)?.settings;
        if (found.row.on === enabled && !settings)
            continue;
        const index = current.config.packs.findIndex((entry) => entry.id === id);
        await setPack(document, { root, list, pack: found.pack, index, enabled, settings });
        changed = true;
    }
    return changed ? String(document) : undefined;
}
async function editPacks(root, wardenRoot, current, change) {
    if (current.revision !== change.revision)
        throw new PackSettingsError(409, "The config changed. Reload Checks before saving again.");
    const changes = parseChanges(change.input);
    const available = await packCatalog(root, wardenRoot, current.text, current.folder);
    const selection = selectPacks(available, changes);
    requireSupported(available, selection);
    const list = lazyWorktreeFiles(root);
    const output = await revisedConfig(root, current, available, { wanted: selection.wanted, changes, list });
    if (output === undefined)
        return undefined;
    const set = await loadRecords(root, wardenRoot, output, current.folder);
    const enabled = set.packs.filter((pack) => selection.wanted.get(pack.id));
    const rules = new Set(enabled.flatMap((pack) => pack.practices.flatMap((p) => p.guardrails)));
    const waiting = await worktreeWaitingRules(set, root, { enabling: true, applies: (rule) => rules.has(rule), lockFile: join(current.folder, "lock.json") }, list);
    return { config: output, waiting: { ...Object.fromEntries(waiting), ...await waitingForAuditReview({ ...set, packs: enabled }) } };
}
export async function draftPackSettings(root, wardenRoot, publishedPolicy, request) {
    const current = readPolicyConfig(publishedPolicy, request.project);
    const config = await editPacks(root, wardenRoot, current, request);
    if (readPolicyConfig(publishedPolicy, request.project).revision !== current.revision) {
        throw new PackSettingsError(409, "The config changed. Reload Checks before preparing a draft.");
    }
    return config === undefined ? { changed: false } : { changed: true, ...config };
}
export async function savePackSettings(root, project, wardenRoot, { revision, input }) {
    const current = readConfig(root, project);
    const output = await editPacks(root, wardenRoot, current, { revision, input });
    if (output === undefined)
        return { changed: false };
    const temp = join(current.folder, `config.pack-${randomUUID()}.tmp`);
    const latest = readConfig(root, project);
    if (latest.revision !== current.revision || latest.stat.ino !== current.stat.ino || latest.stat.dev !== current.stat.dev) {
        throw new PackSettingsError(409, "The config changed. Reload Checks before saving again.");
    }
    const fd = readSnapshot(fileDescriptor(temp, "wx", current.stat.mode & 0o777));
    try {
        try {
            writeFileSync(fd, output.config);
        }
        finally {
            readSnapshot(releaseDescriptor(fd));
        }
        renameSync(temp, current.file);
    }
    catch (error) {
        unlinkSync(temp);
        throw error;
    }
    return { changed: true, ...(Object.keys(output.waiting).length ? { waiting: output.waiting } : {}) };
}
export async function settingsBody(request) {
    if (request.headers.origin !== `http://${request.headers.host}` || request.headers["content-type"] !== "application/json") {
        throw new PackSettingsError(403, "Save settings from the local Warden dashboard.");
    }
    let body = "";
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        body += chunk;
        if (Buffer.byteLength(body) > 64 * 1024)
            throw new PackSettingsError(413, "The settings request is too large.");
    }
    let value;
    try {
        value = JSON.parse(body);
    }
    catch {
        throw new PackSettingsError(400, "Send settings as JSON.");
    }
    if (!isRecord(value) || Array.isArray(value))
        throw new PackSettingsError(400, "Send a settings object.");
    return value;
}
