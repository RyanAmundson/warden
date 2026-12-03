import { pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileBytes } from "../io/sources/file-contents.js";
import { join } from "node:path";
import { expectedOutputs } from "../compiler/compile.js";
import { LOCK_PATH, canonicalJson, readLock, sha256 } from "../compiler/lock.js";
import { RecordError, loadRecords } from "../records/load.js";
import type { RecordSet } from "../records/types.js";
import { listDisputeRulings } from "../runner/disputes.js";
import { type Evidence, readEvidence } from "../runner/evidence.js";
import type { ReviewFinding } from "./findings.js";
import { listRepositoryEscapeRounds, listRepositoryRounds, reviewHistoryState, reviewState } from "./history.js";
import { type ReviewRound, reviewRepository } from "./series.js";

const guardrailKey = (pack: string, guardrail: string): string => JSON.stringify([pack, guardrail]);

type Mutations = NonNullable<Evidence["mutations"]>;

interface Strength {
  at: string;
  policy: string;
  mutations: Mutations;
}

interface Policy {
  current: string | undefined;
  issue: string | undefined;
}

const currentPolicy = async (set: RecordSet, wardenRoot: string, measured: boolean): Promise<Policy> => {
  const { root } = set;
  if (!measured || !readSnapshot(pathExists(join(root, LOCK_PATH)))) return { current: undefined, issue: undefined };
  try {
    const actual = canonicalJson(readLock(root));
    const expected = await expectedOutputs(set, root, wardenRoot);
    return { current: actual === canonicalJson(expected.lock) ? sha256(actual) : undefined, issue: undefined };
  } catch (error) {
    if (!(error instanceof RecordError || error instanceof SyntaxError)) throw error;
    return { current: undefined, issue: error.message };
  }
};

async function retainedMutations(set: RecordSet, wardenRoot: string, recorded: Evidence[]) {
  const { root } = set;
  const measurements = recorded.filter((event) =>
    (event.kind === "mutation" || event.kind === "hollow") && event.root === root && event.mutations !== undefined &&
    event.pack !== undefined && event.guardrail !== undefined);
  const current = await currentPolicy(set, wardenRoot, measurements.length > 0);
  const mutationPolicyIssue = current.issue;
  const measuredGuardrails = new Set(measurements.map(({ pack, guardrail }) => JSON.stringify([pack, guardrail])));
  const strength = new Map<string, Strength>();
  for (const event of measurements) {
    const { at, policy, pack, guardrail, mutations } = event;
    if (policy !== undefined && policy === current.current && mutations !== undefined && pack !== undefined && guardrail !== undefined) {
      strength.set(guardrailKey(pack, guardrail), { at, policy, mutations });
    }
  }
  return { strength, measuredGuardrails, mutationPolicyIssue };
}

interface ReviewOccurrence {
  head: string;
  series: string;
  target: string;
  capability: string;
  round: string;
  finding: number;
  report: string;
}

function independentOccurrences(events: ReviewOccurrence[]): ReviewOccurrence[] {
  const parents = events.map((_, index) => index);
  const owner = new Map<string, number>();
  const parentOf = (index: number): number => parents[index] ?? index;
  const find = (index: number): number => {
    let root = index;
    while (parentOf(root) !== root) root = parentOf(root);
    while (index !== root) {
      const next = parentOf(index);
      parents[index] = root;
      index = next;
    }
    return root;
  };
  for (const [index, { head, series }] of events.entries()) {
    for (const key of [`head:${head}`, `series:${series}`]) {
      const prior = owner.get(key);
      if (prior === undefined) owner.set(key, index);
      else parents[find(index)] = find(prior);
    }
  }
  const distinct = new Set<number>();
  return events.filter((_, index) => {
    const root = find(index);
    if (distinct.has(root)) return false;
    distinct.add(root);
    return true;
  });
}

interface Group {
  practice: string;
  title: string;
  correction: string;
  occurrences: ReviewOccurrence[];
}

type Groups = Map<string, Group>;
type Practices = Map<string, string>;

const squashed = (value: string): string => value.trim().replace(/\s+/g, " ");

const recurring = (finding: ReviewFinding): boolean =>
  finding.blocks && finding.file !== undefined && finding.earlier === undefined &&
  finding.reproducesOn.includes("head") && !finding.reproducesOn.includes("base");

const occurrenceOf = (round: ReviewRound, finding: ReviewFinding): ReviewOccurrence => {
  const { head, series, target, capability, report } = round.input;
  return { head, series, target, capability, round: round.id, finding: finding.n, report: report.sha256 };
};

