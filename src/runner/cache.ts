import { mkdirSync, renameSync, writeFileSync } from "../io/sinks/files.js";
import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Violation } from "../adapters/types.js";
import type { Measurement } from "./evidence.js";
import { canonicalJson, sha256 } from "../compiler/lock.js";
import type { Guardrail } from "../records/types.js";
import { wardenHome } from "./evidence.js";

const VIOLATION_CACHE = "violation-range";

const VERDICTS: readonly string[] = ["fixed-input", "constant", "sublinear", "linear", "superlinear"];

export const cacheKey = (file: string, contentSha: string, g: Guardrail, { lockSha, warden }: { lockSha: string; warden: string }): string =>
  sha256(canonicalJson([g.implementation.startsWith("eslint:") ? "eslint-target-proof" : VIOLATION_CACHE, g.id, g.version, g.implementation, g.options ?? null, file, contentSha, lockSha, warden]));

const cacheDir = (project: string): string => join(wardenHome(), "cache", project);

export interface CachedViolations {
  violations: Violation[];
  judgedSha?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isCached = (value: unknown): value is CachedViolations =>
  isRecord(value) && Array.isArray(value.violations);

export function readCache(project: string, key: string): CachedViolations | undefined {
  try {
    const cached: unknown = JSON.parse(readSnapshot(fileText(join(cacheDir(project), `${key}.json`), "utf8")));
    if (Array.isArray(cached)) return { violations: cached };
    return isCached(cached) ? cached : undefined;
  } catch {
    return undefined;
  }
}

export function writeCache(project: string, key: string, violations: Violation[], judgedSha?: string): void {
  mkdirSync(cacheDir(project), { recursive: true });
  const target = join(cacheDir(project), `${key}.json`);
  const temp = `${target}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(judgedSha === undefined ? violations : { violations, judgedSha }));
  renameSync(temp, target);
}

const benchDir = (): string => join(wardenHome(), "bench");

const isVerdict = (value: unknown): value is Measurement["verdict"] =>
  typeof value === "string" && VERDICTS.includes(value);

const isPoint = (point: unknown): point is [number, number] =>
  Array.isArray(point) && point.length === 2 && point.every((n) => typeof n === "number");

const isSuperlinearMeasurement = (value: Record<string, unknown>): boolean =>
  typeof value.k === "number" && typeof value.f === "number" && Array.isArray(value.points) && value.points.every(isPoint);

const isCachedMeasurement = (value: unknown): value is Measurement =>
  isRecord(value) && isVerdict(value.verdict) && (value.verdict !== "superlinear" || isSuperlinearMeasurement(value));

export function readBenchCache(key: string): Measurement | undefined {
  const file = join(benchDir(), `${key}.json`);
  let text: string;
  try {
    text = readSnapshot(fileText(file, "utf8"));
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
    throw cause;
  }
  const cached: unknown = JSON.parse(text);
  if (cached === null) return undefined;
  if (!isCachedMeasurement(cached)) throw new Error(`The benchmark cache at ${file} does not hold a measurement. Next action: delete ${file}, then run warden compile again`);
  return cached;
}

export function writeBenchCache(key: string, m: Measurement): void {
  mkdirSync(benchDir(), { recursive: true });
  writeFileSync(join(benchDir(), `${key}.json`), JSON.stringify(m));
}
