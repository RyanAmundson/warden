import { canonicalPath } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileBytes } from "../io/sources/file-contents.js";
import { resolve } from "node:path";
import { RecordError } from "../records/load.js";
import { projectKey, type SourceOwner, type Walk } from "./command-files.js";
import { walk } from "./command-walk.js";
import { type PackageScripts, scriptsOf } from "./lock.js";

export const commandSources = (root: string, command: string, sources: string[], { scripts = scriptsOf(root), owner = { file: "", id: "" } }: { scripts?: PackageScripts; owner?: SourceOwner } = {}): Record<string, string> => {
  const w: Walk = { root, realRoot: readSnapshot(canonicalPath(root)), scripts, out: {}, strict: true, listed: new Set(), strictScripts: new Set(), nodeModules: new Set(), owner };
  const keys = sources.map((path) => {
    const key = projectKey(w, resolve(root, path));
    if (key === undefined) throw new RecordError(owner.file, `/guardrails/${owner.id}/sources`, `${path} is not a file inside the project, so the lock cannot hash it. Next action: create ${path} in the project or remove it from sources, then run warden compile.`);
    w.listed.add(key);
    return [key, resolve(root, path)] as const;
  });
  walk(w, command, root);
  for (const [key, full] of keys) w.out[key] = readSnapshot(fileBytes(full)).toString("latin1");
  return w.out;
};
