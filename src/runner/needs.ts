import { accessSync, constants, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { posix, delimiter, isAbsolute, join } from "node:path";
import { LOCK_PATH, canonicalJson, locksTypes, readLockFile } from "../compiler/lock.js";
import { findWardenRoot } from "../records/load.js";
import { matchesPath } from "../records/paths.js";
import type { Guardrail, Need, Pack, RecordSet } from "../records/types.js";
import { isRepository, treeFiles, worktreeFiles } from "./changed.js";
import { adapters, prefixOf } from "./run.js";

export function accessibleFile(file: string, mode: number): boolean {
  try {
    accessSync(file, mode);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export const onPath = (name: string): boolean => (process.env.PATH ?? "").split(delimiter)
  .some((dir) => isAbsolute(dir) && accessibleFile(join(dir, name), constants.X_OK));

const needsOf = (g: Guardrail): Need[] => g.kind === "instruction" ? [] : [
  ...(adapters.get(prefixOf(g))?.needs ?? []),
  ...(g.unitExample === undefined ? [] : [{ units: true } as const]),
  ...(g.needs ?? []),
];

export const missingTlcJar = (): string | undefined => {
  const checker: { pinnedTlcJar(): Buffer } = createRequire(import.meta.url)(join(findWardenRoot(), "packs/tla/check.js"));
  try {
    checker.pinnedTlcJar();
    return undefined;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return error.message;
  }
};

const missingTool = (need: Need): string | undefined => {
  if ("tool" in need) return missingTlcJar();
  if ("env" in need && !process.env[need.env]) return `the environment variable ${need.env}`;
  if ("command" in need && !onPath(need.command)) return `${need.command} on PATH`;
  return undefined;
};

export const missingTools = (g: Guardrail): string[] => needsOf(g).flatMap((need) => missingTool(need) ?? []);

const isEmpty = (value: unknown): boolean => value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

const PLACEHOLDER = /\{(\w+)\}/g;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const propertiesOf = (pack: Pack): Record<string, unknown> => {
  const properties: unknown = pack.settings?.properties;
  return isRecord(properties) ? properties : {};
};

const defaultOf = (property: unknown): unknown => isRecord(property) ? property.default : undefined;

const valuesFor = (key: string, properties: Record<string, unknown>, settings: Record<string, unknown> | undefined): string[] | undefined => {
  const fallback = defaultOf(properties[key]);
  const value = settings?.[key] ?? fallback;
  if (canonicalJson(value ?? null) !== canonicalJson(fallback ?? null)) return undefined;
  return (Array.isArray(value) ? value : [value]).map(String);
};

const fileGlobs = (pattern: string, pack: Pack, settings: Record<string, unknown> | undefined): string[] | undefined => {
  const properties = propertiesOf(pack);
  let globs = [pattern];
  for (const [placeholder, key] of pattern.matchAll(PLACEHOLDER)) {
    if (key === undefined || !(key in properties)) continue;
    const values = valuesFor(key, properties, settings);
    if (values === undefined) return undefined;
    globs = globs.flatMap((glob) => values.map((v) => posix.normalize(glob.replace(placeholder, () => v))));
  }
  return globs;
};

const named = (globs: string[]): string => `${globs.some((glob) => /[*?{[]/.test(glob)) ? "a file that matches" : "the file"} ${globs.join(" or ")}`;

type Waiting = ReadonlyMap<string, string>;

const COMPILE_TYPES = "warden compile, because the lock does not hold tsconfig.json yet";

interface Scope {
  mergeBase?: string | undefined;
  lockFile?: string;
  applies?: (g: Guardrail) => boolean;
}

interface PackWaits {
  set: RecordSet;
  root: string;
  applies: (g: Guardrail) => boolean;
  untyped: boolean;
  now: () => string[];
  before: () => string[];
  waiting: Map<string, string>;
}

interface Wait extends PackWaits {
  pack: Pack;
  settings: Record<string, unknown> | undefined;
}

const lazyFiles = (root: string, mergeBase: string | undefined): { now: () => string[]; before: () => string[] } => {
  let listed: string[] | undefined;
  let earlier: string[] | undefined;
  const now = (): string[] => listed ??= isRepository(root) ? worktreeFiles(root) : [];
  const before = (): string[] => earlier ??= mergeBase === undefined ? [] : treeFiles(root, mergeBase);
  return { now, before };
};

const missingFile = (pattern: string, w: Wait): string | undefined => {
  const globs = fileGlobs(pattern, w.pack, w.settings);
  if (globs === undefined) return undefined;
  const found = (files: string[], onDisk: boolean): boolean =>
    globs.some((glob) => files.some((file) => matchesPath(file, glob) && (!onDisk || existsSync(join(w.root, file)))));
  return found(w.now(), true) || found(w.before(), false) ? undefined : named(globs);
};

const missingNeed = (need: Need, w: Wait): string | undefined => {
  if ("units" in need) return w.set.config.units === undefined ? "a Unit under units in .warden/config.yaml" : undefined;
  if ("setting" in need) return isEmpty(w.settings?.[need.setting]) ? `a value for the ${need.setting} setting of pack ${w.pack.id} in .warden/config.yaml` : undefined;
  if ("file" in need) return missingFile(need.file, w);
  return missingTool(need);
};

const firstMissing = (g: Guardrail, w: Wait): string | undefined => {
  for (const need of needsOf(g)) {
    const thing = missingNeed(need, w);
    if (thing !== undefined) return thing;
  }
  return undefined;
};

const needsTypes = (g: Guardrail, waiting: Map<string, string>): boolean =>
  !waiting.has(g.id) && g.kind !== "instruction" && prefixOf(g) === "tsc";

const noteWaits = (g: Guardrail, w: Wait): void => {
  const thing = firstMissing(g, w);
  if (thing !== undefined) w.waiting.set(g.id, thing);
  if (w.untyped && needsTypes(g, w.waiting)) w.waiting.set(g.id, COMPILE_TYPES);
};

const notePack = (pack: Pack, state: PackWaits): void => {
  const settings = state.set.config.packs.find((p) => p.id === pack.id)?.settings;
  const w: Wait = { ...state, pack, settings };
  for (const g of pack.practices.flatMap((x) => x.guardrails).filter(state.applies)) noteWaits(g, w);
};

export function waitingRules(set: RecordSet, root: string, { mergeBase, lockFile = join(root, LOCK_PATH), applies = () => true }: Scope = {}): Waiting {
  const untyped = existsSync(lockFile) && !locksTypes(readLockFile(lockFile));
  const state: PackWaits = { set, root, applies, untyped, waiting: new Map<string, string>(), ...lazyFiles(root, mergeBase) };
  for (const pack of set.packs) notePack(pack, state);
  return state.waiting;
}
