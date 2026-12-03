import { renameSync, rmSync, unlinkSync, writeFileSync } from "../io/sinks/files.js";
import { fileDescriptor, fileText, releaseDescriptor } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { canonicalPath, existingLinkStatus, temporaryDirectory } from "../io/sources/paths.js";
import { type Stats } from "node:fs";
import { basename, join, relative } from "node:path";
import { RecordError, readText } from "../records/load.js";
import { errnoCode } from "./type-guards.js";

function takeLock(lock: string): number {
  try {
    return readSnapshot(fileDescriptor(lock, "wx", 0o600));
  } catch (error) {
    if (errnoCode(error) !== "EEXIST") throw error;
    throw new RecordError(lock, "", "Another pack editor holds this lock. Next action: wait for the other scaffold process to finish, then retry. If it already exited, remove this leftover lock first.");
  }
}

const isPackId = (packId: string): boolean =>
  packId !== "" && packId !== "." && packId !== ".." && basename(packId) === packId && !packId.includes("\\");

function writablePack(root: string, packId: string, folder: string) {
  const control = join(root, ".warden");
  const config = join(control, "config.yaml");
  if (!isPackId(packId)) {
    throw new RecordError(config, "/packs", `Use a local pack ID. Next action: select a pack by its folder name.`);
  }
  const dir = join(root, folder, packId);
  const file = join(dir, "pack.yaml");
  const mode = readSnapshot(existingLinkStatus(file));
  if (mode === undefined) {
    throw new RecordError(config, "/packs", `Pack ${packId} has no manifest in ${folder}. Next action: select a pack in this checkout.`);
  }
  if (!mode.isFile() || mode.nlink !== 1 || readSnapshot(canonicalPath(file)) !== join(readSnapshot(canonicalPath(root)), folder, packId, "pack.yaml")) {
    throw new RecordError(file, "", "The local pack needs a regular file it owns. Next action: restore a regular pack.yaml file and retry.");
  }
  return { dir, file, mode };
}

function installPack(file: string, dir: string, mode: Stats, output: string): void {
  const temp = readSnapshot(temporaryDirectory(join(dir, ".capability-")));
  try {
    const staged = join(temp, "pack.yaml");
    writeFileSync(staged, output, { mode: mode.mode & 0o777, flush: true });
    renameSync(staged, file);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function editPack(root: string, folder: string, packId: string, amend: (original: string, file: string) => Promise<string>): Promise<string> {
  const control = join(root, ".warden");
  const config = join(control, "config.yaml");
  if (!readSnapshot(existingLinkStatus(control))?.isDirectory()) {
    throw new RecordError(control, "", "Editing a pack needs a real .warden directory. Next action: initialize the checkout with warden init or restore its .warden directory.");
  }
  const lockFd = takeLock(join(control, "capability-scaffold.lock"));
  const stopped = new AbortController();
  const stop = (): void => stopped.abort(new Error("Pack editing was interrupted. Next action: run the scaffold command again."));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    writeFileSync(lockFd, `${process.pid}\n`);
    const { dir, file, mode } = writablePack(root, packId, folder);
    const original = readSnapshot(fileText(file, "utf8"));
    const configSource = await readText(config);
    const output = await amend(original, file);
    stopped.signal.throwIfAborted();
    if (await readText(config) !== configSource || readSnapshot(fileText(file, "utf8")) !== original) {
      throw new RecordError(file, "", "The project config or pack changed during scaffolding. Next action: rerun the scaffold with the updated records.");
    }
    installPack(file, dir, mode, output);
    return relative(root, file);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    readSnapshot(releaseDescriptor(lockFd));
    unlinkSync(join(control, "capability-scaffold.lock"));
  }
}
