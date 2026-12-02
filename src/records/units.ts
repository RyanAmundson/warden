import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { declaredKind, fieldOf } from "./load.js";
import { matchesPath, pathCaseKey } from "./paths.js";
import type { RecordSet, UnitDeclaration, UnitKind } from "./types.js";

export interface Unit extends UnitDeclaration {
  document: string;
}

interface Collection {
  collection: string;
  suffix: string;
  port: string;
}

interface Group {
  name: string;
  dir: string;
  term?: string;
  port: string;
  files: string[];
}

interface ArchitectureGroups {
  groupsIn(files: string[], settings: { groupCollections: Collection[] }, options: { allAncestors: boolean }): Group[];
  kebab(id: string): string;
}

interface UnitSources {
  files: string[];
  paths: string[];
  collections: Collection[];
  groupsIn: ArchitectureGroups["groupsIn"];
  terms: Map<string, string>;
}

const isArchitectureGroups = (value: unknown): value is ArchitectureGroups =>
  typeof value === "object" && value !== null && "groupsIn" in value && "kebab" in value &&
  typeof value.groupsIn === "function" && typeof value.kebab === "function";

const isCollection = (value: unknown): value is Collection => typeof value === "object" && value !== null && !Array.isArray(value);

const inScope = (paths: string[], file: string): boolean => paths.length === 0 || paths.some((glob) => matchesPath(file, glob));

export function declaredUnits(set: RecordSet): (Unit & { kindRecord: UnitKind })[] | undefined {
  return set.config.units?.map((unit) => {
    const kindRecord = declaredKind(set.config.unitKinds, unit.kind);
    if (kindRecord === undefined) throw new Error(`Unit ${unit.id} names Unit kind ${unit.kind}, which is not declared under unitKinds`);
    return { ...unit, document: posix.join(unit.folder, kindRecord.document), kindRecord };
  });
}

export function unitLookup<T extends Unit>(units: readonly T[], ignoreCase: boolean): (path: string) => T | undefined {
  const byFolder = new Map(units.map((unit) => [pathCaseKey(unit.folder, ignoreCase), unit]));
  return (path) => {
    let folder = pathCaseKey(path, ignoreCase);
    while (folder !== ".") {
      const owner = byFolder.get(folder);
      if (owner !== undefined) return owner;
      folder = posix.dirname(folder);
    }
    return byFolder.get(".");
  };
}

function collectionsOf(settings: unknown): Collection[] {
  const groupCollections = fieldOf(settings, "groupCollections");
  if (!Array.isArray(groupCollections)) return [];
  return groupCollections.map((entry) => {
    if (!isCollection(entry)) throw new Error("every architecture group collection must be a map");
    return entry;
  });
}

const unitOf = (collection: Collection, terms: Map<string, string>, group: Group): Unit => {
  const term = group.term === undefined ? undefined : terms.get(group.term);
  return { id: group.name, kind: collection.collection, folder: group.dir, document: `${group.dir}/CONTRACT.md`, ...(term === undefined ? {} : { term }) };
};

function collectedUnits(sources: UnitSources): Map<string, Unit> {
  const units = new Map<string, Unit>();
  for (const collection of sources.collections) {
    for (const group of sources.groupsIn(sources.files, { groupCollections: [collection] }, { allAncestors: true })) {
      if (units.has(group.dir) || (!inScope(sources.paths, group.port) && !group.files.some((file) => inScope(sources.paths, file)))) continue;
      units.set(group.dir, unitOf(collection, sources.terms, group));
    }
  }
  return units;
}

export async function loadUnits(set: RecordSet, wardenRoot: string): Promise<Unit[]> {
  const declared = declaredUnits(set);
  if (declared !== undefined) return declared;
  const architecture = set.config.packs.find((pack) => pack.id === "architecture");
  const collections = collectionsOf(architecture?.settings);
  if (architecture === undefined || collections.length === 0) return [];

  const loaded: unknown = await import(pathToFileURL(join(wardenRoot, "packs/architecture/fs.js")).href);
  if (!isArchitectureGroups(loaded)) throw new Error(`packs/architecture/fs.js in ${wardenRoot} does not export groupsIn and kebab`);
  const { projectFiles } = await import("../runner/baseline.js");
  const terms = new Map(set.packs.flatMap((pack) => pack.terms.map(({ id }) => [loaded.kebab(id), id] as const)));
  const units = collectedUnits({ files: projectFiles(set.root, ["**"]), paths: architecture.paths, collections, groupsIn: loaded.groupsIn, terms });
  return [...units.values()];
}
