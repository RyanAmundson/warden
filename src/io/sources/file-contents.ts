import { closeSync, createReadStream, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import type { PathOrFileDescriptor, ReadStream, Stats } from "node:fs";
import { defer, of, type Observable } from "rxjs";

export const fileBytes = (path: PathOrFileDescriptor): Observable<Buffer> =>
  defer(() => of(readFileSync(path)));

export const fileText = (path: PathOrFileDescriptor, encoding: BufferEncoding): Observable<string> =>
  defer(() => of(readFileSync(path, encoding)));

export const fileStream = (path: string, range?: { start: number; end: number }): Observable<ReadStream> =>
  defer(() => of(createReadStream(path, range)));

export const fileDescriptor = (path: string, flags: string | number, mode?: number): Observable<number> =>
  defer(() => of(openSync(path, flags, mode)));

export const releaseDescriptor = (fd: number): Observable<void> =>
  defer(() => of(closeSync(fd)));

export const descriptorBytes = (fd: number, buffer: Buffer, length: number, position: number): Observable<number> =>
  defer(() => of(readSync(fd, buffer, 0, length, position)));

export const descriptorStatus = (fd: number): Observable<Stats> =>
  defer(() => of(fstatSync(fd)));
