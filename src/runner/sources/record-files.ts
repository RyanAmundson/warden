import { readFile } from "node:fs/promises";
import { type Observable, defer } from "rxjs";

export function optionalRecordText(file: string): Observable<string | undefined> {
  return defer(async () => {
    try {
      return await readFile(file, "utf8");
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
      throw cause;
    }
  });
}
