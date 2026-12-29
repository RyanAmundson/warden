import { listEntries } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileText } from "../io/sources/file-contents.js";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import { TSC_CONFIG_SOURCE } from "../adapters/tsc-config.js";
import { isFields, RecordError } from "../records/load.js";
import { pathGroups } from "../records/paths.js";
import { type BenchSettings, type Guardrail, type Kind, type Need, type ProjectConfig, type RecordSet, type RunPoint, benchSettings } from "../records/types.js";

export const LOCK_FORMAT = 3;

export interface Lock {
  format: number;
  warden: string;
  sources: Record<string, string>;
  tools: Record<string, string>;
  generated: Record<string, string>;
  guardrails: Record<string, LockedGuardrail>;
  config: Pick<ProjectConfig, "project" | "base" | "tierBudgetMs" | "loopBreakerRepeats" | "mode"> & { bench?: BenchSettings };
}

export interface LockedGuardrail {
  kind: Kind;
  budgetMs: number;
  version: number;
  implementation: string;
  target?: Guardrail["target"];
  options: unknown;
  runs: RunPoint[];
  paths: string[];
  settings?: Record<string, unknown>;
  scope?: "project";
  benchmark?: "fixed-input";
  needs?: Need[];
}

export const TOOLS = ["eslint", "typescript-eslint", "typescript"] as const;

const wardenRequire = createRequire(import.meta.url);

export const firstLine = (text: string): string => text.split("\n")[0] ?? "";

export function packageVersion(file: string, manifest: unknown): unknown {
  if (manifest === null) throw new Error(`${file} is null, so it declares no version`);
  return isFields(manifest) ? manifest.version : undefined;
}

const versionOf = (name: string): string => {
  const file = `${name}/package.json`;
  try {
    const version = packageVersion(file, wardenRequire(file));
    if (typeof version !== "string") throw new Error(`${file} declares no version`);
    return version;
  } catch (cause) {
    throw new RecordError("", "/tools", `Warden's bundled ${name} does not load: ${firstLine(cause instanceof Error ? cause.message : String(cause))}. Next action: reinstall Warden so its bundled ${name} loads, then run warden doctor.`);
  }
};

export const bundledTools = (): Record<string, string> => Object.fromEntries(TOOLS.map((name) => [name, versionOf(name)]));

const OS_JUNK = new Set([".DS_Store", ".localized", "Thumbs.db", "desktop.ini"].map((n) => n.toLowerCase()));

export const isOsJunk = (name: string): boolean => OS_JUNK.has(name.normalize("NFKC").toLowerCase());

export const packFiles = async (base: string, dir: string): Promise<string[]> => {
  try {
    const entries = await firstValueFrom(listEntries(join(base, dir), { recursive: true, withFileTypes: true }));
    const link = entries.find((e) => e.isSymbolicLink());
    if (link !== undefined) {
      const path = join(link.parentPath, link.name);
      throw new RecordError(path, "", `is a symbolic link in a pack folder, so the lock cannot hash what it points to. Next action: replace ${path} with a copy of what it points to, then run warden compile.`);
    }
    return entries.filter((e) => e.isFile() && !isOsJunk(e.name)).map((e) => relative(base, join(e.parentPath, e.name)).split(sep).join("/"));
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return [];
    throw cause;
  }
};

export type PackageScripts = object | string | number | boolean;

const isScriptValue = (value: unknown): value is PackageScripts => value !== null && value !== undefined;

const scriptsIn = (manifest: unknown): PackageScripts => {
  const scripts = isFields(manifest) ? manifest.scripts : undefined;
  return isScriptValue(scripts) ? scripts : {};
};

export const scriptsOf = (root: string): PackageScripts => {
  const file = join(root, "package.json");
  if (!readSnapshot(pathExists(file))) return {};
  try {
    return scriptsIn(JSON.parse(readSnapshot(fileText(file, "utf8"))));
  } catch (cause) {
    throw new RecordError("package.json", "", `is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}. Next action: fix the JSON in package.json, then run warden compile.`);
  }
};

