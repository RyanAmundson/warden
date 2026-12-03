import { commandText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { canonicalPath, directoryNames } from "../io/sources/paths.js";
import { fileText } from "../io/sources/file-contents.js";
import { wallTime } from "../runner/sources/clock.js";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../compiler/lock.js";
import type { ReviewRule } from "../records/types.js";
import { linkRecord, wardenHome } from "../runner/evidence.js";
import type { ReviewFinding } from "./findings.js";

export interface ReviewSeries {
  repository: string;
  series: string;
  target: string;
  capability: string;
}

export function reviewRepository(root: string): string {
  const common = readSnapshot(commandText("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: root, encoding: "utf8" })).trimEnd();
  return readSnapshot(canonicalPath(common));
}

interface ReviewInputs extends ReviewSeries {
  previous: string | null;
  base: string;
  head: string;
  warden: string;
  settings: ReviewRule;
  upholds: { id: string; statement: string }[];
  requirements: { path: string; sha256: string }[];
  report: { sha256: string; text: string };
  pullRequest?: string;
  component?: string;
}

interface ReviewResult {
  verdict: "pass" | "fail";
  findings: ReviewFinding[];
}

export interface ReviewEntry {
  input: ReviewInputs;
  result: ReviewResult;
}

export interface ReviewRound extends ReviewEntry {
  schema: 1;
  id: string;
  number: number;
  recordedAt: string;
}

export const seriesPath = (key: ReviewSeries): string =>
  join(wardenHome(), "review", sha256(canonicalJson([key.repository, key.series, key.target, key.capability])));

export const failedWith = (cause: unknown, code: string): boolean =>
  typeof cause === "object" && cause !== null && "code" in cause && cause.code === code;

const ownerPath = (directory: string): string => join(directory, "owner.json");

export function readSeriesOwner(directory: string): ReviewSeries | Error | undefined {
  const path = ownerPath(directory);
  let text: string;
  try {
    text = readSnapshot(fileText(path, "utf8"));
  } catch (cause) {
    if (failedWith(cause, "ENOENT")) return undefined;
    throw cause;
  }
  try {
    const owner: ReviewSeries = JSON.parse(text);
    if ([owner.repository, owner.series, owner.target, owner.capability].every((part) => typeof part === "string") &&
        seriesPath(owner) === directory) return owner;
    throw new Error("invalid series ownership");
  } catch {
    return new Error(`Invalid review series owner at ${path}. Next action: restore the series owner from backup.`);
  }
}

export function recordSeriesOwner(directory: string, { repository, series, target, capability }: ReviewSeries): void {
  const owner = readSeriesOwner(directory);
  if (owner instanceof Error) throw owner;
  if (owner !== undefined) return;
  try {
    linkRecord(ownerPath(directory), { repository, series, target, capability });
  } catch (cause) {
    if (!failedWith(cause, "EEXIST")) throw cause;
    const recorded = readSeriesOwner(directory);
    if (recorded instanceof Error) throw recorded;
    if (recorded === undefined) throw cause;
  }
}

export interface ReviewRulingInput {
  finding: number;
  role: "independent-reviewer" | "repository-owner";
  actor: string;
  reason: string;
  evidence: string;
}

interface ReviewRuling extends ReviewRulingInput {
  round: string;
  ruledAt: string;
}

const rulingPath = (directory: string, round: ReviewRound, finding: number): string =>
  join(directory, `error-${round.number}-${finding}.json`);

export const readRuling = (directory: string, round: ReviewRound, finding: number): ReviewRuling | undefined => {
  const path = rulingPath(directory, round, finding);
  let text: string;
  try {
    text = readSnapshot(fileText(path, "utf8"));
  } catch (cause) {
    if (failedWith(cause, "ENOENT")) return undefined;
    throw cause;
  }
  try {
    const ruling: ReviewRuling = JSON.parse(text);
    if (ruling.round === round.id && ruling.finding === finding &&
        (ruling.role === "independent-reviewer" || ruling.role === "repository-owner") &&
        [ruling.actor, ruling.reason, ruling.evidence, ruling.ruledAt].every((value) => typeof value === "string" && value.trim() !== "")) return ruling;
    throw new Error("invalid ruling");
  } catch {
    throw new Error(`Invalid review ruling at ${path}. Next action: restore the recorded ruling from backup.`);
  }
};

export function recordReviewerError(round: ReviewRound, input: ReviewRulingInput): ReviewRuling {
  const directory = seriesPath(round.input);
  const ruling = { ...input, round: round.id, ruledAt: new Date(readSnapshot(wallTime())).toISOString() };
  try {
    linkRecord(rulingPath(directory, round, input.finding), ruling);
    return ruling;
  } catch (cause) {
    if (!failedWith(cause, "EEXIST")) throw cause;
    const prior = readRuling(directory, round, input.finding);
    if (prior?.role === input.role && prior.actor === input.actor && prior.reason === input.reason && prior.evidence === input.evidence) return prior;
    throw new Error(`Finding ${input.finding} already has a different ruling. Next action: run warden review history for this series to inspect it.`);
  }
}

interface ReviewEscape extends ReviewRulingInput {
  kind: "escaped";
  round: string;
  head: string;
  practice: string;
  confirmedAt: string;
}

const escapeKey = (finding: number, practice: string): string =>
  `${sha256(canonicalJson([finding, practice]))}.json`;

export const escapeDirectory = (directory: string, round: ReviewRound): string => join(directory, `escape-${round.number}`);

const confirms = (escape: ReviewEscape, name: string, round: ReviewRound): boolean =>
  typeof escape.practice === "string" && escape.practice.length > 0 &&
  round.result.findings.some(({ n }) => n === escape.finding) && escapeKey(escape.finding, escape.practice) === name;

const readEscape = (directory: string, name: string, round: ReviewRound): ReviewEscape => {
  const path = join(directory, name);
  const source = readSnapshot(fileText(path, "utf8"));
  try {
    const escape: ReviewEscape = JSON.parse(source);
    if (escape.kind === "escaped" && escape.round === round.id && escape.head === round.input.head && confirms(escape, name, round) &&
        (escape.role === "independent-reviewer" || escape.role === "repository-owner") &&
        [escape.actor, escape.reason, escape.evidence, escape.confirmedAt].every((value) => typeof value === "string" && value.trim() !== "")) return escape;
    throw new Error("invalid confirmation");
  } catch {
    throw new Error(`Invalid review confirmation at ${path}. Next action: restore the confirmation from backup.`);
  }
};

export const listEscapes = (directory: string, round: ReviewRound): ReviewEscape[] => {
  let names: string[];
  try {
    names = readSnapshot(directoryNames(directory));
  } catch (cause) {
    if (failedWith(cause, "ENOENT")) return [];
    throw cause;
  }
  return names.filter((name) => /^[a-f0-9]{64}\.json$/.test(name)).sort().map((name) => readEscape(directory, name, round));
};

export function recordEscape(round: ReviewRound, input: ReviewRulingInput & { practice: string }): ReviewEscape {
  const series = seriesPath(round.input);
  if (readRuling(series, round, input.finding) !== undefined) {
    throw new Error(`Finding ${input.finding} has a reviewer-error ruling. Next action: run warden review history for this series to inspect it.`);
  }
  recordSeriesOwner(series, round.input);
  const directory = escapeDirectory(series, round);
  const name = escapeKey(input.finding, input.practice);
  const escape: ReviewEscape = { ...input, kind: "escaped", round: round.id, head: round.input.head, confirmedAt: new Date(readSnapshot(wallTime())).toISOString() };
  try {
    linkRecord(join(directory, name), escape);
    return escape;
  } catch (cause) {
    if (!failedWith(cause, "EEXIST")) throw cause;
    return readEscape(directory, name, round);
  }
}
