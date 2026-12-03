import { watch } from "node:fs";
import { readdir } from "node:fs/promises";
import { Observable, defer } from "rxjs";
export function directoryChanges(path, recursive) {
    return new Observable((subscriber) => {
        const watcher = watch(path, { recursive }, (event, name) => subscriber.next({ event, name }));
        watcher.on("error", (cause) => subscriber.error(cause));
        return () => watcher.close();
    });
}
export const directoryEntries = (path) => defer(() => readdir(path));
