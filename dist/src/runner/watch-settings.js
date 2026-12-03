import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { isAbsolute, join } from "node:path";
import { RecordError } from "../records/load.js";
import { wardenHome, writeAtomic } from "./evidence.js";
const settingsFile = () => join(wardenHome(), "daemon", "watch-settings.json");
export const isProjectName = (name) => typeof name === "string" && name.length > 0;
const isRecord = (value) => typeof value === "object" && value !== null;
const isWatched = (row) => isRecord(row) && isProjectName(row.project) && typeof row.root === "string" && isAbsolute(row.root);
const isWatchSettings = (value) => {
    if (!isRecord(value) || !Array.isArray(value.added) || !Array.isArray(value.paused))
        return false;
    return value.added.every(isWatched) && value.paused.every(isProjectName);
};
export function readWatchSettings() {
    const file = settingsFile();
    let text;
    try {
        text = readSnapshot(fileText(file, "utf8"));
    }
    catch (cause) {
        if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
            return { added: [], paused: [] };
        throw cause;
    }
    let value;
    const invalid = () => new RecordError(file, "", "contains invalid watch settings. Next action: restore the last valid watch settings and restart the daemon");
    try {
        value = JSON.parse(text);
    }
    catch {
        throw invalid();
    }
    if (!isWatchSettings(value))
        throw invalid();
    return { added: value.added, paused: value.paused };
}
export const writeWatchSettings = (settings) => writeAtomic(settingsFile(), `${JSON.stringify(settings)}\n`);
