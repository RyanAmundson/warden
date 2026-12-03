import { gitLines } from "./changed-git.js";
import { firstValueFrom } from "rxjs";
import { directoryChanges } from "./sources/directory-changes.js";
import { configuredProject, watchTargetPresent } from "./sources/watch-targets.js";
import { basename, dirname, join, resolve } from "node:path";
import { RecordError } from "../records/load.js";
import { stateFile } from "./daemon-state.js";
import { claudeDir } from "./doctor.js";
import { writeAtomic } from "./evidence.js";
import { trustDir } from "./trust.js";
import { writeWatchSettings } from "./watch-settings.js";
export function subscribeToDirectory(path, recursive, next, onError) {
    let opening = true;
    let openingError;
    const subscription = directoryChanges(path, recursive).subscribe({
        next,
        error(cause) {
            if (opening)
                openingError = cause;
            else
                onError(cause);
        },
    });
    opening = false;
    if (subscription.closed)
        throw openingError;
    return subscription;
}
const REPO_FILE = /^(config|packed-refs|HEAD|refs\/heads\/.+|worktrees\/[^/]+\/HEAD)$/;
const named = (...names) => (name) => names.includes(name);
export const gitPath = async (root, args) => resolve(root, (await gitLines(root, args)).join("\n").trim());
export const watchSpecs = async (root, repo) => [
    { path: join(root, ".warden"), recursive: true, changes: true },
    { path: root, recursive: false, accept: named(".warden", ".claude") },
    { path: repo, recursive: true, accept: (name) => REPO_FILE.test(name) },
    { path: await gitPath(root, ["rev-parse", "--git-path", "hooks"]), recursive: false },
    { path: join(root, ".claude"), recursive: false, accept: named("settings.json", "settings.local.json") },
    { path: claudeDir(), recursive: false, accept: named("settings.json") },
    { path: dirname(trustDir()), recursive: true, accept: (name) => name.startsWith(`${basename(trustDir())}/`) },
];
export const projectOf = async (root) => {
    try {
        return await firstValueFrom(configuredProject(join(root, ".warden/config.yaml"), ".warden/config.yaml"));
    }
    catch (cause) {
        if (!(cause instanceof RecordError))
            throw cause;
        return basename(root);
    }
};
export const active = (rt, w) => !rt.stopped && rt.projects.get(w.root) === w;
export const isPaused = (rt, project) => rt.settings.paused.includes(project);
export const updateSettings = (rt, next) => {
    writeWatchSettings(next);
    rt.settings = next;
};
export const saveState = (rt) => writeAtomic(stateFile(), `${JSON.stringify(rt.state)}\n`);
export const exists = (path) => firstValueFrom(watchTargetPresent(path));
