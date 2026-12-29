import { appendFileSync, linkSync, mkdirSync, renameSync, rmSync, temporaryDirectory, writeFileSync } from "../io/sinks/files.js";
import { directoryNames, pathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { descriptorBytes, descriptorStatus, fileDescriptor, fileText, releaseDescriptor } from "../io/sources/file-contents.js";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
const eventKinds = ["disputed", "fired", "resolved", "cost", "tampered", "stalled", "scaling", "step", "registered", "plugin", "commit", "change", "gate-off", "mutation", "hollow", "coverage", "audit-review", "command"];
export const RUN_TOTAL = "run";
export const ESLINT_PASS = "eslint-pass";
export const wardenHome = () => process.env.WARDEN_HOME ?? join(homedir(), ".warden");
export const evidenceFile = (project) => join(wardenHome(), "evidence", `${project}.jsonl`);
export function writeAtomic(file, text) {
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, text);
    renameSync(temp, file);
}
export const previousEvidenceFile = (project) => join(wardenHome(), "evidence", `${project}.1.jsonl`);
export const ROTATE_BYTES = 16 * 1024 * 1024;
export const LOOP_TAIL_BYTES = 1024 * 1024;
const sizeOf = (file) => {
    try {
        return readSnapshot(pathStatus(file)).size;
    }
    catch (cause) {
        if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
            return 0;
        throw cause;
    }
};
export function linkRecord(path, value) {
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temp = readSnapshot(temporaryDirectory(join(directory, ".pending-")));
    try {
        const candidate = join(temp, "record.json");
        writeFileSync(candidate, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flush: true });
        linkSync(candidate, path);
    }
    finally {
        rmSync(temp, { recursive: true, force: true });
    }
}
const inputEvidencePath = (project, run, home) => join(home, "evidence", "inputs", `project-${encodeURIComponent(project)}`, `${encodeURIComponent(run)}.json`);
export function withInputEvidence(project, run, home = wardenHome()) {
    if (run.hasInputEvidence !== true || run.run === undefined)
        return run;
    const file = inputEvidencePath(project, run.run, home);
    try {
        const inputs = JSON.parse(readSnapshot(fileText(file, "utf8")));
        if (!Array.isArray(inputs))
            throw new Error(`Input evidence at ${file} must contain a list of rule inputs.`);
        return { ...run, inputs };
    }
    catch (cause) {
        if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
            return run;
        throw cause;
    }
}
const rotate = (project) => {
    const previous = previousEvidenceFile(project);
    const expired = parseEvidence(tailOf(previous, Number.POSITIVE_INFINITY).toString("utf8"), (line) => line.includes('"hasInputEvidence":true'));
    try {
        renameSync(evidenceFile(project), previous);
    }
    catch (cause) {
        if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT"))
            throw cause;
        return;
    }
    for (const { run, hasInputEvidence } of expired) {
        if (run !== undefined && hasInputEvidence === true)
            rmSync(inputEvidencePath(project, run, wardenHome()), { force: true });
    }
};
export function appendEvidence(project, e) {
    if (!e.inputs?.length || e.run === undefined) {
        appendEvidenceJson(project, e);
        return;
    }
    const { inputs, ...summary } = e;
    writeAtomic(inputEvidencePath(project, e.run, wardenHome()), JSON.stringify(inputs));
    appendEvidenceJson(project, { ...summary, hasInputEvidence: true });
}
export function appendEvidenceJson(project, value) {
    mkdirSync(join(wardenHome(), "evidence"), { recursive: true });
    if (sizeOf(evidenceFile(project)) >= ROTATE_BYTES)
        rotate(project);
    appendFileSync(evidenceFile(project), `${JSON.stringify(value)}\n`);
}
export function evidenceProjects() {
    try {
        return readSnapshot(directoryNames(join(wardenHome(), "evidence")))
            .filter((f) => f.endsWith(".jsonl") && !f.endsWith(".1.jsonl"))
            .map((f) => f.slice(0, -".jsonl".length));
    }
    catch (cause) {
        if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
            return [];
        throw cause;
    }
}
const tailOf = (file, bytes) => {
    let fd;
    try {
        fd = readSnapshot(fileDescriptor(file));
    }
    catch (cause) {
        if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
            return Buffer.alloc(0);
        throw cause;
    }
    try {
        const size = readSnapshot(descriptorStatus(fd)).size;
        const length = Math.min(size, bytes);
        const buffer = Buffer.alloc(length);
        readSnapshot(descriptorBytes(fd, buffer, length, size - length));
        return buffer;
    }
    finally {
        readSnapshot(releaseDescriptor(fd));
    }
};
const isEvent = (value) => typeof value === "object" && value !== null && "at" in value && typeof value.at === "string" &&
    "kind" in value && eventKinds.some((kind) => kind === value.kind);
export const parseEvidence = (text, include) => text.split("\n").flatMap((l) => {
    try {
        if (l === "" || include?.(l) === false)
            return [];
        const value = JSON.parse(l);
        return isEvent(value) ? [value] : [];
    }
    catch {
        return [];
    }
});
export function readEvidenceTail(project, bytes, include) {
    const current = tailOf(evidenceFile(project), bytes + 1);
    const tail = Buffer.concat([tailOf(previousEvidenceFile(project), bytes + 1 - current.length), current]);
    return parseEvidence((tail.length <= bytes ? tail : tail.subarray(tail.indexOf("\n") + 1)).toString("utf8"), include);
}
export function readEvidence(project, include) {
    return readEvidenceTail(project, Number.POSITIVE_INFINITY, include);
}
export function readEvidenceFrom(project, offset) {
    const size = sizeOf(evidenceFile(project));
    if (offset === 0 || size < offset)
        return { events: readEvidence(project), offset: size };
    const fd = readSnapshot(fileDescriptor(evidenceFile(project)));
    try {
        const buffer = Buffer.alloc(size - offset);
        readSnapshot(descriptorBytes(fd, buffer, buffer.length, offset));
        const end = buffer.lastIndexOf("\n") + 1;
        return { events: parseEvidence(buffer.subarray(0, end).toString("utf8")), offset: offset + end };
    }
    finally {
        readSnapshot(releaseDescriptor(fd));
    }
}