export const PROJECT_SOURCE = "./";

export const LOCK_PATH = ".warden/lock.json";

export const FIRST_STAMPING = "0.1.11";

const partsOf = (version: string): number[] => version.split(".").map(Number);

export const olderThan = (a: string, b: string): boolean => {
  const x = partsOf(a);
  const y = partsOf(b);
  const i = x.findIndex((n, j) => n !== y[j]);
  return i !== -1 && (x[i] ?? 0) < (y[i] ?? 0);
};


export const sha256 = (content: string | Buffer): string => createHash("sha256").update(content).digest("hex");

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const hashed = (files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(files)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, content]) => [path, sha256(content)]),
  );

export function computeLock(
  set: RecordSet,
  generated: Record<string, string>,
  sources: Record<string, string>,
  warden: string,
): Lock {
  const guardrails = set.packs
    .flatMap((pack) =>
      pack.practices.flatMap((practice) => {
        const entry = set.config.packs.find((p) => p.id === pack.id);
        const paths = pathGroups(practice.paths, entry?.paths ?? []).map((g) => g.join(" & "));
        return practice.guardrails.map((g): [string, LockedGuardrail] => [
          g.id,
          {
            kind: g.kind,
            budgetMs: g.budgetMs,
            version: g.version,
            implementation: g.implementation,
            ...(g.target === undefined ? {} : { target: g.target }),
            options: g.options ?? null,
            runs: [...g.runs].sort(),
            paths: g.scope === "project" ? [] : [...paths].sort(),
            ...(g.scope === undefined ? {} : { scope: g.scope }),
            ...(g.benchmark === undefined ? {} : { benchmark: g.benchmark }),
            ...(g.needs === undefined ? {} : { needs: g.needs }),
            ...(entry?.settings === undefined ? {} : { settings: entry.settings }),
          },
        ]);
      }),
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const { project, base, tierBudgetMs, loopBreakerRepeats, mode } = set.config;
  return {
    format: LOCK_FORMAT,
    warden,
    sources: hashed(sources),
    tools: bundledTools(),
    generated: hashed(generated),
    guardrails: Object.fromEntries(guardrails),
    config: { project, base, tierBudgetMs, loopBreakerRepeats, ...(mode === "audit" ? { mode } : {}), bench: benchSettings(set.config) },
  };
}

export const locksTypes = (lock: Lock): boolean => Object.keys(lock.sources).some((key) => key.startsWith(TSC_CONFIG_SOURCE));

export interface PriorLock {
  guardrails: unknown;
  generated: Record<string, unknown> | undefined;
}

export const previousLock = (text: string | undefined): PriorLock | undefined => {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (!isFields(value)) return undefined;
    const { guardrails, generated } = value;
    return { guardrails, generated: isFields(generated) ? generated : undefined };
  } catch {
    return undefined;
  }
};

export const readLock = (root: string): Lock => readLockFile(join(root, LOCK_PATH));

const isLock = (value: unknown): value is Lock => {
  if (!isFields(value)) return false;
  const { sources, generated } = value;
  return sources !== undefined && sources !== null && generated !== undefined && generated !== null;
};

const unreadable = (file: string): RecordError => new RecordError(file, "", "is not a lock Warden can read. Next action: restore it from version control, or run warden compile to write a new lock.");

export function readLockFile(file: string, text = readSnapshot(fileText(file, "utf8")), base?: string): Lock {
  const value: unknown = JSON.parse(text);
  if (isFields(value) && Number(value.format) > LOCK_FORMAT) {
    const location = base === undefined ? "" : `the lock at the merge base with ${base} `;
    const next = base === undefined ? "" : ` on ${base}, then run warden check --base ${base} again`;
    throw new RecordError(file, "/format", `${location}has format ${value.format}; this Warden reads formats up to ${LOCK_FORMAT}. Next action: install Warden ${value.warden}, the release that wrote the lock${next}.`);
  }
  if (isLock(value)) return value;
  throw unreadable(file);
}
