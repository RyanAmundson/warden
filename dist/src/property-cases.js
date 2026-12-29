var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { directoryItems } from "./io/sources/paths.js";
import { snapshot as readSnapshot } from "./io/bridges/snapshot.js";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
const SKIP = new Set(["node_modules", ".git", ".lake", ".warden", "dist", "build"]);
function findSpecs(root, suffix) {
    const found = [];
    const walk = (dir) => {
        for (const entry of readSnapshot(directoryItems(dir, { withFileTypes: true }))) {
            if (SKIP.has(entry.name))
                continue;
            const path = join(dir, entry.name);
            if (entry.isDirectory())
                walk(path);
            else if (entry.isFile() && suffix.some((s) => entry.name.endsWith(s)))
                found.push(relative(root, path));
        }
    };
    walk(root);
    return found.sort();
}
async function loadSpec(root, file) {
    const spec = (await import(__rewriteRelativeImportExtension(pathToFileURL(join(root, file)).href))).default;
    if (spec === null || typeof spec !== "object")
        throw new Error(`${file}: export the spec object as the default export`);
    return spec;
}
const seeded = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
function inputsOf(file, spec, runs, seed) {
    const { inputs } = spec;
    if (Array.isArray(inputs)) {
        if (inputs.length === 0)
            throw new Error(`${file}: give inputs at least one case`);
        return inputs.map((input, index) => ({ input, label: `inputs[${index}]` }));
    }
    if (typeof inputs !== "function")
        throw new Error(`${file}: set inputs to an array of cases or a function (random) => case`);
    const random = seeded(seed);
    return Array.from({ length: runs }, (_, index) => ({ input: inputs(random), label: `generated case ${index + 1} of seed ${seed}` }));
}
const show = (value) => inspect(value, { depth: 6, breakLength: Infinity, maxArrayLength: 20, maxStringLength: 200 });
function settingsOf(defaults) {
    const settings = { ...defaults, ...JSON.parse(process.env.WARDEN_SETTINGS ?? "{}") };
    for (const key of ["runs", "seed"]) {
        if (typeof settings[key] !== "number" || !Number.isSafeInteger(settings[key]) || settings[key] < (key === "runs" ? 1 : 0))
            throw new Error(`Set the ${key} setting to a whole number`);
    }
    return settings;
}
async function main(check) {
    try {
        const findings = await check();
        for (const line of findings)
            process.stdout.write(line + "\n");
        process.exitCode = findings.length === 0 ? 0 : 1;
    }
    catch (error) {
        process.stderr.write(`${String(error instanceof Error ? error.message : error).replace(/\.$/, "")}. Next action: fix the spec or setup named above, then rerun the check.\n`);
        process.exitCode = 2;
    }
}
export const propertyCases = { findSpecs, inputsOf, loadSpec, main, same: isDeepStrictEqual, settingsOf, show };
