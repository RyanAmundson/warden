import { join } from "node:path";
import { stringify } from "yaml";
import { snapshot } from "../io/bridges/snapshot.js";
import { mkdirSync, rmdirSync, unlinkSync, writeFileSync } from "../io/sinks/files.js";
import { fileDescriptor, releaseDescriptor } from "../io/sources/file-contents.js";
import { existingLinkStatus } from "../io/sources/paths.js";
import { readText, RecordError } from "../records/load.js";
import { runNewUnit } from "./new-unit.js";
import { packCatalog } from "./packs.js";
import { errnoCode } from "./type-guards.js";
function directory(path) {
    mkdirSync(path, { recursive: true });
    if (!snapshot(existingLinkStatus(path))?.isDirectory())
        throw new Error(`Use a real directory at ${path}.`);
}
async function destination(root, wardenRoot, bundled) {
    if (!bundled)
        return { folder: ".warden/packs", source: wardenRoot };
    const manifest = await readText(join(root, "package.json"));
    if (!manifest || JSON.parse(manifest).name !== "warden" || !snapshot(existingLinkStatus(join(root, "src/records/load.ts")))?.isFile()) {
        throw new Error("Run --bundled from Warden’s source checkout.");
    }
    return { folder: "packs", source: root };
}
function createFolder(path, onConflict) {
    try {
        mkdirSync(path);
    }
    catch (error) {
        if (errnoCode(error) !== "EEXIST")
            throw error;
        throw new Error(onConflict);
    }
}
function writeManifest(file, id, layer) {
    const fd = snapshot(fileDescriptor(file, "wx"));
    try {
        writeFileSync(fd, stringify({ id, layer, terms: [], practices: [] }));
    }
    catch (error) {
        unlinkSync(file);
        throw error;
    }
    finally {
        snapshot(releaseDescriptor(fd));
    }
}
async function nextLayer(root, source, id) {
    const catalog = await packCatalog(root, source);
    if (catalog.some(({ pack }) => pack.id === id))
        throw new Error(`Pack ${id} already exists. Choose another ID.`);
    const occupied = new Set(catalog.map(({ pack }) => pack.layer));
    let layer = 0;
    while (occupied.has(layer))
        layer++;
    return layer;
}
async function writePack(root, { source, folder }, id, kind) {
    const layer = await nextLayer(root, source, id);
    const path = join(root, folder, id);
    const file = join(path, "pack.yaml");
    createFolder(path, `The folder for pack ${id} already exists. Choose another ID.`);
    let written = false;
    try {
        writeManifest(file, id, layer);
        written = true;
        if (kind !== undefined)
            await runNewUnit(root, source, { id, kind, folder: `${folder}/${id}` });
    }
    catch (error) {
        if (written)
            unlinkSync(file);
        try {
            rmdirSync(path);
        }
        catch (cleanup) {
            if (errnoCode(cleanup) !== "ENOTEMPTY")
                throw cleanup;
        }
        throw error;
    }
    process.stdout.write(`${folder}/${id}/pack.yaml\n`);
}
export async function runNewPack(root, wardenRoot, id, options) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id))
        throw new RecordError(id, "", "Use lowercase letters, digits, and hyphens for the pack ID.");
    const target = await destination(root, wardenRoot, options.bundled === true);
    const control = join(root, ".warden");
    directory(control);
    directory(join(root, target.folder));
    const lock = join(control, "pack-scaffold.lock");
    createFolder(lock, `Another pack scaffold holds ${lock}. Retry when it finishes. If it has exited, remove the empty lock directory first.`);
    try {
        await writePack(root, target, id, options.unitKind);
    }
    finally {
        rmdirSync(lock);
    }
}
