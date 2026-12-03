import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { defer, finalize, from } from "rxjs";
import { gitEnv } from "../enrollment-checkout.js";
const exec = promisify(execFile);
const isRecord = (value) => typeof value === "object" && value !== null;
const textOf = (field, value) => {
    if (value === undefined)
        return undefined;
    if (typeof value !== "string")
        throw new Error(`Warden caught an audit failure whose ${field} is ${String(value)}, which is not text`);
    return value;
};
const trimmedStderr = (stderr) => (stderr === null ? undefined : textOf("stderr", stderr)?.trim());
const failureOf = (cause) => {
    if (cause === null || cause === undefined)
        throw new Error(`Warden caught ${String(cause)} from the enrolled audit, which carries no exit code or message`);
    const failed = isRecord(cause) ? cause : {};
    const stderr = trimmedStderr(failed.stderr);
    return { exit: typeof failed.code === "number" ? failed.code : 2, message: textOf("message", Boolean(stderr) ? stderr : failed.message) };
};
const receiptLine = (line, file) => {
    const entry = JSON.parse(line);
    if (entry === null)
        throw new Error(`A receipt line in ${file} holds null, which is not an audit receipt`);
    return entry;
};
const receiptLines = async (path) => {
    let text;
    try {
        text = await readFile(path, "utf8");
    }
    catch (cause) {
        if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
            return [];
        throw cause;
    }
    return text.trim().split("\n").filter(Boolean).map((line) => receiptLine(line, path));
};
async function capture(run, signal) {
    const at = new Date().toISOString();
    const start = performance.now();
    let failure;
    try {
        await exec(process.execPath, run.args, { cwd: run.checkout, env: { ...gitEnv(), WARDEN_HOME: run.auditHome, GIT_ALLOW_PROTOCOL: "" }, maxBuffer: 64 * 1024 * 1024, signal });
    }
    catch (cause) {
        if (signal.aborted)
            throw cause;
        failure = failureOf(cause);
    }
    const lines = await receiptLines(join(run.auditHome, "evidence", `${run.project}.jsonl`));
    return { at, ms: performance.now() - start, failure, lines };
}
export function auditExecution(run) {
    return defer(() => {
        const abort = new AbortController();
        const signal = run.signal === undefined ? abort.signal : AbortSignal.any([run.signal, abort.signal]);
        return from(capture(run, signal)).pipe(finalize(() => abort.abort()));
    });
}