const addOccurrence = (groups: Groups, round: ReviewRound, practice: string, finding: ReviewFinding): void => {
  const title = squashed(finding.title);
  const correction = squashed(finding.correction);
  if (title === "" || correction === "") return;
  const key = canonicalJson([practice, title, correction]);
  const group = groups.get(key) ?? { practice, title, correction, occurrences: [] };
  group.occurrences.push(occurrenceOf(round, finding));
  groups.set(key, group);
};

const collect = (round: ReviewRound, practices: Practices, groups: Groups): void => {
  const { upholds } = round.input;
  const [upheld] = upholds;
  if (upholds.length !== 1 || upheld === undefined || practices.get(upheld.id) !== upheld.statement) return;
  for (const finding of reviewState(round).active) {
    if (recurring(finding)) addOccurrence(groups, round, upheld.id, finding);
  }
};

const proposals = (groups: Groups, minimum: number) =>
  [...groups.values()]
    .map((group) => ({ ...group, occurrences: independentOccurrences(group.occurrences) }))
    .filter(({ occurrences }) => occurrences.length >= minimum)
    .map(({ practice, title, correction, occurrences }) => ({
      action: "add", practice, evidence: [{ kind: "recurring-review-finding", title, correction, occurrences }],
    }));

export function recurringReviewProposals(set: RecordSet, repository: string) {
  const minimum = set.config.learning?.repeatFindings;
  if (minimum === undefined) return [];
  const practices = new Map(set.packs.flatMap((pack) => pack.practices.map(({ id, statement }) => [id, statement] as const)));
  const groups: Groups = new Map();
  const rounds = listRepositoryRounds(repository).sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id));
  for (const round of rounds) collect(round, practices, groups);
  return proposals(groups, minimum);
}

export async function learningEditProposals(set: RecordSet, wardenRoot: string) {
  const { project } = set.config;
  const disputes = new Map<string, ReturnType<typeof listDisputeRulings>>();
  for (const ruling of listDisputeRulings(project, set.root)) {
    if (ruling.status !== "upheld") continue;
    const key = guardrailKey(ruling.pack, ruling.guardrail);
    const group = disputes.get(key) ?? [];
    group.push(ruling);
    disputes.set(key, group);
  }
  const { strength, mutationPolicyIssue } = await retainedMutations(set, wardenRoot, readEvidence(project));
  const edit = set.packs.flatMap((pack) => pack.practices.flatMap((practice) => practice.guardrails.flatMap((guardrail) => {
    const key = guardrailKey(pack.id, guardrail.id);
    const evidence = (disputes.get(key) ?? [])
      .map(({ dispute, role, actor, reason, evidence, file, at }) => ({ kind: "upheld-dispute" as const, dispute, role, actor, reason, evidence, file, at }));
    const measurement = strength.get(key);
    const hollow = measurement !== undefined && measurement.mutations.missed.length > 0
      ? [{ kind: "hollow-mutation" as const, ...measurement }]
      : [];
    const signals = [...evidence, ...hollow];
    if (signals.length === 0) return [];
    return [{ action: "edit" as const, pack: pack.id, practice: practice.id, guardrail: guardrail.id, evidence: signals }];
  })));
  return { edit, mutationPolicyIssue };
}

export async function learningRemovalProposals(set: RecordSet, wardenRoot: string, addPractices: ReadonlySet<string>) {
  const minimum = set.config.learning?.removalRuns;
  const { root } = set;
  if (minimum === undefined || !readSnapshot(pathExists(join(root, LOCK_PATH)))) return [];
  const actual = readLock(root);
  const expected = await expectedOutputs(set, root, wardenRoot);
  if (canonicalJson(actual) !== canonicalJson(expected.lock)) return [];
  const policy = sha256(readSnapshot(fileBytes(join(root, LOCK_PATH))));
  const evidence = readEvidence(set.config.project).filter((e) => e.root === root);
  const checked = evidence.filter((e) => e.kind === "coverage" && e.policy === policy && e.tier === "boundary" &&
    e.run !== undefined && e.commit !== undefined && e.tree !== undefined && Array.isArray(e.members));
  if (checked.length < minimum) return [];
  const fired = new Set(evidence.filter((e) => e.kind === "fired").map((e) => e.guardrail));
  return set.packs.flatMap((pack) => pack.practices.flatMap((practice) => {
    if (addPractices.has(practice.id)) return [];
    const keep = new Map<string, string>();
    return practice.guardrails.flatMap((g) => {
      if (g.scope !== "project" || !g.implementation.startsWith("fs:")) return [];
      const { id, packDir: _packDir, ...rule } = g;
      const key = canonicalJson(rule);
      const replacement = keep.get(key);
      if (replacement === undefined) {
        keep.set(key, id);
        return [];
      }
      if (fired.has(id) || fired.has(replacement)) return [];
      const distinct = new Map(checked.filter((e) => e.members?.includes(id) && e.members.includes(replacement))
        .map(({ at, run, commit, tree }) => [tree, { at, run, commit, tree }]));
      if (distinct.size < minimum) return [];
      return [{ action: "remove", pack: pack.id, practice: practice.id, guardrail: id, replacement,
        approval: "policy-signer", evidence: [{ kind: "equivalent-coverage", policy, runs: [...distinct.values()] }] }];
    });
  }));
}

