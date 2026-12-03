import { cp, lstat, mkdtemp, open, readFile, readdir, realpath, stat } from "node:fs/promises";
import type { Dirent, Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { defer, type Observable } from "rxjs";

export const openFile = (path: string, flags: string | number): Observable<FileHandle> =>
  defer(() => open(path, flags));

export const readBytes = (path: string): Observable<Buffer> =>
  defer(() => readFile(path));

export const readFileText = (path: string, encoding: BufferEncoding): Observable<string> =>
  defer(() => readFile(path, encoding));

export const resolvePath = (path: string): Observable<string> =>
  defer(() => realpath(path));

export const fileStatus = (path: string): Observable<Stats> =>
  defer(() => stat(path));

export const entryStatus = (path: string): Observable<Stats> =>
  defer(() => lstat(path));

export const listNames = (path: string): Observable<string[]> =>
  defer(() => readdir(path));

export const listEntries = (path: string, options: { withFileTypes: true; recursive?: boolean }): Observable<Dirent[]> =>
  defer(() => readdir(path, options));

export const createTempDir = (prefix: string): Observable<string> =>
  defer(() => mkdtemp(prefix));

export const copyDirectory = (...args: Parameters<typeof cp>): Observable<void> =>
  defer(() => cp(...args));
