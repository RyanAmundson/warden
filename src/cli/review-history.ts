import { pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { join } from "node:path";
import { RecordError, loadRecords } from "../records/load.js";
import type { RecordSet } from "../records/types.js";
import {
  getRound, listRepositoryEscapeRounds, listRounds, reviewHistoryState, reviewSignals,
} from "../review/history.js";
import { type ReviewRound, type ReviewRulingInput, type ReviewSeries, recordEscape, recordReviewerError, reviewRepository } from "../review/series.js";
import { learningEditProposals, learningRemovalProposals, recurringReviewProposals } from "../review/learning.js";
import { recordProposals } from "../review/proposals.js";

export type SeriesOptions = Omit<ReviewSeries, "repository">;
type Proposals = Parameters<typeof recordProposals>[1];
type Scope = Parameters<typeof recordProposals>[0];

export function seriesKey(root: string, o: SeriesOptions): ReviewSeries {
  if (o.series.trim() === "" || o.target.trim() === "") {
    throw new Error("Series and target names must be nonempty. Next action: supply the controller's change ID and review target.");
  }
  return { repository: reviewRepository(root), series: o.series, target: o.target, capability: o.capability };
}

export const roundSummary = (round: ReviewRound) => ({
  id: round.id,
  number: round.number,
  previous: round.input.previous,
  base: round.input.base,
  head: round.input.head,
  ...round.result,
});

export const printRecord = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
};

export function runReviewHistory(root: string, o: SeriesOptions & { round?: string }): number {
  const key = seriesKey(root, o);
  if (o.round === undefined) {
    const rounds = listRounds(key).map(reviewHistoryState);
    printRecord(rounds.map((state, index) => ({
      ...roundSummary(state.round),
      signals: { ...reviewSignals(state, rounds[index - 1]), escapes: state.escapes },
    })));
  } else {
    printRecord(getRound(key, o.round));
  }
  return 0;
}

interface RoundQuery {
  repository: string | undefined;
  repositoryWide: boolean;
  rounds: ReviewRound[];
}

const roundsOf = (root: string, scope: Partial<SeriesOptions>): RoundQuery => {
  if (scope.series === undefined && scope.target === undefined && scope.capability === undefined) {
    const repository = reviewRepository(root);
    return { repository, repositoryWide: true, rounds: listRepositoryEscapeRounds(repository) };
  }
  if (scope.series === undefined || scope.target === undefined || scope.capability === undefined) {
    throw new Error("A series query needs its complete scope. Next action: supply --series, --target and --capability together, or omit all three to query the repository.");
  }
  const { series, target, capability } = scope;
  return { repository: undefined, repositoryWide: false, rounds: listRounds(seriesKey(root, { series, target, capability })) };
};

const escapesOf = (rounds: ReviewRound[], repositoryWide: boolean) =>
  rounds.flatMap((round) => {
    const { input } = round;
    const state = reviewHistoryState(round);
    return repositoryWide
      ? state.escapes.map((escape) => ({ ...escape, series: input.series, target: input.target, capability: input.capability }))
      : state.escapes;
  });

type Escape = ReturnType<typeof escapesOf>[number];

const additions = (escapes: Escape[]): Proposals => {
  const evidence = new Map<string, Escape[]>();
  for (const escape of escapes) {
    const group = evidence.get(escape.practice);
    if (group === undefined) evidence.set(escape.practice, [escape]);
    else group.push(escape);
  }
  return [...evidence].map(([practice, group]) => ({ action: "add", practice, evidence: group }));
};

const proposalScope = (repository: string, { series, target, capability }: Partial<SeriesOptions>): Scope => ({
  repository,
  ...(series === undefined ? {} : { series }),
  ...(target === undefined ? {} : { target }),
  ...(capability === undefined ? {} : { capability }),
});

interface LearningSource {
  set: RecordSet;
  wardenRoot: string;
  repository: string;
  add: Proposals;
}

const learningProposals = async ({ set, wardenRoot, repository, add }: LearningSource): Promise<Proposals> => {
  const recurring = await proposalSignal("Recurring Add", () => recurringReviewProposals(set, repository));
  const edits = await proposalSignal("Edit", () => learningEditProposals(set, wardenRoot));
  if (edits?.mutationPolicyIssue !== undefined) {
    process.stderr.write(`Mutation-backed Edit proposals are unavailable. ${edits.mutationPolicyIssue}\n`);
  }
  const remove = recurring === undefined ? [] : await proposalSignal("Remove", () =>
    learningRemovalProposals(set, wardenRoot, new Set([...add, ...recurring].map(({ practice }) => practice))));
  return [...add, ...(recurring ?? []), ...(edits?.edit ?? []), ...(remove ?? [])];
};

export async function runReviewProposals(root: string, wardenRoot: string, query: Partial<SeriesOptions> & { record?: boolean }): Promise<number> {
  const { repository, repositoryWide, rounds } = roundsOf(root, query);
  const add = additions(escapesOf(rounds, repositoryWide));
  const publish = (proposals: Proposals): void => {
    printRecord(query.record === true ? recordProposals(proposalScope(repository ?? reviewRepository(root), query), proposals) : proposals);
  };
  if (repository === undefined || !readSnapshot(pathExists(join(root, ".warden/config.yaml")))) {
    publish(add);
    return 0;
  }
  const set = await proposalSignal("Edit", () => loadRecords(root, wardenRoot));
  if (set === undefined) {
    publish(add);
    return 0;
  }
  publish(await learningProposals({ set, wardenRoot, repository, add }));
  return 0;
}

async function proposalSignal<T>(name: string, read: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const location = error instanceof RecordError ? `${error.file} ${error.pointer}`.trim() : "";
    process.stderr.write(`${name} proposals are unavailable. ${location === "" ? detail : `${location}: ${detail}`}\nNext action: fix the reported Warden input and run warden review proposals again.\n`);
    return undefined;
  }
}

type FindingOptions = SeriesOptions & Omit<ReviewRulingInput, "finding"> & { round: string; finding: string };

const reviewAttribution = (root: string, o: FindingOptions) => {
  const round = getRound(seriesKey(root, o), o.round);
  const finding = /^[1-9]\d*$/.test(o.finding) ? Number(o.finding) : NaN;
  const actor = o.actor.trim();
  const reason = o.reason.trim();
  const evidence = o.evidence.trim();
  if (actor === "" || reason === "" || evidence === "") {
    throw new Error("A review ruling needs an actor, reason and evidence. Next action: supply nonempty --actor, --reason and --evidence values.");
  }
  if (!round.result.findings.some(({ n }) => n === finding)) {
    throw new Error(`Round ${round.id} has no finding ${o.finding}. Next action: run warden review history for this series and select an existing finding number.`);
  }
  return { round, ruling: { finding, role: o.role, actor, reason, evidence } };
};

export function runReviewRule(root: string, o: FindingOptions): number {
  const { round, ruling } = reviewAttribution(root, o);
  printRecord(recordReviewerError(round, ruling));
  return 0;
}

export async function runReviewConfirm(root: string, wardenRoot: string, o: FindingOptions & { practice: string }): Promise<number> {
  const { round, ruling } = reviewAttribution(root, o);
  const set = await loadRecords(root, wardenRoot);
  if (!set.packs.some(({ practices }) => practices.some(({ id }) => id === o.practice))) {
    throw new Error(`No configured Practice has ID ${o.practice}. Next action: rerun with the Practice the finding concerns.`);
  }
  printRecord(recordEscape(round, { ...ruling, practice: o.practice }));
  return 0;
}
