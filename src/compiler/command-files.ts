import { existingPathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { RecordError } from "../records/load.js";
import { PROJECT_SOURCE, type PackageScripts } from "./lock.js";

export const NODE_ENTRY_EXTENSIONS = ["", ".js", ".json", ".node"];

export const PACK_PROGRAM = /^\$(?:\{WARDEN_PACK_DIR\}|WARDEN_PACK_DIR)\/([^$]*)$/;

export interface SourceOwner {
  file: string;
  id: string;
  packSources?: ReadonlyMap<string, string>;
  exactNodeEntry?: boolean;
}

export interface Walk {
  root: string;
  realRoot: string;
  scripts: PackageScripts;
  out: Record<string, string>;
  strict: boolean;
  listed: Set<string>;
  strictScripts: Set<string>;
  nodeModules: Set<string>;
  owner: SourceOwner;
}

export type ProgramKind = "shell" | "node";

export const scriptNamed = (scripts: PackageScripts, name: string): unknown => Reflect.get(Object(scripts), name);

export interface Program {
  cwd: string;
  word: string;
  form: string;
  rest?: string[] | undefined;
  kind?: ProgramKind | undefined;
}

export interface Command {
  w: Walk;
  cwd: string;
  form: string;
}

export interface CommandCall extends Command {
  cmd: string;
  args: string[];
}

export const pathInside = (base: string, full: string): string | undefined => {
  const key = relative(base, full);
  return key === "" || key.startsWith("..") || isAbsolute(key) ? undefined : key;
};

export const projectKey = (w: Walk, full: string): string | undefined => {
  const key = pathInside(w.root, full) ?? pathInside(w.realRoot, full);
  if (key === undefined || readSnapshot(existingPathStatus(full))?.isFile() !== true) return undefined;
  return `${PROJECT_SOURCE}${key.split(sep).join("/")}`;
};

export const argumentFiles = (w: Walk, cwd: string, words: string[]): string[] => [
  ...new Set(words.flatMap((word) => (word === "" || word.includes("$") ? [] : [projectKey(w, resolve(cwd, word))])).filter((k): k is string => k !== undefined)),
];

export const refuseCommand = (w: Walk, form: string, files: string[]): void => {
  if (!w.strict) return;
  const open = files.filter((k) => !w.listed.has(k));
  if (files.length > 0 && open.length === 0) return;
  const id = w.owner.id;
  const next =
    open.length > 0
      ? `list ${open.map((k) => k.slice(PROJECT_SOURCE.length)).join(", ")} under sources: in Guardrail ${id}, then run warden compile.`
      : `rewrite ${form} in Guardrail ${id} as a command Warden resolves, such as sh <file>, node <file>, or npm run <script>, then run warden compile.`;
  throw new RecordError(w.owner.file, `/guardrails/${id}/implementation`, `Guardrail ${id} runs ${form}, which Warden cannot resolve to the files it runs. Next action: ${next}`);
};
