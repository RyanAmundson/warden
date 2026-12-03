import { join } from "node:path";
import { stringify } from "yaml";
import { snapshot } from "../io/bridges/snapshot.js";
import { mkdirSync, rmdirSync, unlinkSync, writeFileSync } from "../io/sinks/files.js";
import { fileDescriptor, releaseDescriptor } from "../io/sources/file-contents.js";
import { existingLinkStatus } from "../io/sources/paths.js";
import { readText, RecordError } from "../records/load.js";
import { packUnit, packKind } from "./pack-document.js";
import { documentTemplate, runNewUnit } from "./new-unit.js";
import { packCatalog } from "./packs.js";
import { errnoCode } from "./type-guards.js";

interface Options {
  bundled?: boolean;
  unitKind?: string;
}

function directory(path: string): void {
  mkdirSync(path, { recursive: true });
  if (!snapshot(existingLinkStatus(path))?.isDirectory()) throw new Error(`Use a real directory at ${path}.`);
}

export async function packDestination(root: string, wardenRoot: string, bundled: boolean) {
  if (!bundled) return { folder: ".warden/packs", source: wardenRoot };
  const manifest = await readText(join(root, "package.json"));
  if (!manifest || JSON.parse(manifest).name !== "warden" || !snapshot(existingLinkStatus(join(root, "src/records/load.ts")))?.isFile()) {
    throw new Error("Run --bundled from Warden’s source checkout.");
  }
  return { folder: "packs", source: root };
}

function createFolder(path: string, onConflict: string): void {
  try {
    mkdirSync(path);
  } catch (error) {
    if (errnoCode(error) !== "EEXIST") throw error;
    throw new Error(onConflict);
  }
}

function writeNewFile(file: string, content: string): void {
  const fd = snapshot(fileDescriptor(file, "wx"));
  try {
    writeFileSync(fd, content);
  } catch (error) {
    unlinkSync(file);
    throw error;
  } finally {
    snapshot(releaseDescriptor(fd));
  }
}

async function nextLayer(root: string, source: string, id: string) {
  const catalog = await packCatalog(root, source);
  if (catalog.some(({ pack }) => pack.id === id)) throw new Error(`Pack ${id} already exists. Choose another ID.`);
  const occupied = new Set(catalog.map(({ pack }) => pack.layer));
  let layer = 0;
  while (occupied.has(layer)) layer++;
  return layer;
}

async function documentPack(root: string, source: string, unit: { id: string; folder: string; kind: string }, useDefault: boolean) {
  if (useDefault && !snapshot(existingLinkStatus(join(root, ".warden/config.yaml")))) {
    writeNewFile(join(root, unit.folder, packKind.document), documentTemplate(unit.id, packKind));
    return;
  }
  await runNewUnit(root, source, unit, useDefault ? packKind : undefined);
}

async function writePack(root: string, { source, folder }: { source: string; folder: string }, id: string, kind?: string) {
  const layer = await nextLayer(root, source, id);
  const path = join(root, folder, id);
  const file = join(path, "pack.yaml");
  createFolder(path, `The folder for pack ${id} already exists. Choose another ID.`);
  let written = false;
  try {
    writeNewFile(file, stringify({ id, layer, terms: [], practices: [] }));
    written = true;
    const relative = `${folder}/${id}`;
    const unit = kind === undefined ? packUnit(id, relative) : { id, kind, folder: relative };
    await documentPack(root, source, unit, kind === undefined);
  } catch (error) {
    if (written) unlinkSync(file);
    try {
      rmdirSync(path);
    } catch (cleanup) {
      if (errnoCode(cleanup) !== "ENOTEMPTY") throw cleanup;
    }
    throw error;
  }
  process.stdout.write(`${folder}/${id}/pack.yaml\n`);
}

export async function runNewPack(root: string, wardenRoot: string, id: string, options: Options) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new RecordError(id, "", "Use lowercase letters, digits, and hyphens for the pack ID.");
  const target = await packDestination(root, wardenRoot, options.bundled === true);
  const control = join(root, ".warden");
  directory(control);
  directory(join(root, target.folder));
  const lock = join(control, "pack-scaffold.lock");
  createFolder(lock, `Another pack scaffold holds ${lock}. Retry when it finishes. If it has exited, remove the empty lock directory first.`);
  try {
    await writePack(root, target, id, options.unitKind);
  } finally {
    rmdirSync(lock);
  }
}
