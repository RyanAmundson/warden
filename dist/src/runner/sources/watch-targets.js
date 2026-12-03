import { access, readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { defer } from "rxjs";
import { parseConfig } from "../../records/load.js";
export const canonicalCheckout = (path) => defer(() => realpath(path));
export const watchTargetPresent = (path) => defer(() => stat(path).then(() => true, () => false));
export const legacyAuditPresent = (file) => defer(() => access(file).then(() => true, () => false));
export function configuredProject(file, label = file) {
    return defer(async () => parseConfig(label, await readFile(file, "utf8")).project);
}
export const runningVersion = (wardenRoot) => defer(async () => {
    const file = join(wardenRoot, "package.json");
    const value = JSON.parse(await readFile(file, "utf8"));
    if (value === null)
        throw new Error(`${file} holds null, which names no Warden version. Next action: install Warden again`);
    return typeof value === "object" && "version" in value ? value.version : undefined;
});
