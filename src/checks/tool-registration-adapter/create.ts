import { fileText } from "../../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../../io/bridges/snapshot.js";
import { monotonicTime } from "../../runner/sources/clock.js";
import { RecordError } from "../../records/load.js";
import type { Guardrail } from "../../records/types.js";
import { LAUNCHER_HEADER_BYTES, declaredTools, launcherInterpreter, normalToolCommand, scriptCommand, toolFile, toolPath } from "../../records/tools.js";
import { blobHeader, mergeBase, showAtCommit, treeBlobsAt } from "../../runner/changed.js";
import type { CreateToolRegistrationAdapter } from "./tool-registration-adapter.js";
import type { RunContext, RunResult, Violation } from "../../adapters/types.js";

interface Registry {
  ctx: RunContext;
  files: string[];
  available: Set<string>;
  registrations: Set<string>;
}

interface Scene {
  checked: number;
  guardrail: Guardrail;
  ctx: RunContext;
  available: Set<string>;
  registrations: Set<string>;
  violations: Violation[];
  reported: Set<string>;
}

interface BaseBlob {
  mode: string;
  oid: string;
}

const isList = (value: unknown): value is unknown[] => Array.isArray(value);

const listOr = (name: string, value: unknown, fallback: string[]): string[] => {
  if (value === undefined) return fallback;
  if (isList(value) && value.every((item): item is string => typeof item === "string")) return value;
  throw new Error(`tool-registration setting ${name} must be a list of strings`);
};

const report = (scene: Scene, file: string, tool: string, command: string): void => {
  scene.checked += 1;
  const { guardrail, registrations, reported, violations } = scene;
  if (registrations.has(command) || reported.has(command)) return;
  reported.add(command);
  violations.push({
    guardrail: guardrail.id, file, line: 1, message: `${scene.ctx.audit ? "Unregistered" : "New"} ${tool} has no tool Capability.`,
    doThis: `Register ${command} in an enabled tool Capability, then compile and sign the policy.`,
  });
};

const checkManifestTools = async (scene: Scene, at: string | undefined, file: string): Promise<void> => {
  const { ctx } = scene;
  const manifest = toolFile(ctx.root, file);
  if (manifest === undefined) throw new RecordError(file, "", "A monitored npm manifest must be a regular file in the checkout. Next action: restore the regular file and rerun the check.");
  const before = new Set(declaredTools(file, at === undefined ? undefined : showAtCommit(ctx.root, at, file)).map(({ kind, name }) => `${kind}/${name}`));
  const tools = declaredTools(file, readSnapshot(fileText(manifest.path, "utf8")));
  for (const entry of tools) {
    const { kind, name } = entry;
    if (before.has(`${kind}/${name}`)) continue;
    const command = entry.kind === "script" ? entry.command : scriptCommand(ctx.root, entry.file, true);
    if (command === undefined) throw new RecordError(file, `/bin/${name}`, "The new npm bin needs a local launcher. Next action: restore the executable or interpreter script named by the bin entry.");
    report(scene, file, `npm ${kind} ${name}`, command);
  }
};

const checkLauncher = async (scene: Scene, file: string, before: BaseBlob | undefined): Promise<void> => {
  const { ctx } = scene;
  if (before?.mode === "100755") return;
  const command = scriptCommand(ctx.root, file);
  if (command === undefined) return;
  if (before !== undefined && launcherInterpreter(await blobHeader(ctx.root, before.oid, LAUNCHER_HEADER_BYTES)) !== undefined) return;
  if (!toolPath(file)) throw new RecordError(file, "", "A new launcher needs a portable path. Next action: rename it to use letters, digits, dots, dashes, or underscores.");
  report(scene, file, "standalone script", command);
};

const scopedBy = (files: string[], folders: string[]): string[] => files.filter((file) => folders.some((folder) => file.startsWith(`${folder}/`)));

interface Scope {
  at: string | undefined;
  manifests: string[];
  scoped: string[];
  baseFiles: Map<string, BaseBlob> | undefined;
}

const comparison = (ctx: RunContext): string | undefined => {
  if (ctx.audit) return undefined;
  if (ctx.base === undefined) throw new RecordError("", "/base", "Tool registration needs a comparison base. Next action: supply --base to warden check.");
  return ctx.mergeBase ?? mergeBase(ctx.root, ctx.base);
};

const scopeOf = async (registry: Registry, g: Guardrail): Promise<Scope> => {
  const { ctx } = registry;
  const at = comparison(ctx);
  const settings = ctx.settingsOf?.(g);
  const manifests = listOr("manifests", settings?.manifests, ["package.json"]);
  const folders = listOr("scriptFolders", settings?.scriptFolders, ["scripts"]);
  const scoped = scopedBy(registry.files, folders);
  return { at, manifests, scoped, baseFiles: at === undefined || scoped.length === 0 ? undefined : await treeBlobsAt(ctx.root, at, folders) };
};

const judge = async (scene: Scene, { at, manifests, scoped, baseFiles }: Scope): Promise<void> => {
  for (const file of manifests) {
    if (scene.available.has(file)) await checkManifestTools(scene, at, file);
  }
  for (const file of scoped) await checkLauncher(scene, file, baseFiles?.get(file));
};

const finished = (scene: Scene, start: number): RunResult => ({
  guardrail: scene.guardrail.id, status: scene.violations.length === 0 ? "pass" : "fail", violations: scene.violations,
  ms: readSnapshot(monotonicTime()) - start + (scene.ctx.projectInventory?.discoveryMs ?? 0),
});

const check = async (registry: Registry, g: Guardrail): Promise<RunResult> => {
  const start = readSnapshot(monotonicTime());
  const scope = await scopeOf(registry, g);
  const scene: Scene = { checked: 0, guardrail: g, ctx: registry.ctx, available: registry.available, registrations: registry.registrations, violations: [], reported: new Set() };
  await judge(scene, scope);
  const result = finished(scene, start);
  return scene.checked ? result : { ...result, status: "not-applicable", problem: scene.ctx.audit ? "No tools found in the configured manifests or script folders." : "No new tool was introduced in the comparison." };
};

export const create: CreateToolRegistrationAdapter = () => ({
  id: "tool",
  wholeTree: true,
  emit: (gs) => {
    for (const g of gs) {
      if (g.implementation !== "tool:registration" || g.scope !== "project" || g.runs.length !== 1 || g.runs[0] !== "boundary") {
        throw new RecordError(g.packDir ?? "", `/guardrails/${g.id}`, "Use tool:registration as a project-scoped Guardrail at the boundary.");
      }
    }
    return {};
  },
  run: async (gs, files, ctx) => {
    const registry: Registry = { ctx, files, available: new Set(files), registrations: new Set((ctx.toolCommands ?? []).map(normalToolCommand)) };
    const results: RunResult[] = [];
    for (const g of gs) results.push(await check(registry, g));
    return results;
  },
});
