import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { isAbsolute, join } from "node:path";
import { RecordError } from "../records/load.js";
import { wardenHome, writeAtomic } from "./evidence.js";

export interface WatchSettings {
  added: { project: string; root: string }[];
  paused: string[];
}

const settingsFile = (): string => join(wardenHome(), "daemon", "watch-settings.json");

export const isProjectName = (name: unknown): name is string =>
  typeof name === "string" && name.length > 0;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isWatched = (row: unknown): row is WatchSettings["added"][number] =>
  isRecord(row) && isProjectName(row.project) && typeof row.root === "string" && isAbsolute(row.root);

const isWatchSettings = (value: unknown): value is WatchSettings => {
  if (!isRecord(value) || !Array.isArray(value.added) || !Array.isArray(value.paused)) return false;
  return value.added.every(isWatched) && value.paused.every(isProjectName);
};

export function readWatchSettings(): WatchSettings {
  const file = settingsFile();
  let text: string;
  try {
    text = readSnapshot(fileText(file, "utf8"));
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return { added: [], paused: [] };
    throw cause;
  }
  let value: unknown;
  const invalid = (): RecordError => new RecordError(file, "", "contains invalid watch settings. Next action: restore the last valid watch settings and restart the daemon");
  try {
    value = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (!isWatchSettings(value)) throw invalid();
  return { added: value.added, paused: value.paused };
}

export const writeWatchSettings = (settings: WatchSettings): void => writeAtomic(settingsFile(), `${JSON.stringify(settings)}\n`);
