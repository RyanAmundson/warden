import { accessSync, existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import type { Dirent, Stats } from "node:fs";
import { defer, of, type Observable } from "rxjs";

export const pathExists = (path: string): Observable<boolean> =>
  defer(() => of(existsSync(path)));

export const pathAccess = (path: string, mode: number): Observable<void> =>
  defer(() => of(accessSync(path, mode)));

export const pathStatus = (path: string): Observable<Stats> =>
  defer(() => of(statSync(path)));

export const existingPathStatus = (path: string): Observable<Stats | undefined> =>
  defer(() => of(statSync(path, { throwIfNoEntry: false })));

export const linkStatus = (path: string): Observable<Stats> =>
  defer(() => of(lstatSync(path)));

export const existingLinkStatus = (path: string): Observable<Stats | undefined> =>
  defer(() => of(lstatSync(path, { throwIfNoEntry: false })));

export const directoryNames = (path: string): Observable<string[]> =>
  defer(() => of(readdirSync(path)));

export const directoryItems = (path: string, options: { withFileTypes: true; recursive?: boolean }): Observable<Dirent[]> =>
  defer(() => of(readdirSync(path, options)));

export const canonicalPath = (path: string): Observable<string> =>
  defer(() => of(realpathSync(path)));

export const linkTarget = (path: string): Observable<string> =>
  defer(() => of(readlinkSync(path)));
