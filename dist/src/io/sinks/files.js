import { appendFileSync, chmodSync, openSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, unlink, writeFile } from "node:fs/promises";
import { defer, of } from "rxjs";
export { appendFileSync, chmodSync, linkSync, mkdir, mkdirSync, rename, renameSync, rm, rmSync, rmdirSync, symlinkSync, unlink, unlinkSync, writeFile, writeFileSync, writeSync };
export const temporaryDirectory = (prefix) => defer(() => of(mkdtempSync(prefix)));
export const createExclusive = (path, mode) => defer(() => of(openSync(path, "wx", mode)));
export const createTempDir = (prefix) => defer(() => mkdtemp(prefix));
