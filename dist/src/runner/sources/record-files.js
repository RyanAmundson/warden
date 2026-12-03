import { readFile } from "node:fs/promises";
import { defer } from "rxjs";
export function optionalRecordText(file) {
    return defer(async () => {
        try {
            return await readFile(file, "utf8");
        }
        catch (cause) {
            if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
                return undefined;
            throw cause;
        }
    });
}
