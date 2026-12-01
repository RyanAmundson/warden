import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { canonicalJson } from "../compiler/lock.js";
import { matchesPath } from "../records/paths.js";
import { isRepository, worktreeFiles } from "../runner/changed.js";
const NOT_SOURCE = /(?:^|\/)(?:node_modules|dist|build|coverage|fixtures|__fixtures__|tests?|__tests__)\//;
export function withRequired(packs, ids) {
    const ordered = new Set();
    const add = (id) => {
        if (ordered.has(id))
            return;
        for (const required of packs.get(id)?.requires ?? [])
            add(required);
        ordered.add(id);
    };
    ids.forEach(add);
    return [...ordered];
}
const stemOf = (file) => file.slice(0, file.length - extname(file).length);
const valueOf = (file, value) => value === "path" ? file : value === "folder" ? dirname(file) : stemOf(file);
function detected(root, files, setting, detect) {
    const tracked = new Set(files);
    const pattern = setting.pattern ?? setting.items?.pattern;
    const values = files
        .filter((file) => matchesPath(file, detect.file) && !NOT_SOURCE.test(file))
        .filter((file) => detect.beside === undefined || tracked.has(join(dirname(file), detect.beside.replace("{stem}", () => basename(stemOf(file))))))
        .filter((file) => detect.contains === undefined || readFileSync(join(root, file), "utf8").includes(detect.contains))
        .map((file) => valueOf(file, detect.value))
        .filter((value) => pattern === undefined || new RegExp(pattern).test(value));
    const unique = [...new Set(values)].sort();
    const found = setting.type === "array" ? unique : unique.length === 1 ? unique[0] : undefined;
    if (found === undefined || unique.length === 0)
        return undefined;
    return canonicalJson(found) === canonicalJson(setting.default ?? null) ? undefined : found;
}
export function configEntry(root, pack) {
    const properties = Object.entries((pack.settings?.properties ?? {}));
    const entry = { id: pack.id, paths: ["**/*"] };
    if (!properties.some(([, setting]) => setting.detect !== undefined) || !isRepository(root))
        return entry;
    const files = worktreeFiles(root).filter((file) => existsSync(join(root, file)));
    const settings = Object.fromEntries(properties.flatMap(([key, setting]) => {
        const value = setting.detect === undefined ? undefined : detected(root, files, setting, setting.detect);
        return value === undefined ? [] : [[key, value]];
    }));
    return Object.keys(settings).length === 0 ? entry : { ...entry, settings };
}
