import { accessSync, constants, existsSync, statSync } from "node:fs";
import { posix, delimiter, isAbsolute, join } from "node:path";
import { LOCK_PATH, canonicalJson, locksTypes, readLockFile } from "../compiler/lock.js";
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

const missingTool = (need: Need): string | undefined => {
  if ("env" in need && !process.env[need.env]) return `the environment variable ${need.env}`;
  if ("command" in need && !onPath(need.command)) return `${need.command} on PATH`;
  return undefined;
};

export const missingTools = (g: Guardrail): string[] => needsOf(g).flatMap((need) => missingTool(need) ?? []);

const isEmpty = (value: unknown): boolean => value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

const PLACEHOLDER = /\{(\w+)\}/g;

const fileGlobs = (pattern: string, pack: Pack, settings: Record<string, unknown> | undefined): string[] | undefined => {
  const properties = (pack.settings?.properties ?? {}) as Record<string, { default?: unknown }>;
  let globs = [pattern];
  for (const [placeholder, key] of pattern.matchAll(PLACEHOLDER)) {
    if (key === undefined || !(key in properties)) continue;
    const value = settings?.[key] ?? properties[key]?.default;
    if (canonicalJson(value ?? null) !== canonicalJson(properties[key]?.default ?? null)) return undefined;
    const values = (Array.isArray(value) ? value : [value]).map(String);
    globs = globs.flatMap((glob) => values.map((v) => posix.normalize(glob.replace(placeholder, () => v))));
  }
  return globs;
};

const named = (globs: string[]): string => `${globs.some((glob) => /[*?{[]/.test(glob)) ? "a file that matches" : "the file"} ${globs.join(" or ")}`;

export type Waiting = ReadonlyMap<string, string>;

const COMPILE_TYPES = "warden compile, because the lock does not hold tsconfig.json yet";

interface Scope {
  mergeBase?: string | undefined;
  lockFile?: string;
  applies?: (g: Guardrail) => boolean;
}

export function waitingRules(set: RecordSet, root: string, { mergeBase, lockFile = join(root, LOCK_PATH), applies = () => true }: Scope = {}): Waiting {
  const untyped = existsSync(lockFile) && !locksTypes(readLockFile(lockFile));
  let listed: string[] | undefined;
  let earlier: string[] | undefined;
  const now = (): string[] => listed ??= isRepository(root) ? worktreeFiles(root) : [];
  const before = (): string[] => earlier ??= mergeBase === undefined ? [] : treeFiles(root, mergeBase);
  const waiting = new Map<string, string>();
  for (const pack of set.packs) {
    const settings = set.config.packs.find((p) => p.id === pack.id)?.settings;
    const missing = (need: Need): string | undefined => {
      if ("units" in need) return set.config.units === undefined ? "a Unit under units in .warden/config.yaml" : undefined;
      if ("setting" in need) return isEmpty(settings?.[need.setting]) ? `a value for the ${need.setting} setting of pack ${pack.id} in .warden/config.yaml` : undefined;
      if (!("file" in need)) return missingTool(need);
      const globs = fileGlobs(need.file, pack, settings);
      const found = (files: string[]): boolean => globs !== undefined && globs.some((glob) => files.some((file) => matchesPath(file, glob) && (files !== listed || existsSync(join(root, file)))));
      return globs === undefined || found(now()) || found(before()) ? undefined : named(globs);
    };
    for (const g of pack.practices.flatMap((x) => x.guardrails).filter(applies)) {
      for (const need of needsOf(g)) {
        const thing = missing(need);
        if (thing === undefined) continue;
        waiting.set(g.id, thing);
        break;
      }
      if (untyped && !waiting.has(g.id) && g.kind !== "instruction" && prefixOf(g) === "tsc") waiting.set(g.id, COMPILE_TYPES);
    }
  }
  return waiting;
}
