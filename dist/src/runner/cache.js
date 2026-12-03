import { mkdirSync, renameSync, writeFileSync } from "../io/sinks/files.js";
import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../compiler/lock.js";
import { wardenHome } from "./evidence.js";
const VIOLATION_CACHE = "violation-range";
const VERDICTS = ["fixed-input", "constant", "sublinear", "linear", "superlinear"];
export const cacheKey = (file, contentSha, g, { lockSha, warden }) => sha256(canonicalJson([g.implementation.startsWith("eslint:") ? "eslint-source-proof" : VIOLATION_CACHE, g.id, g.version, g.implementation, g.options ?? null, file, contentSha, lockSha, warden]));
const cacheDir = (project) => join(wardenHome(), "cache", project);
const isRecord = (value) => typeof value === "object" && value !== null;
const isCached = (value) => isRecord(value) && Array.isArray(value.violations);
export function readCache(project, key) {
    try {
        const cached = JSON.parse(readSnapshot(fileText(join(cacheDir(project), `${key}.json`), "utf8")));
        if (Array.isArray(cached))
            return { violations: cached };
        return isCached(cached) ? cached : undefined;
    }
    catch {
        return undefined;
    }
}
export function writeCache(project, key, violations, judgedSha) {
    mkdirSync(cacheDir(project), { recursive: true });
    const target = join(cacheDir(project), `${key}.json`);
    const temp = `${target}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(judgedSha === undefined ? violations : { violations, judgedSha }));
    renameSync(temp, target);
}
const benchDir = () => join(wardenHome(), "bench");
const isVerdict = (value) => typeof value === "string" && VERDICTS.includes(value);
const isPoint = (point) => Array.isArray(point) && point.length === 2 && point.every((n) => typeof n === "number");
const isSuperlinearMeasurement = (value) => typeof value.k === "number" && typeof value.f === "number" && Array.isArray(value.points) && value.points.every(isPoint);
const isCachedMeasurement = (value) => isRecord(value) && isVerdict(value.verdict) && (value.verdict !== "superlinear" || isSuperlinearMeasurement(value));
export function readBenchCache(key) {
    const file = join(benchDir(), `${key}.json`);
    let text;
    try {
        text = readSnapshot(fileText(file, "utf8"));
    }
    catch (cause) {
        if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
            return undefined;
        throw cause;
    }
    const cached = JSON.parse(text);
    if (cached === null)
        return undefined;
    if (!isCachedMeasurement(cached))
        throw new Error(`The benchmark cache at ${file} does not hold a measurement. Next action: delete ${file}, then run warden compile again`);
    return cached;
}
export function writeBenchCache(key, m) {
    mkdirSync(benchDir(), { recursive: true });
    writeFileSync(join(benchDir(), `${key}.json`), JSON.stringify(m));
}
