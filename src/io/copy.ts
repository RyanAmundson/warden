import { dirname, join, relative, resolve, sep } from "node:path";
import { concatMap, defer, endWith, finalize, from, ignoreElements, of, tap, type Observable } from "rxjs";
import { snapshot } from "./bridges/snapshot.js";
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, temporaryDirectory, writeFile, writeFileSync } from "./sinks/files.js";
import { readBytes } from "./sources/async-files.js";
import { fileBytes } from "./sources/file-contents.js";
import { canonicalPath, directoryNames, existingLinkStatus, linkStatus, linkTarget } from "./sources/paths.js";

type Transfer = (from: string, to: string, mode: number) => Observable<void>;

const syncTransfer: Transfer = (source, target, mode) =>
  fileBytes(source).pipe(concatMap((bytes) => of(writeFileSync(target, bytes, { flag: "wx", mode }))));

const asyncTransfer: Transfer = (source, target, mode) =>
  readBytes(source).pipe(concatMap((bytes) => writeFile(target, bytes, { flag: "wx", mode })));

function copyFolder(source: string, target: string, transfer: Transfer, mode: number): Observable<void> {
  const previous = snapshot(existingLinkStatus(target));
  const exists = previous !== undefined;
  if (exists && !previous.isDirectory()) throw new Error(`Expected a directory at ${target}`);
  if (!exists) mkdirSync(target, { recursive: true, mode: 0o700 });
  return from(snapshot(directoryNames(source))).pipe(
    concatMap((name) => copyEntry(join(source, name), join(target, name), transfer)),
    ignoreElements(), endWith(undefined),
    tap(() => { if (!exists) chmodSync(target, mode); }),
  );
}

function copyEntry(source: string, target: string, transfer: Transfer): Observable<void> {
  return defer(() => {
    const input = snapshot(linkStatus(source));
    const output = snapshot(existingLinkStatus(target));
    if (output && input.dev === output.dev && input.ino === output.ino) throw new Error(`Cannot copy ${source} onto itself`);
    const mode = input.mode & 0o777;
    if (input.isDirectory()) {
      return copyFolder(source, target, transfer, mode);
    }
    if (!input.isFile() && !input.isSymbolicLink()) throw new Error(`Unsupported file type at ${source}`);
    if (output && !output.isFile() && !output.isSymbolicLink()) throw new Error(`Cannot replace ${target}`);
    const staging = snapshot(temporaryDirectory(join(dirname(target), ".copy-")));
    const next = join(staging, "entry");
    return defer(() => {
      if (input.isSymbolicLink()) {
        const destination = resolve(dirname(source), snapshot(linkTarget(source)));
        return of(symlinkSync(destination, next));
      }
      return transfer(source, next, mode).pipe(tap(() => chmodSync(next, mode)));
    }).pipe(
      tap(() => renameSync(next, target)),
      finalize(() => rmSync(staging, { recursive: true, force: true })),
    );
  });
}

const tree = (source: string, target: string, transfer: Transfer): Observable<void> => defer(() => {
  let ancestor = resolve(target);
  while (!snapshot(existingLinkStatus(ancestor))) ancestor = dirname(ancestor);
  const destination = resolve(snapshot(canonicalPath(ancestor)), relative(ancestor, target));
  const path = relative(snapshot(canonicalPath(source)), destination);
  if (!path || (path !== ".." && !path.startsWith(".." + sep))) throw new Error(`Cannot copy ${source} inside itself`);
  return copyEntry(source, target, transfer);
});

export const directoryCopy = (source: string, target: string): Observable<void> => tree(source, target, syncTransfer);
export const copyDirectory = (source: string, target: string): Observable<void> => tree(source, target, asyncTransfer);

export const fileCopy = (source: string, target: string): Observable<void> => defer(() => {
  const file = snapshot(canonicalPath(source));
  const input = snapshot(linkStatus(file));
  if (!input.isFile()) throw new Error(`Expected a regular file at ${source}`);
  return copyEntry(file, target, syncTransfer);
});
