import * as constants from "node:constants";
import { canonicalPath, existingLinkStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { descriptorBytes, fileDescriptor, fileText, releaseDescriptor } from "../io/sources/file-contents.js";
import { join, posix } from "node:path";
import { RecordError } from "./load.js";
const safeName = /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/;
const quoteName = (name) => safeName.test(name) ? name : "'" + name.replaceAll("'", "'\\''") + "'";
const pathPattern = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
const relativePath = (file) => !/[\\:\p{Cc}]/u.test(file) && file.split("/").every((part) => part !== "" && part !== "." && part !== "..");
export const toolPath = (file) => pathPattern.test(file) && relativePath(file);
const commandOf = (folder, name) => `${folder === "." ? "npm" : `npm --prefix ${folder}`} run ${name.startsWith("-") ? "-- " : ""}${quoteName(name)}`;
export const normalToolCommand = (command) => command.replace(/^npm --prefix \.\//, "npm --prefix ");
const isFields = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function refuseManifest(file, field) {
    throw new RecordError(file, field, "Use an npm manifest with named scripts or a package-relative bin entry. Next action: correct the reported package.json declaration.");
}
function manifestOf(file, text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return refuseManifest(file, "");
    }
    if (!isFields(parsed))
        return refuseManifest(file, "");
    return parsed;
}
function scriptsOf(file, manifest) {
    const { scripts } = manifest;
    if (scripts === undefined)
        return {};
    if (!isFields(scripts))
        return refuseManifest(file, "/scripts");
    return scripts;
}
function binsOf(file, manifest) {
    const { bin } = manifest;
    const name = typeof manifest.name === "string" ? manifest.name.split("/").at(-1) : undefined;
    if (typeof bin === "string")
        return name === undefined ? refuseManifest(file, "/bin") : { [name]: bin };
    if (bin === undefined)
        return {};
    return isFields(bin) ? bin : refuseManifest(file, "/bin");
}
function scriptEntries(file, folder, scripts) {
    const entries = [];
    for (const [name, script] of Object.entries(scripts)) {
        if (name === "" || /[\p{Cc}]/u.test(name) || typeof script !== "string")
            return refuseManifest(file, `/scripts/${name}`);
        entries.push({ kind: "script", name, command: commandOf(folder, name) });
    }
    return entries;
}
function binEntries(file, folder, bins) {
    const entries = [];
    for (const [name, target] of Object.entries(bins)) {
        const local = typeof target === "string" ? target.replace(/^\.\//, "") : "";
        if (name === "" || !toolPath(local))
            return refuseManifest(file, `/bin/${name}`);
        entries.push({ kind: "bin", name, file: posix.join(folder, local) });
    }
    return entries;
}
export function declaredTools(file, text) {
    if (text === undefined)
        return [];
    const manifest = manifestOf(file, text);
    const folder = posix.dirname(file);
    return [...scriptEntries(file, folder, scriptsOf(file, manifest)), ...binEntries(file, folder, binsOf(file, manifest))];
}
export function toolFile(root, file) {
    if (!relativePath(file))
        return undefined;
    const path = join(readSnapshot(canonicalPath(root)), file);
    const stat = readSnapshot(existingLinkStatus(path));
    return stat?.isFile() === true && readSnapshot(canonicalPath(path)) === path ? { path, mode: stat.mode } : undefined;
}
export const LAUNCHER_HEADER_BYTES = 128;
const executable = (mode) => (mode & 0o111) !== 0;
const nodeFile = (file) => /\.[cm]?js$/.test(file);
export function launcherInterpreter(header) {
    const line = header.split("\n", 1)[0] ?? "";
    return /^#!\s*\/(?:usr\/bin\/env\s+(?:-S\s+)?|(?:usr\/)?bin\/)(node|sh|bash)(?:\s|$)/.exec(line)?.[1];
}
export function scriptCommand(root, file, npmBin = false) {
    const entry = toolFile(root, file);
    if (entry === undefined)
        return undefined;
    if (executable(entry.mode))
        return `./${file}`;
    const descriptor = readSnapshot(fileDescriptor(entry.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
    try {
        const header = Buffer.alloc(LAUNCHER_HEADER_BYTES);
        const length = readSnapshot(descriptorBytes(descriptor, header, header.length, 0));
        const shell = launcherInterpreter(header.toString("utf8", 0, length)) ?? (npmBin && nodeFile(file) ? "node" : undefined);
        return shell === undefined ? undefined : `${shell} ./${file}`;
    }
    finally {
        readSnapshot(releaseDescriptor(descriptor));
    }
}
function runsScript(root, normalized, prefix) {
    const file = posix.join(prefix ?? ".", "package.json");
    if (prefix !== undefined && !toolPath(prefix))
        return false;
    const manifest = toolFile(root, file);
    if (manifest === undefined)
        return false;
    return declaredTools(file, readSnapshot(fileText(manifest.path, "utf8"))).some((entry) => entry.kind === "script" && entry.command === normalized);
}
function launchesFile(root, command, launcher, file) {
    if (!toolPath(file))
        return false;
    const entry = toolFile(root, file);
    if (entry === undefined)
        return false;
    if (launcher === undefined)
        return executable(entry.mode);
    if (launcher === "node" && nodeFile(file))
        return true;
    return scriptCommand(root, file) === command;
}
export function probeToolCommand(root, command) {
    const normalized = normalToolCommand(command);
    const script = /^npm(?: --prefix (\S+))? run .+$/.exec(normalized);
    if (script !== null)
        return runsScript(root, normalized, script[1]);
    const direct = /^(?:(node|sh|bash) )?\.\/(\S+)$/.exec(command);
    if (direct === null)
        return false;
    return launchesFile(root, command, direct[1], direct[2] ?? "");
}
