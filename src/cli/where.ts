import { canonicalPath } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadRecords } from "../records/load.js";
import { pathCaseKey } from "../records/paths.js";
import { type Capability, type RecordSet } from "../records/types.js";
import { type Unit, loadUnits } from "../records/units.js";
import { codeOf } from "./errno.js";

const relativeWithin = (root: string, path: string): string | undefined => {
  const projectPath = relative(root, path).split(sep).join("/");
  return isAbsolute(projectPath) || projectPath === ".." || projectPath.startsWith("../") ? undefined : projectPath;
};

const unitPath = (root: string, query: string): string | undefined => {
  const path = resolve(query);
  const direct = relativeWithin(root, path);
  if (direct !== undefined) return direct;
  const suffix: string[] = [];
  let prefix = path;
  for (;;) {
    try {
      return relativeWithin(root, join(readSnapshot(canonicalPath(prefix)), ...suffix));
    } catch (cause) {
      const code = codeOf(cause);
      if (code !== "ENOENT" && code !== "ENOTDIR") throw cause;
      const parent = dirname(prefix);
      if (parent === prefix) return undefined;
      suffix.unshift(basename(prefix));
      prefix = parent;
    }
  }
};

const serving = (records: RecordSet, query: string, capabilityOnly: boolean): Capability[] => {
  const explicitPath = query === "." || query === ".." || query.includes("/") || query.includes(sep);
  return explicitPath && !capabilityOnly ? [] : records.packs.flatMap((pack) => pack.capabilities.filter((capability) => capability.serves === query));
};

const ambiguous = (message: string): number => {
  process.stderr.write(`${message}\n`);
  return 2;
};

const answerCapability = (capability: Capability | undefined, named: Unit[], query: string, capabilityOnly: boolean): number | undefined => {
  if (capability !== undefined && named.length > 0) {
    return ambiguous(`${query} identifies a Unit and a Capability purpose. Next action: rerun with --capability for the Capability, or pass a project path for the Unit.`);
  }
  if (capability === undefined && !capabilityOnly) return undefined;
  process.stdout.write(capability === undefined ? `No Capability serves ${query}.\n` : `${capability.id}\t${capability.kind}\t${capability.purpose}\n`);
  return 0;
};

const ownerOf = (units: Unit[], records: RecordSet, path: string): Unit | undefined => {
  const pathKey = pathCaseKey(path, records.unitIgnoreCase === true);
  const covers = ({ folder }: Unit): boolean => {
    if (folder === ".") return true;
    const key = pathCaseKey(folder, records.unitIgnoreCase === true);
    return pathKey === key || pathKey.startsWith(`${key}/`);
  };
  return units.filter(covers).sort((a, b) => b.folder.length - a.folder.length)[0];
};

export async function runWhere(root: string, wardenRoot: string, query: string, capabilityOnly = false): Promise<number> {
  const records = await loadRecords(root, wardenRoot);
  const capabilities = serving(records, query, capabilityOnly);
  if (capabilities.length > 1) {
    return ambiguous(`More than one Capability serves ${query}: ${capabilities.map(({ id }) => id).join(", ")}. Next action: run warden compile to locate the conflicting records.`);
  }
  const units = capabilityOnly ? [] : await loadUnits(records, wardenRoot);
  const named = units.filter((unit) => unit.id === query || unit.term === query);
  const answered = answerCapability(capabilities[0], named, query, capabilityOnly);
  if (answered !== undefined) return answered;
  if (named.length > 1) {
    return ambiguous(`More than one Unit matches ${query}. Next action: run warden where with a path under one of these folders: ${named.map(({ folder }) => folder).sort().join(", ")}.`);
  }
  const projectPath = named.length === 0 ? unitPath(root, query) : undefined;
  const unit = named[0] ?? (projectPath === undefined ? undefined : ownerOf(units, records, projectPath));
  process.stdout.write(unit === undefined ? `No Unit for ${query}.\n` : `${unit.id}\t${unit.document}\n`);
  return 0;
}
