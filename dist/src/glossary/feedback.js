import { mkdir, unlink } from "../io/sinks/files.js";
import { listNames, readFileText } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { basename, dirname, join } from "node:path";
import { sha256 } from "../compiler/lock.js";
import { isFields } from "../records/load.js";
import { wardenHome, writeAtomic } from "../runner/evidence.js";
export const sessionDirectory = (root, project, harness, session) => join(wardenHome(), "glossary", project, sha256(JSON.stringify([root, harness, session])));
export async function saveFeedback(path, text) {
    if (!text)
        return;
    const dir = join(dirname(path), "feedback");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    writeAtomic(join(dir, basename(path)), text);
}
export async function takeFeedback(dir) {
    const inbox = join(dir, "feedback");
    const files = await firstValueFrom(listNames(inbox)).catch((e) => {
        if (isFields(e) && e.code === "ENOENT")
            return [];
        throw e;
    });
    const messages = [];
    for (const file of files.filter(f => f.endsWith(".json")).sort()) {
        const path = join(inbox, file);
        try {
            const text = await firstValueFrom(readFileText(path, "utf8"));
            await unlink(path);
            messages.push(text);
        }
        catch (e) {
            if (!(isFields(e) && e.code === "ENOENT"))
                throw e;
        }
    }
    return messages;
}
