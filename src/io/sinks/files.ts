import { appendFileSync, chmodSync, openSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, unlink, writeFile } from "node:fs/promises";
import { defer, of, type Observable } from "rxjs";

export { appendFileSync, chmodSync, linkSync, mkdir, mkdirSync, rename, renameSync, rm, rmSync, rmdirSync, symlinkSync, unlink, unlinkSync, writeFile, writeFileSync, writeSync };

export const temporaryDirectory = (prefix: string): Observable<string> =>
  defer(() => of(mkdtempSync(prefix)));

export const createExclusive = (path: string, mode?: number): Observable<number> =>
  defer(() => of(openSync(path, "wx", mode)));

export const createTempDir = (prefix: string): Observable<string> =>
  defer(() => mkdtemp(prefix));