type Tally = Map<string, Set<string>>;

interface Tallies {
  resolved: Tally;
  stalls: Tally;
}

interface Scored extends Tallies {
  upheld: Map<string, number>;
  escaped: Map<string, number>;
  strength: Map<string, Strength>;
  measuredGuardrails: Set<string>;
  mutationPolicyIssue: string | undefined;
}

interface Outcome {
  pack: string;
  guardrail: string;
  tier: NonNullable<Evidence["tier"]>;
  sourceRun: string;
  file: string;
  resolved: boolean;
}

interface Load {
  resolutions: number;
  stalls: number;
  disputes: number;
  measurement: Mutations | undefined;
  variants: number;
}

const outcomeOf = (e: Evidence, root: string): Outcome | undefined => {
  const { guardrail, pack, file, tier, sourceRun } = e;
  if ((e.kind !== "resolved" && e.kind !== "stalled") || e.root !== root || guardrail === undefined || pack === undefined ||
      file === undefined || tier === undefined || sourceRun === undefined) return undefined;
  return { pack, guardrail, tier, sourceRun, file, resolved: e.kind === "resolved" };
};

const addTally = (tally: Tally, key: string, event: string): void => {
  const events = tally.get(key) ?? new Set<string>();
  events.add(event);
  tally.set(key, events);
};

const talliesOf = (recorded: Evidence[], root: string): Tallies => {
  const tallies: Tallies = { resolved: new Map(), stalls: new Map() };
  for (const e of recorded) {
    const outcome = outcomeOf(e, root);
    if (outcome === undefined) continue;
    const { tier, sourceRun, file } = outcome;
    addTally(outcome.resolved ? tallies.resolved : tallies.stalls, guardrailKey(outcome.pack, outcome.guardrail), JSON.stringify([tier, sourceRun, file]));
  }
  return tallies;
};

const countsOf = (keys: string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
};

const upheldOf = (project: string, root: string): Map<string, number> =>
  countsOf(listDisputeRulings(project, root).filter((ruling) => ruling.status === "upheld").map((ruling) => guardrailKey(ruling.pack, ruling.guardrail)));

const escapedOf = (root: string): Map<string, number> =>
  countsOf(listRepositoryEscapeRounds(reviewRepository(root)).flatMap((round) => reviewHistoryState(round).escapes.map(({ practice }) => practice)));

const ratio = (part: number, total: number): number | null => (total === 0 ? null : part / total);

const loadOf = (scored: Scored, key: string): Load => {
  const measurement = scored.strength.get(key)?.mutations;
  return {
    resolutions: scored.resolved.get(key)?.size ?? 0,
    stalls: scored.stalls.get(key)?.size ?? 0,
    disputes: scored.upheld.get(key) ?? 0,
    measurement,
    variants: measurement === undefined ? 0 : measurement.caught.length + measurement.missed.length,
  };
};

export async function learningScorecard(root: string, wardenRoot: string) {
  const set = await loadRecords(root, wardenRoot);
  const { project } = set.config;
  const recorded = readEvidence(project);
  const kept = await retainedMutations(set, wardenRoot, recorded);
  const tallies = talliesOf(recorded, root);
  const upheld = upheldOf(project, root);
  const escaped = escapedOf(root);
  const scored: Scored = { ...tallies, upheld, escaped, ...kept };
  const { mutationPolicyIssue } = scored;
  return set.packs.flatMap((pack) => pack.practices.flatMap((practice) => practice.guardrails.map((guardrail) => {
    const key = guardrailKey(pack.id, guardrail.id);
    const { resolutions, stalls, disputes, measurement, variants } = loadOf(scored, key);
    return {
      pack: pack.id,
      practice: practice.id,
      guardrail: guardrail.id,
      resolved: resolutions,
      stalls,
      upheldDisputes: disputes,
      precision: ratio(resolutions, resolutions + disputes),
      confirmedPracticeEscapes: scored.escaped.get(practice.id) ?? 0,
      mutationStrength: measurement === undefined ? null : ratio(measurement.caught.length, variants),
      ...(measurement === undefined ? {} : { mutations: measurement }),
      ...(mutationPolicyIssue !== undefined && scored.measuredGuardrails.has(key) ? { mutationPolicyIssue } : {}),
    };
  })));
}
