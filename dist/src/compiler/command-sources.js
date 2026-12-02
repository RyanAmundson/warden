import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { RecordError } from "../records/load.js";
import { projectKey } from "./command-files.js";
import { walk } from "./command-walk.js";
import { scriptsOf } from "./lock.js";
export const commandSources = (root, command, sources, { scripts = scriptsOf(root), owner = { file: "", id: "" } } = {}) => {
    const w = { root, realRoot: realpathSync(root), scripts, out: {}, strict: true, listed: new Set(), strictScripts: new Set(), nodeModules: new Set(), owner };
    const keys = sources.map((path) => {
        const key = projectKey(w, resolve(root, path));
        if (key === undefined)
            throw new RecordError(owner.file, `/guardrails/${owner.id}/sources`, `${path} is not a file inside the project, so the lock cannot hash it. Next action: create ${path} in the project or remove it from sources, then run warden compile.`);
        w.listed.add(key);
        return [key, resolve(root, path)];
    });
    walk(w, command, root);
    for (const [key, full] of keys)
        w.out[key] = readFileSync(full).toString("latin1");
    return w.out;
};
