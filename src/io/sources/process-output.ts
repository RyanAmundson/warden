import { execFileSync, spawnSync, type ExecFileSyncOptionsWithBufferEncoding, type ExecFileSyncOptionsWithStringEncoding, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { defer, of, type Observable } from "rxjs";

export const commandText = (file: string, args: readonly string[], options: ExecFileSyncOptionsWithStringEncoding): Observable<string> =>
  defer(() => of(execFileSync(file, args, options)));

export const commandBytes = (file: string, args: readonly string[], options: ExecFileSyncOptionsWithBufferEncoding): Observable<Buffer> =>
  defer(() => of(execFileSync(file, args, options)));

export const processText = (file: string, args: readonly string[], options: SpawnSyncOptionsWithStringEncoding): Observable<SpawnSyncReturns<string>> =>
  defer(() => of(spawnSync(file, args, options)));

export const processResult = (file: string, args: readonly string[], options?: SpawnSyncOptions): Observable<SpawnSyncReturns<string | Buffer>> =>
  defer(() => of(spawnSync(file, args, options)));

export const shellResult = (command: string, options: SpawnSyncOptionsWithStringEncoding): Observable<SpawnSyncReturns<string>> =>
  defer(() => of(spawnSync(command, options)));
