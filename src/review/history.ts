import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { directoryItems } from "../io/sources/paths.js";
import { wallTime } from "../runner/sources/clock.js";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../compiler/lock.js";
import { linkRecord, wardenHome } from "../runner/evidence.js";
import type { FindingKind } from "./findings.js";
import { escapeDirectory, failedWith, listEscapes, readRuling, readSeriesOwner, recordSeriesOwner, type ReviewEntry, type ReviewRound, type ReviewSeries, seriesPath } from "./series.js";

const roundId = (number: number, entry: ReviewEntry): string =>
  `${number}:${sha256(canonicalJson(JSON.parse(JSON.stringify(entry))))}`;

const roundPath = (directory: string, number: number): string => join(directory, `round-${number}.json`);

const ofRepository = (round: ReviewRound, directory: string, repository: string): boolean => {
  if (typeof round.input?.repository !== "string" || seriesPath(round.input) !== directory) throw new Error("invalid series");
  return round.input.repository === repository;
};

const complete = (round: ReviewRound, number: number): boolean =>
  round.schema === 1 && round.number === number && round.input !== undefined && round.result !== undefined &&
  round.id === roundId(number, { input: round.input, result: round.result });

const readRound = (directory: string, number: number, repository?: string): ReviewRound | undefined => {
  const path = roundPath(directory, number);
  let text: string;
  try {
    text = readSnapshot(fileText(path, "utf8"));
  } catch (cause) {
    if (!failedWith(cause, "ENOENT")) throw cause;
    if (repository === undefined) return undefined;
    throw new Error(`Missing review round at ${path}. Next action: restore the recorded round from backup.`);
  }
  try {
    const round: ReviewRound = JSON.parse(text);
    if (repository !== undefined && !ofRepository(round, directory, repository)) return undefined;
    if (complete(round, number)) return round;
    throw new Error("invalid round");
  } catch {
    throw new Error(`Invalid review round at ${path}. Next action: restore the recorded round from backup.`);
  }
};

export function getRound(key: ReviewSeries, id: string): ReviewRound {
  const match = /^([1-9]\d*):[a-f0-9]{64}$/.exec(id);
  const number = Number(match?.[1]);
  const round = Number.isSafeInteger(number) ? readRound(seriesPath(key), number) : undefined;
  if (round?.id !== id) throw new Error(`No completed round ${id} in series ${key.series}. Next action: run warden review history for this series to find its completed rounds.`);
  return round;
}

export function listRounds(key: ReviewSeries): ReviewRound[] {
  const directory = seriesPath(key);
  const rounds: ReviewRound[] = [];
  for (let number = 1; ; number++) {
    const round = readRound(directory, number);
    if (round === undefined) return rounds;
    rounds.push(round);
  }
}

const seriesDirectories = (root: string): string[] => {
  try {
    return readSnapshot(directoryItems(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch (cause) {
    if (failedWith(cause, "ENOENT")) return [];
    throw cause;
  }
};

const roundNumbers = (directory: string, escapes: boolean): number[] => {
  const pattern = escapes ? /^escape-([1-9]\d*)$/ : /^round-([1-9]\d*)\.json$/;
  return readSnapshot(directoryItems(directory, { withFileTypes: true }))
    .filter((entry) => escapes ? entry.isDirectory() : entry.isFile())
    .map((entry) => Number(pattern.exec(entry.name)?.[1]))
    .filter(Number.isSafeInteger)
    .sort((left, right) => left - right);
};

const repositoryRounds = (repository: string, onlyEscapes: boolean): ReviewRound[] => {
  const root = join(wardenHome(), "review");
  const rounds: ReviewRound[] = [];
  for (const name of seriesDirectories(root)) {
    const directory = join(root, name);
    const owner = readSeriesOwner(directory);
    if (owner !== undefined && !(owner instanceof Error) && owner.repository !== repository) continue;
    for (const number of roundNumbers(directory, onlyEscapes)) {
      const round = readRound(directory, number, repository);
      if (round === undefined) continue;
      if (owner instanceof Error) throw owner;
      rounds.push(round);
    }
  }
  return rounds;
};

export const listRepositoryEscapeRounds = (repository: string): ReviewRound[] => repositoryRounds(repository, true);

export const listRepositoryRounds = (repository: string): ReviewRound[] => repositoryRounds(repository, false);

export function recordRound(entry: ReviewEntry, previous: ReviewRound | undefined): ReturnType<typeof reviewState> {
  const { input } = entry;
  const number = (previous?.number ?? 0) + 1;
  const directory = seriesPath(input);
  const id = roundId(number, entry);
  recordSeriesOwner(directory, input);
  for (let prior = 1; prior < number; prior++) {
    const round = readRound(directory, prior);
    if (round?.input.report.sha256 === input.report.sha256) {
      throw new Error(`This report already belongs to round ${round.id}. Next action: use that round's ID or submit a new report.`);
    }
  }
  const round: ReviewRound = { schema: 1, id, number, recordedAt: new Date(readSnapshot(wallTime())).toISOString(), ...entry };
  try {
    linkRecord(roundPath(directory, number), round);
    return { round, rulings: [], active: round.result.findings };
  } catch (cause) {
    if (!failedWith(cause, "EEXIST")) throw cause;
    const recorded = readRound(directory, number);
    if (recorded?.id === id) return reviewState(recorded);
    throw new Error(`Review series ${input.series} already has a different round ${number}. Next action: run warden review history for this series and use its latest completed round ID.`);
  }
}

export function reviewState(round: ReviewRound) {
  const directory = seriesPath(round.input);
  const rulings = round.result.findings.flatMap(({ n }) => readRuling(directory, round, n) ?? []);
  const errors = new Set(rulings.map(({ finding }) => finding));
  return { round, rulings, active: round.result.findings.filter(({ n }) => !errors.has(n)) };
}

export function reviewHistoryState(round: ReviewRound) {
  const escapes = listEscapes(escapeDirectory(seriesPath(round.input), round), round);
  const state = reviewState(round);
  const numbers = new Set(state.active.map(({ n }) => n));
  return { ...state, escapes: escapes.filter(({ finding }) => numbers.has(finding)) };
}

interface RepeatedKind {
  kind: FindingKind;
  previous: number[];
  current: number[];
}

export function reviewSignals(state: ReturnType<typeof reviewState>, previous: ReturnType<typeof reviewState> | undefined) {
  const { round, rulings, active: current } = state;
  const earlier = previous?.active ?? [];
  const repeated: RepeatedKind[] = [...new Set(current.map((finding) => finding.kind))].flatMap((kind) => {
    const numbers = earlier.filter((finding) => finding.kind === kind).map((finding) => finding.n);
    return numbers.length === 0 ? [] : [{ kind, previous: numbers, current: current.filter((finding) => finding.kind === kind).map((finding) => finding.n) }];
  });
  const limit = round.input.settings.roundLimit;
  const blocking = current.filter((finding) => finding.blocks).map((finding) => finding.n);
  return {
    reviewerErrors: rulings,
    repeated,
    escalation: limit !== undefined && round.number >= limit && blocking.length > 0 ? { limit, blocking } : null,
  };
}
