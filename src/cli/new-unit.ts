import { mkdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "../io/sinks/files.js";
import { linkStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileDescriptor, fileText, releaseDescriptor } from "../io/sources/file-contents.js";
import { join, posix } from "node:path";
import { parseDocument } from "yaml";
import { RecordError, loadRecords, parseConfig, validateUnits } from "../records/load.js";
import type { UnitDeclaration, UnitKind } from "../records/types.js";
import { errnoCode } from "./type-guards.js";

export const documentTemplate = (id: string, kind: UnitKind): string =>
  [`# ${id}`, ...kind.sections.map((section) => `## ${section}`), ""].join("\n\n");

const requireDirectory = (dir: string): void => {
  if (!readSnapshot(linkStatus(dir)).isDirectory()) throw new Error(`${dir} must be a real directory to scaffold a Unit.`);
};

function takeLock(lock: string): number {
  try {
    return readSnapshot(fileDescriptor(lock, "wx"));
  } catch (cause) {
    if (errnoCode(cause) !== "EEXIST") throw cause;
    const owner = readSnapshot(fileText(lock, "utf8")).trim();
    const processInfo = /^\d+$/.test(owner) ? `process ${owner}` : "the previous scaffold process";
    throw new Error(`A Unit scaffold already holds ${lock}. Next action: wait for ${processInfo} to exit. If it already exited, remove its leftover lock and rerun warden new unit.`);
  }
}

function createDocument(doc: string): number {
  try {
    return readSnapshot(fileDescriptor(doc, "wx"));
  } catch (cause) {
    if (errnoCode(cause) !== "EEXIST") throw cause;
    throw new Error(`A document already exists at ${doc}. Next action: declare this Unit in .warden/config.yaml to keep the existing document.`);
  }
}

function makeFolders(root: string, folder: string, created: string[]): void {
  let dir = root;
  for (const part of folder === "." ? [] : folder.split("/")) {
    dir = join(dir, part);
    try {
      mkdirSync(dir);
      created.push(dir);
    } catch (cause) {
      if (errnoCode(cause) !== "EEXIST") throw cause;
      requireDirectory(dir);
    }
  }
}

interface UnitPlan {
  mode: number;
  source: string;
  output: string;
  kind: UnitKind;
}

async function planUnit(root: string, wardenRoot: string, unit: UnitDeclaration, options: { signal: AbortSignal; defaultKind?: UnitKind | undefined }): Promise<UnitPlan> {
  const config = join(root, ".warden", "config.yaml");
  const mode = readSnapshot(linkStatus(config));
  if (!mode.isFile() || mode.nlink !== 1) throw new RecordError(config, "", "Use a regular project-owned config file.");
  const source = readSnapshot(fileText(config, "utf8"));
  const { config: records, packs, unitIgnoreCase } = await loadRecords(root, wardenRoot);
  options.signal.throwIfAborted();
  if (records.units === undefined && !options.defaultKind) {
    throw new RecordError(config, "/units", "Declare the project Units in .warden/config.yaml before scaffolding. Add units: [] for a new project.");
  }
  const amended = parseDocument(source);
  if (records.units === undefined) amended.set("units", amended.createNode([]));
  if (options.defaultKind && !amended.hasIn(["unitKinds", unit.kind])) amended.setIn(["unitKinds", unit.kind], options.defaultKind);
  amended.addIn(["units"], unit);
  const output = String(amended);
  const next = parseConfig(config, output);
  validateUnits(config, next, packs, unitIgnoreCase === true);
  const kind = next.unitKinds?.[unit.kind];
  if (kind === undefined) throw new RecordError(config, "/unitKinds", `Define Unit kind ${unit.kind} under unitKinds in ${config}.`);
  return { mode: mode.mode & 0o777, source, output, kind };
}

const writeAndClose = (fd: number, text: string): void => {
  try {
    writeFileSync(fd, text);
  } finally {
    readSnapshot(releaseDescriptor(fd));
  }
};

function undo(folders: string[], written: string | undefined): void {
  if (written !== undefined) unlinkSync(written);
  for (const folder of folders.reverse()) {
    try {
      rmdirSync(folder);
    } catch (cause) {
      if (errnoCode(cause) !== "ENOTEMPTY") throw cause;
    }
  }
}

function finish(stop: () => void, lockFd: number | undefined, lock: string): void {
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  if (lockFd !== undefined) {
    readSnapshot(releaseDescriptor(lockFd));
    unlinkSync(lock);
  }
}

export async function runNewUnit(root: string, wardenRoot: string, unit: UnitDeclaration, defaultKind?: UnitKind): Promise<number> {
  const control = join(root, ".warden");
  const config = join(control, "config.yaml");
  requireDirectory(control);
  const lock = join(control, "unit-scaffold.lock");
  const temp = join(control, `config.unit-${process.pid}.tmp`);
  const cancelled = new AbortController();
  const stop = (): void => cancelled.abort(new Error("Unit scaffolding was interrupted."));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let lockFd: number | undefined;
  const folders: string[] = [];
  let stagedConfig = false;
  let writtenDocument: string | undefined;
  let documentPath: string;
  try {
    lockFd = takeLock(lock);
    writeFileSync(lockFd, `${process.pid}\n`);
    const plan = await planUnit(root, wardenRoot, unit, { signal: cancelled.signal, defaultKind });
    documentPath = posix.join(unit.folder, plan.kind.document);
    const doc = join(root, documentPath);

    makeFolders(root, unit.folder, folders);
    const stageFd = readSnapshot(fileDescriptor(temp, "wx", plan.mode));
    stagedConfig = true;
    writeAndClose(stageFd, plan.output);

    const docFd = createDocument(doc);
    writtenDocument = doc;
    writeAndClose(docFd, documentTemplate(unit.id, plan.kind));
    if (readSnapshot(fileText(config, "utf8")) !== plan.source) {
      throw new RecordError(config, "", "The config changed during scaffolding. Run the command again.");
    }
    renameSync(temp, config);
    stagedConfig = false;
  } catch (cause) {
    undo(folders, writtenDocument);
    throw cause;
  } finally {
    try {
      if (stagedConfig) unlinkSync(temp);
    } finally {
      finish(stop, lockFd, lock);
    }
  }
  process.stdout.write(`${unit.id}\t${documentPath}\n`);
  return 0;
}
