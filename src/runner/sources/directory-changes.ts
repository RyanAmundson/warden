import { watch, type WatchEventType } from "node:fs";
import { readdir } from "node:fs/promises";
import { Observable, defer } from "rxjs";

export interface DirectoryChange {
  event: WatchEventType;
  name: string | null;
}

export function directoryChanges(path: string, recursive: boolean): Observable<DirectoryChange> {
  return new Observable((subscriber) => {
    const watcher = watch(path, { recursive }, (event, name) => subscriber.next({ event, name }));
    watcher.on("error", (cause) => subscriber.error(cause));
    return () => watcher.close();
  });
}

export const directoryEntries = (path: string): Observable<string[]> => defer(() => readdir(path));
