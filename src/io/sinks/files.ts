import { appendFileSync, copyFileSync, cpSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { cp, mkdir, mkdtemp, rename, rm, unlink, writeFile } from "node:fs/promises";
import { defer, of, type Observable } from "rxjs";

export { appendFileSync, linkSync, mkdir, mkdirSync, rename, renameSync, rm, rmSync, rmdirSync, symlinkSync, unlink, unlinkSync, writeFile, writeFileSync, writeSync };

export const temporaryDirectory = (prefix: string): Observable<string> =>
  defer(() => of(mkdtempSync(prefix)));

export const fileCopy = (...args: Parameters<typeof copyFileSync>): Observable<void> =>
  defer(() => of(copyFileSync(...args)));

export const directoryCopy = (...args: Parameters<typeof cpSync>): Observable<void> =>
  defer(() => of(cpSync(...args)));

export const createTempDir = (prefix: string): Observable<string> =>
  defer(() => mkdtemp(prefix));

export const copyDirectory = (...args: Parameters<typeof cp>): Observable<void> =>
  defer(() => cp(...args));
