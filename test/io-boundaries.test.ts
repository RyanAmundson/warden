import { closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firstValueFrom } from "rxjs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { snapshot } from "../src/io/bridges/snapshot.js";
import { copyDirectory, directoryCopy, fileCopy } from "../src/io/copy.js";
import { createExclusive } from "../src/io/sinks/files.js";
import { fileDescriptor } from "../src/io/sources/file-contents.js";
import { openFile } from "../src/io/sources/async-files.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "warden-direction-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("keeps reads side-effect free and creates a private file only once", async () => {
  const file = join(dir, "lock");
  expect(() => snapshot(fileDescriptor(file))).toThrow(/ENOENT/);
  await expect(firstValueFrom(openFile(file))).rejects.toThrow(/ENOENT/);
  const create = createExclusive(file, 0o600);
  expect(existsSync(file)).toBe(false);
  const fd = snapshot(create);
  try { writeFileSync(fd, "kept"); } finally { closeSync(fd); }
  expect(() => snapshot(create)).toThrow(/EEXIST/);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, "utf8")).toBe("kept");
  const link = join(dir, "link");
  symlinkSync(file, link);
  expect(() => snapshot(fileDescriptor(link, "no-follow"))).toThrow(/ELOOP/);
  await expect(firstValueFrom(openFile(link, "no-follow"))).rejects.toThrow(/ELOOP/);
});

it.each([directoryCopy, copyDirectory])("copies complete trees without following links via %s", async (copy) => {
  const source = join(dir, "source");
  const destination = join(dir, "destination");
  mkdirSync(join(source, "nested"), { recursive: true });
  mkdirSync(destination);
  writeFileSync(join(source, "nested", "file"), "content", { mode: 0o700 });
  symlinkSync("nested/file", join(source, "link"));
  writeFileSync(join(destination, "kept"), "before");
  await firstValueFrom(copy(source, destination));
  expect(readFileSync(join(destination, "kept"), "utf8")).toBe("before");
  expect(readFileSync(join(destination, "nested", "file"), "utf8")).toBe("content");
  expect(statSync(join(destination, "nested", "file")).mode & 0o777).toBe(0o700);
  expect(readlinkSync(join(destination, "link"))).toBe(join(source, "nested", "file"));
  await expect(firstValueFrom(copy(source, join(source, "inside")))).rejects.toThrow(/itself/);
});

it("refuses to overwrite its own input through a hard link", () => {
  const source = join(dir, "source");
  writeFileSync(source, "kept");
  linkSync(source, join(dir, "alias"));
  expect(() => snapshot(fileCopy(source, join(dir, "alias")))).toThrow(/itself/);
  expect(readFileSync(source, "utf8")).toBe("kept");
});

it("rejects a destination under a symlink back into the source before creating any folders", () => {
  const source = join(dir, "source");
  mkdirSync(source);
  symlinkSync(source, join(dir, "alias"));
  expect(() => snapshot(directoryCopy(source, join(dir, "alias", "child", "copy")))).toThrow(/itself/);
  expect(existsSync(join(source, "child"))).toBe(false);
});

it("leaves the previous destination intact when the source cannot be resolved", () => {
  const destination = join(dir, "destination");
  writeFileSync(destination, "original");
  symlinkSync("missing", join(dir, "broken"));
  expect(() => snapshot(fileCopy(join(dir, "broken"), destination))).toThrow();
  expect(readFileSync(destination, "utf8")).toBe("original");
});
