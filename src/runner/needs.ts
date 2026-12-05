import * as constants from "node:constants";
import { pathAccess, pathExists, pathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { posix, delimiter, isAbsolute, join } from "node:path";
import { LOCK_PATH, canonicalJson, locksTypes, readLockFile } from "../compiler/lock.js";
import { bundledTlcRule, missingTlcJar } from "./tlc.js";
import { matchesPath } from "../records/paths.js";
import type { Guardrail, Need, Pack, RecordSet } from "../records/types.js";
import { isRepository, treeFiles, worktreeFiles } from "./changed.js";
import { lazyWorktreeFiles } from "./changed-git.js";
import { adapters, prefixOf } from "./run.js";

export function accessibleFile(file: string, mode: number): boolean {
  try {
    readSnapshot(pathAccess(file, mode));
    return readSnapshot(pathStatus(file)).isFile();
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

const missingTool = (g: Guardrail, need: Need): string | undefined => {
  if ("env" in need && need.env === "WARDEN_TLC_JAR" && bundledTlcRule(g)) return missingTlcJar();
  if ("env" in need && !process.env[need.env]) return `the environment variable ${need.env}`;
  if ("command" in need && !onPath(need.command)) return `${need.command} on PATH`;
  return undefined;
};

export const missingTools = (g: Guardrail): string[] => needsOf(g).flatMap((need) => missingTool(g, need) ?? []);

const isEmpty = (value: unknown): boolean => value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

const PLACEHOLDER = /\{(\w+)\}/g;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const propertiesOf = (pack: Pack): Record<string, unknown> => {
  const properties: unknown = pack.settings?.properties;
  return isRecord(properties) ? properties : {};
};

const defaultOf = (property: unknown): unknown => isRecord(property) ? property.default : undefined;

const valuesFor = (key: string, properties: Record<string, unknown>, settings: Record<string, unknown> | undefined, enabling: boolean): string[] | undefined => {
  const fallback = defaultOf(properties[key]);
  const value = settings?.[key] ?? fallback;
  if (!enabling && canonicalJson(value ?? null) !== canonicalJson(fallback ?? null)) return undefined;
  return (Array.isArray(value) ? value : [value]).map(String);
};

const fileGlobs = (pattern: string, pack: Pack, settings: Record<string, unknown> | undefined, enabling: boolean): string[] | undefined => {
  const properties = propertiesOf(pack);
  let globs = [pattern];
  for (const [placeholder, key] of pattern.matchAll(PLACEHOLDER)) {
    if (key === undefined || !(key in properties)) continue;
    const values = valuesFor(key, properties, settings, enabling);
    if (values === undefined) return undefined;
    globs = globs.flatMap((glob) => values.map((v) => posix.normalize(glob.replace(placeholder, () => v))));
  }
  return globs;
};

const named = (globs: string[]): string => `${globs.some((glob) => /[*?{[]/.test(glob)) ? "a file that matches" : "the file"} ${globs.join(" or ")}`;

type Waiting = ReadonlyMap<string, string>;

const COMPILE_TYPES = "warden compile, because the lock does not hold tsconfig.json yet";

interface Scope {
  enabling?: boolean;
  mergeBase?: string | undefined;
  lockFile?: string;
  applies?: (g: Guardrail) => boolean;
  files?: () => string[];
}

interface PackWaits {
  enabling: boolean;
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
  const globs = fileGlobs(pattern, w.pack, w.settings, w.enabling);
  if (globs === undefined) return undefined;
  const found = (glob: string): boolean => w.now().some((file) => matchesPath(file, glob) && readSnapshot(pathExists(join(w.root, file)))) ||
    w.before().some((file) => matchesPath(file, glob));
  const absent = globs.filter((glob) => !found(glob));
  if (!globs.length) return `a project path for ${pattern} in pack ${w.pack.id}`;
  if (w.enabling) return absent.map((glob) => named([glob])).join(" and ") || undefined;
  return absent.length === globs.length ? named(globs) : undefined;
};

const missingCompanion = ({ suffix, beside }: { suffix: string; beside: string }, w: Wait): string | undefined => {
  const paired = (files: string[]) => {
    const existing = new Set(files);
    return files.some((file) => file.endsWith(beside) && existing.has(file.slice(0, -beside.length) + suffix));
  };
  const candidates = w.now().filter((file) => (file.endsWith(suffix) || file.endsWith(beside)) && readSnapshot(pathExists(join(w.root, file))));
  return paired(candidates) || paired(w.before()) ? undefined : `a *${suffix} beside its matching *${beside}`;
};

const hasUnitLayout = (w: Wait): boolean => !!w.set.config.units?.some((unit) => w.set.config.unitKinds?.[unit.kind]?.layout !== undefined);

const missingUnit = (need: Need, w: Wait): string | undefined => {
  if ("unitLayout" in need) return hasUnitLayout(w) ? undefined : "layout patterns for a declared Unit kind in .warden/config.yaml";
  if ("units" in need && !w.set.config.units?.length) return "a Unit under units in .warden/config.yaml";
  return undefined;
};

const missingNeed = (g: Guardrail, need: Need, w: Wait): string | undefined => {
  if ("companion" in need) return missingCompanion(need.companion, w);
  if ("setting" in need) return isEmpty(w.settings?.[need.setting]) ? `a value for the ${need.setting} setting of pack ${w.pack.id} in .warden/config.yaml` : undefined;
  if ("file" in need) return missingFile(need.file, w);
  return missingUnit(need, w) ?? missingTool(g, need);
};

const missingInputs = (g: Guardrail, w: Wait): string | undefined => {
  const missing = needsOf(g).flatMap((need) => missingNeed(g, need, w) ?? []);
  return missing.length ? missing.join(" and ") : undefined;
};

const needsTypes = (g: Guardrail, waiting: Map<string, string>): boolean =>
  !waiting.has(g.id) && g.kind !== "instruction" && prefixOf(g) === "tsc";

const noteWaits = (g: Guardrail, w: Wait): void => {
  const thing = missingInputs(g, w);
  if (thing !== undefined) w.waiting.set(g.id, thing);
  if (w.untyped && needsTypes(g, w.waiting)) w.waiting.set(g.id, COMPILE_TYPES);
};

const notePack = (pack: Pack, state: PackWaits): void => {
  const settings = state.set.config.packs.find((p) => p.id === pack.id)?.settings;
  const w: Wait = { ...state, pack, settings };
  for (const g of pack.practices.flatMap((x) => x.guardrails).filter(state.applies)) noteWaits(g, w);
};

export function waitingRules(set: RecordSet, root: string, { enabling = false, mergeBase, lockFile = join(root, LOCK_PATH), applies = () => true, files }: Scope = {}): Waiting {
  const untyped = readSnapshot(pathExists(lockFile)) && !locksTypes(readLockFile(lockFile));
  const state: PackWaits = { set, root, applies, enabling, untyped, waiting: new Map<string, string>(), ...lazyFiles(root, mergeBase) };
  if (files !== undefined) state.now = files;
  for (const pack of set.packs) notePack(pack, state);
  return state.waiting;
}

type WorktreeScope = Omit<Scope, "mergeBase" | "files">;

const needsWorktreeFiles = (set: RecordSet, pack: Pack, { applies, enabling = false }: WorktreeScope): boolean => {
  const settings = set.config.packs.find(({ id }) => id === pack.id)?.settings;
  const rules = pack.practices.flatMap(({ guardrails }) => guardrails);
  return rules.some((rule) => applies?.(rule) !== false && needsOf(rule).some((need) =>
    "companion" in need || ("file" in need && (fileGlobs(need.file, pack, settings, enabling)?.length ?? 0) > 0)));
};

export async function worktreeWaitingRules(set: RecordSet, root: string, scope: WorktreeScope, list = lazyWorktreeFiles(root)) {
  const files = set.packs.some((pack) => needsWorktreeFiles(set, pack, scope)) ? await list() : [];
  return waitingRules(set, root, { ...scope, files: () => files });
}
