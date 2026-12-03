import { closeSync, createReadStream, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { defer, of } from "rxjs";
export const fileBytes = (path) => defer(() => of(readFileSync(path)));
export const fileText = (path, encoding) => defer(() => of(readFileSync(path, encoding)));
export const fileStream = (path, range) => defer(() => of(createReadStream(path, range)));
export const fileDescriptor = (path, flags, mode) => defer(() => of(openSync(path, flags, mode)));
export const releaseDescriptor = (fd) => defer(() => of(closeSync(fd)));
export const descriptorBytes = (fd, buffer, length, position) => defer(() => of(readSync(fd, buffer, 0, length, position)));
export const descriptorStatus = (fd) => defer(() => of(fstatSync(fd)));
