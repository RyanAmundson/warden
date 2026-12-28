import { appendFileSync, copyFileSync, cpSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { cp, mkdir, mkdtemp, rename, rm, unlink, writeFile } from "node:fs/promises";
import { defer, of } from "rxjs";
export { appendFileSync, linkSync, mkdir, mkdirSync, rename, renameSync, rm, rmSync, rmdirSync, symlinkSync, unlink, unlinkSync, writeFile, writeFileSync, writeSync };
export const temporaryDirectory = (prefix) => defer(() => of(mkdtempSync(prefix)));
export const fileCopy = (...args) => defer(() => of(copyFileSync(...args)));
export const directoryCopy = (...args) => defer(() => of(cpSync(...args)));
export const createTempDir = (prefix) => defer(() => mkdtemp(prefix));
export const copyDirectory = (...args) => defer(() => cp(...args));
