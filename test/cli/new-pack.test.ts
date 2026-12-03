import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readPack } from "../../src/records/load.js";

const bin = resolve(import.meta.dirname, "../../bin/warden.js");
let root: string;
const run = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: "utf8", env: { ...process.env, WARDEN_HOME: join(root, "state") } });
const ok = (...args: string[]) => {
  const r = run(...args);
  expect(r.status, r.stderr).toBe(0);
};
const record = (path: string) => parse(readFileSync(join(root, path), "utf8"));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "warden-new-pack-"));
  expect(spawnSync("git", ["init", "-q", "-b", "main"], { cwd: root }).status).toBe(0);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("generates a local pack that init can select and compile", () => {
  ok("new", "pack", "null");
  expect(spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "Fixture"], { cwd: root }).status).toBe(0);
  const file = ".warden/packs/null/pack.yaml";
  const manifest = record(file);
  expect(manifest).toEqual({ id: "null", layer: expect.any(Number), terms: [], practices: [] });
  ok("new", "pack", "second");
  expect(record(".warden/packs/second/pack.yaml").layer).toBe(manifest.layer + 1);
  ok("init", "--packs", "core,null,second");
  const project = record(".warden/config.yaml");
  expect(project.unitKinds.pack).toEqual({ document: "README.md", sections: ["Configure the pack", "What the checks report"] });
  expect(project.units).toEqual(["null", "second"].map((id) => ({ id: `${id}-pack`, kind: "pack", folder: `.warden/packs/${id}` })));
  ok("new", "pack", "third");
  expect(record(".warden/config.yaml").units).toContainEqual({ id: "third-pack", kind: "pack", folder: ".warden/packs/third" });
  ok("compile");
  expect(record(".warden/lock.json").sources[file]).toMatch(/^[a-f0-9]{64}$/);
  expect(run("new", "pack", "null").status).toBe(2);
  expect(record(file)).toEqual(manifest);
});

it("registers the first pack README after plain init", () => {
  expect(spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "Fixture"], { cwd: root }).status).toBe(0);
  ok("init");
  ok("new", "pack", "team");
  expect(record(".warden/config.yaml").units).toEqual([{ id: "team-pack", kind: "pack", folder: ".warden/packs/team" }]);
  expect(readFileSync(join(root, ".warden/packs/team/README.md"), "utf8")).toBe("# team-pack\n\n## Configure the pack\n\n## What the checks report\n\n");
});

it("registers a documented bundled pack through the configured Unit kind", async () => {
  mkdirSync(join(root, "src/records"), { recursive: true });
  writeFileSync(join(root, "src/records/load.ts"), "");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "warden" }));
  mkdirSync(join(root, ".warden"));
  writeFileSync(join(root, ".warden/config.yaml"), stringify({
    project: "fixture", base: "main", packs: [], units: [], unitKinds: { manual: { document: "README.md", sections: ["Setup", "Rules"] } },
    tierBudgetMs: { edit: 2000, commit: 10000, boundary: 120000 }, loopBreakerRepeats: 3,
  }));
  ok("new", "pack", "standard", "--bundled");
  expect(record(".warden/config.yaml").units).toContainEqual({ id: "standard-pack", kind: "pack", folder: "packs/standard" });
  expect(readFileSync(join(root, "packs/standard/README.md"), "utf8")).toBe("# standard-pack\n\n## Configure the pack\n\n## What the checks report\n\n");
  ok("new", "pack", "gloss", "--bundled", "--unit-kind", "manual");
  expect(record(".warden/config.yaml").units).toContainEqual({ id: "gloss", kind: "manual", folder: "packs/gloss" });
  expect(readFileSync(join(root, "packs/gloss/README.md"), "utf8")).toBe("# gloss\n\n## Setup\n\n## Rules\n\n");
  const result = await readPack(join(root, ".warden"), root, "gloss", join(root, ".warden/config.yaml"));
  expect(result.source).toBe("bundled");
  expect(result.pack.id).toBe("gloss");
  expect(run("new", "pack", "incomplete", "--bundled", "--unit-kind", "unknown").status).toBe(2);
  expect(existsSync(join(root, "packs/incomplete"))).toBe(false);
});

it("preserves existing folders and rejects invalid destinations", () => {
  for (const id of ["../escape", "core"]) expect(run("new", "pack", id).status).toBe(2);
  expect(run("new", "pack", "wrong-repo", "--bundled").status).toBe(2);
  const target = join(root, ".warden/packs/owned");
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "keep.txt"), "owned");
  expect(run("new", "pack", "owned").status).toBe(2);
  expect(readdirSync(target)).toEqual(["keep.txt"]);
  rmSync(join(root, ".warden/packs"), { recursive: true });
  mkdirSync(join(root, "outside"));
  symlinkSync(join(root, "outside"), join(root, ".warden/packs"));
  expect(run("new", "pack", "elsewhere").status).toBe(2);
  expect(readdirSync(join(root, "outside"))).toEqual([]);
});

it("registers every bundled manifest as a Unit with a README", () => {
  const source = resolve(import.meta.dirname, "../..");
  const config = parse(readFileSync(join(source, ".warden/config.yaml"), "utf8"));
  const folders = readdirSync(join(source, "packs")).filter((id) => existsSync(join(source, "packs", id, "pack.yaml")));
  const registered = config.units.filter((unit: { folder: string }) => unit.folder.startsWith("packs/"));
  expect(registered.map((unit: { folder: string }) => unit.folder).sort()).toEqual(folders.map((id) => `packs/${id}`).sort());
  for (const unit of registered) {
    expect(config.unitKinds[unit.kind].document).toBe("README.md");
    expect(existsSync(join(source, unit.folder, "README.md"))).toBe(true);
  }
});
