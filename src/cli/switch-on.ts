import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { pathExists } from "../io/sources/paths.js";
import { basename, dirname, extname, join } from "node:path";
import { canonicalJson } from "../compiler/lock.js";
import { matchesPath } from "../records/paths.js";
import type { Pack } from "../records/types.js";
import { lazyWorktreeFiles } from "../runner/changed-git.js";
import { isRecord } from "./type-guards.js";

interface Detect {
  file: string;
  contains?: string;
  beside?: string;
  value: "path" | "folder" | "stem";
}

interface Setting {
  type?: string;
  default?: unknown;
  pattern?: string;
  items?: { pattern?: string };
  detect?: Detect;
}

const NOT_SOURCE = /(?:^|\/)(?:node_modules|dist|build|coverage|fixtures|__fixtures__|tests?|__tests__)\//;

export function withRequired(packs: ReadonlyMap<string, Pack>, ids: string[]): string[] {
  const ordered = new Set<string>();
  const add = (id: string): void => {
    if (ordered.has(id)) return;
    for (const required of packs.get(id)?.requires ?? []) add(required);
    ordered.add(id);
  };
  ids.forEach(add);
  return [...ordered];
}

const stemOf = (file: string): string => file.slice(0, file.length - extname(file).length);

const valueOf = (file: string, value: Detect["value"]): string => value === "path" ? file : value === "folder" ? dirname(file) : stemOf(file);

function detected(root: string, files: string[], setting: Setting, detect: Detect): unknown {
  const tracked = new Set(files);
  const pattern = setting.pattern ?? setting.items?.pattern;
  const values = files
    .filter((file) => matchesPath(file, detect.file) && !NOT_SOURCE.test(file))
    .filter((file) => detect.beside === undefined || tracked.has(join(dirname(file), detect.beside.replace("{stem}", () => basename(stemOf(file))))))
    .filter((file) => detect.contains === undefined || readSnapshot(fileText(join(root, file), "utf8")).includes(detect.contains))
    .map((file) => valueOf(file, detect.value))
    .filter((value) => pattern === undefined || new RegExp(pattern).test(value));
  const unique = [...new Set(values)].sort();
  const found = setting.type === "array" ? unique : unique.length === 1 ? unique[0] : undefined;
  if (found === undefined || unique.length === 0) return undefined;
  return canonicalJson(found) === canonicalJson(setting.default ?? null) ? undefined : found;
}

type Property = [string, unknown];

const settingOf = (pack: Pack, [key, value]: Property): Setting => {
  if (value === null || value === undefined) {
    throw new Error(`setting ${key} of pack ${pack.id} in ${pack.file} is ${value}. Next action: declare a schema for setting ${key} in ${pack.file}, then try again.`);
  }
  return isRecord(value) ? value : {};
};

export async function configEntry(root: string, pack: Pack, list = lazyWorktreeFiles(root)): Promise<{ id: string; paths: string[]; settings?: Record<string, unknown> }> {
  const properties: Property[] = Object.entries(pack.settings?.properties ?? {});
  const entry = { id: pack.id, paths: ["**/*"] };
  if (!properties.some((property) => settingOf(pack, property).detect !== undefined)) return entry;
  const files = (await list()).filter((file) => readSnapshot(pathExists(join(root, file))));
  const settings = Object.fromEntries(properties.flatMap((property) => {
    const setting = settingOf(pack, property);
    const value = setting.detect === undefined ? undefined : detected(root, files, setting, setting.detect);
    return value === undefined ? [] : [[property[0], value]];
  }));
  return Object.keys(settings).length === 0 ? entry : { ...entry, settings };
}
