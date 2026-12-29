import * as constants from "node:constants";
import { lstat, open, readFile, readdir, realpath, stat } from "node:fs/promises";
import type { Dirent, Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { defer, type Observable } from "rxjs";

export const openFile = (path: string, policy?: "no-follow"): Observable<FileHandle> =>
  defer(() => open(path, policy === "no-follow" ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK : "r"));

export const readBytes = (path: string): Observable<Buffer> =>
  defer(() => readFile(path));

export const readFileText = (path: string, encoding: BufferEncoding): Observable<string> =>
  defer(() => readFile(path, { encoding }));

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
