import { fileBytes } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { canonicalPath } from "../io/sources/paths.js";
import { createHash } from "node:crypto";
import { relative, resolve, sep } from "node:path";
export const PROJECT_TSCONFIG = "tsconfig.json";
export const GENERATED_TSCONFIG = ".warden/generated/tsconfig.json";
export const TSC_CONFIG_SOURCE = "tsconfig:";
export class TscConfigError extends Error {
    file;
    constructor(file, message) {
        super(message);
        this.file = file;
    }
}
const configDrift = (file) => new TscConfigError(file, "TypeScript configuration differs from the signed Warden lock. Next action: restore the locked configuration, or have a trusted signer recompile and commit the approved change.");
const decode = (bytes) => {
    if (bytes[0] === 0xff && bytes[1] === 0xfe)
        return bytes.toString("utf16le", 2);
    if (bytes[0] === 0xfe && bytes[1] === 0xff)
        return bytes.subarray(2, bytes.length & ~1).swap16().toString("utf16le");
    return bytes.toString("utf8", bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0);
};
const codeOf = (cause) => (typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined);
const isMissing = (cause) => {
    const code = codeOf(cause);
    return code === "ENOENT" || code === "ENOTDIR";
};
const logicalPath = (aliases, path) => {
    let logical = path;
    let matchedLength = 0;
    for (const [physical, original] of aliases) {
        if (physical.length <= matchedLength || !path.startsWith(`${physical}${sep}`))
            continue;
        logical = resolve(original, relative(physical, path));
        matchedLength = physical.length;
    }
    return logical;
};
const packageOf = (logical) => {
    const parts = logical.split(sep);
    const start = parts.lastIndexOf("node_modules") + 1;
    if (start === 0 || start >= parts.length)
        return undefined;
    return parts.slice(0, start + (parts[start]?.startsWith("@") ? 2 : 1)).join(sep);
};
const aliasPackage = (s, path, physical) => {
    const logical = logicalPath(s.aliases, path);
    const logicalPackage = packageOf(logical);
    if (logicalPackage === undefined)
        return;
    const physicalPackage = s.tsc.sys.realpath?.(logicalPackage) ?? logicalPackage;
    if (physical === resolve(physicalPackage, relative(logicalPackage, logical)))
        s.aliases.set(physicalPackage, logicalPackage);
    else
        s.readError ??= new TscConfigError(path, "TypeScript resolves this package config through a file symlink, so Warden cannot lock its relative inputs portably. Next action: link the package directory or use the actual config path in extends, then run warden compile.");
};
const resolveReal = (s, path) => {
    const physical = s.tsc.sys.realpath?.(path) ?? path;
    if (s.attest && physical !== path)
        aliasPackage(s, path, physical);
    return physical;
};
const sourceName = (s, path) => {
    const logical = logicalPath(s.aliases, path);
    const local = relative(s.root, logical);
    return (local.startsWith(`..${sep}`) ? relative(s.physicalRoot, logical) : local).split(sep).join("/");
};
const drifts = (locked, name, bytes) => {
    const generated = name === GENERATED_TSCONFIG;
    const want = generated ? locked.generated : locked.sources[`${TSC_CONFIG_SOURCE}${name}`];
    const actual = bytes === undefined ? undefined : createHash("sha256").update(generated ? bytes : bytes.toString("latin1")).digest("hex");
    return want !== actual || (generated && actual === undefined);
};
const bytesOf = (s, path) => {
    try {
        return readSnapshot(fileBytes(path));
    }
    catch (cause) {
        if (!isMissing(cause))
            s.readError ??= cause;
        return undefined;
    }
};
const readSource = (s, path) => {
    if (!s.attest)
        return s.tsc.sys.readFile(path);
    const name = sourceName(s, path);
    const key = `${TSC_CONFIG_SOURCE}${name}`;
    const bytes = bytesOf(s, path);
    if (s.locked !== undefined && drifts(s.locked, name, bytes)) {
        s.readError ??= configDrift(path);
        return undefined;
    }
    s.unread.delete(key);
    const source = bytes?.toString("latin1");
    if (s.collect && source !== undefined)
        s.sources[key] = source;
    return bytes === undefined ? undefined : decode(bytes);
};
const hostOf = (s) => ({
    ...s.tsc.sys,
    getCurrentDirectory: () => s.root,
    ...(s.collect ? { readDirectory: () => [] } : {}),
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        s.fatal = diagnostic;
    },
    realpath: (path) => resolveReal(s, path),
    readFile: (path) => readSource(s, path),
});
export function readTscConfig(tsc, root, project, { locked, collect = false }) {
    const attest = locked !== undefined || collect;
    const s = {
        tsc, root, attest, physicalRoot: attest ? readSnapshot(canonicalPath(root)) : root, locked, collect,
        sources: {}, aliases: new Map(), unread: new Set(Object.keys(locked?.sources ?? {})), fatal: undefined, readError: undefined,
    };
    const config = tsc.getParsedCommandLineOfConfigFile(resolve(root, project), undefined, hostOf(s));
    if (s.readError !== undefined)
        throw s.readError;
    const [unreadConfig] = s.unread;
    if (unreadConfig !== undefined)
        throw configDrift(resolve(root, unreadConfig.slice(TSC_CONFIG_SOURCE.length)));
    return { config, fatal: s.fatal, sources: s.sources };
}
export async function tscConfigSources(root) {
    const { default: tsc } = await import("typescript");
    const { config, fatal, sources } = readTscConfig(tsc, root, PROJECT_TSCONFIG, { collect: true });
    const problem = fatal ?? config?.errors.find((diagnostic) => diagnostic.code !== 18003);
    if (problem !== undefined) {
        const path = problem.file?.fileName ?? resolve(root, PROJECT_TSCONFIG);
        throw new TscConfigError(path, `TS${problem.code}: ${tsc.flattenDiagnosticMessageText(problem.messageText, " ")} Next action: fix the TypeScript configuration, then run warden compile.`);
    }
    return sources;
}
