var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { declaredKind, fieldOf } from "./load.js";
import { matchesPath, pathCaseKey } from "./paths.js";
const isArchitectureGroups = (value) => typeof value === "object" && value !== null && "groupsIn" in value && "kebab" in value &&
    typeof value.groupsIn === "function" && typeof value.kebab === "function";
const isCollection = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const inScope = (paths, file) => paths.length === 0 || paths.some((glob) => matchesPath(file, glob));
export function declaredUnits(set) {
    return set.config.units?.map((unit) => {
        const kindRecord = declaredKind(set.config.unitKinds, unit.kind);
        if (kindRecord === undefined)
            throw new Error(`Unit ${unit.id} names Unit kind ${unit.kind}, which is not declared under unitKinds`);
        return { ...unit, document: posix.join(unit.folder, kindRecord.document), kindRecord };
    });
}
export function unitLookup(units, ignoreCase) {
    const byFolder = new Map(units.map((unit) => [pathCaseKey(unit.folder, ignoreCase), unit]));
    return (path) => {
        let folder = pathCaseKey(path, ignoreCase);
        while (folder !== ".") {
            const owner = byFolder.get(folder);
            if (owner !== undefined)
                return owner;
            folder = posix.dirname(folder);
        }
        return byFolder.get(".");
    };
}
function collectionsOf(settings) {
    const groupCollections = fieldOf(settings, "groupCollections");
    if (!Array.isArray(groupCollections))
        return [];
    return groupCollections.map((entry) => {
        if (!isCollection(entry))
            throw new Error("every architecture group collection must be a map");
        return entry;
    });
}
const unitOf = (collection, terms, group) => {
    const term = group.term === undefined ? undefined : terms.get(group.term);
    return { id: group.name, kind: collection.collection, folder: group.dir, document: `${group.dir}/CONTRACT.md`, ...(term === undefined ? {} : { term }) };
};
function collectedUnits(sources) {
    const units = new Map();
    for (const collection of sources.collections) {
        for (const group of sources.groupsIn(sources.files, { groupCollections: [collection] }, { allAncestors: true })) {
            if (units.has(group.dir) || (!inScope(sources.paths, group.port) && !group.files.some((file) => inScope(sources.paths, file))))
                continue;
            units.set(group.dir, unitOf(collection, sources.terms, group));
        }
    }
    return units;
}
export async function loadUnits(set, wardenRoot) {
    const declared = declaredUnits(set);
    if (declared !== undefined)
        return declared;
    const architecture = set.config.packs.find((pack) => pack.id === "architecture");
    const collections = collectionsOf(architecture?.settings);
    if (architecture === undefined || collections.length === 0)
        return [];
    const loaded = await import(__rewriteRelativeImportExtension(pathToFileURL(join(wardenRoot, "packs/architecture/fs.js")).href));
    if (!isArchitectureGroups(loaded))
        throw new Error(`packs/architecture/fs.js in ${wardenRoot} does not export groupsIn and kebab`);
    const { projectFiles } = await import("../runner/baseline.js");
    const terms = new Map(set.packs.flatMap((pack) => pack.terms.map(({ id }) => [loaded.kebab(id), id])));
    const units = collectedUnits({ files: projectFiles(set.root, ["**"]), paths: architecture.paths, collections, groupsIn: loaded.groupsIn, terms });
    return [...units.values()];
}
