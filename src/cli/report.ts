import { loadRecords } from "../records/load.js";
import { type Guardrail, type Kind, type Practice, type RecordSet, type Tier, kindRank } from "../records/types.js";
import { learningScorecard } from "../review/learning.js";
import { type Baseline, readBaseline } from "../runner/baseline.js";
import { ESLINT_PASS, type Evidence, RUN_TOTAL, type Verdict, readEvidence } from "../runner/evidence.js";
import { textLines } from "./report-text.js";

const TIERS: Tier[] = ["edit", "commit", "boundary"];

type Timed = Evidence & { ms: number };
type Cost = Timed & { run: string };
type Pass = Evidence & { shared: string; members: string[] };
type Rules = Evidence & { rules: Record<string, number> };
type ScalingKey = { pack: string } | { guardrail: string } | Record<string, never>;

const isTimed = (e: Evidence): e is Timed => e.kind === "cost" && e.ms !== undefined;
const isCost = (e: Evidence): e is Cost => isTimed(e) && e.run !== undefined;
const isPass = (e: Evidence): e is Pass => e.kind === "cost" && e.shared !== undefined && e.members !== undefined;
const hasRules = (e: Evidence): e is Rules => e.rules !== undefined;

const median = (xs: number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const upper = s[mid] ?? 0;
  const lower = s[mid - 1];
  return lower === undefined || s.length % 2 === 1 ? upper : (lower + upper) / 2;
};

const round = (n: number): number => Math.round(n);

const spread = (xs: number[]): { medianMs: number; slowestMs: number; runs: number } => ({ medianMs: round(median(xs)), slowestMs: round(Math.max(0, ...xs)), runs: xs.length });

export interface GuardrailRow {
  guardrail: string;
  practice: string;
  kind: string;
  strength: "proven" | "prose";
  baselineRemaining: number;
  fired: number;
  medianMs?: number;
  slowestMs?: number;
  costShared?: string;
  medianMsPerFile?: number;
}

interface SharedRow {
  shared: string;
  guardrails: number;
  members: string[];
  medianMs: number;
  slowestMs: number;
}

interface PackTotalRow {
  pack: string;
  medianMs: number;
  slowestMs: number;
  runs: number;
}

interface PassTotalRow {
  shared: string;
  members: string[];
  medianMs: number;
  slowestMs: number;
  runs: number;
}

export interface TierRow {
  tier: Tier;
  medianMs: number;
  slowestMs: number;
  runs: number;
  earlyExits: number;
  budgetMs: number;
  withinBudget: boolean | null;
  overBudgetRuns: number;
  baseVerification?: ReturnType<typeof spread>;
  packs: PackTotalRow[];
  passes: PassTotalRow[];
}

export interface ScalingRow {
  pack?: string;
  guardrail?: string;
  verdict: Verdict;
  k?: number;
  warden: string;
  at: string;
  flippedFrom?: Verdict;
}

interface PracticeRow {
  practice: string;
  strongestKind: Kind;
  promote: boolean;
  guardrails: string[];
}

export interface Report {
  practices: PracticeRow[];
  guardrails: GuardrailRow[];
  shared: SharedRow[];
  tiers: TierRow[];
  scaling: ScalingRow[];
}

interface ReportSource {
  set: RecordSet;
  evidence: Evidence[];
  baseline: Baseline;
  pairs: { g: Guardrail; x: Practice }[];
  passSet: Set<Pass>;
  latest: Map<string, string>;
  current: Set<string>;
  shared: SharedRow[];
}

const keyOf = (members: string[]): string => [...members].sort().join("\0");

const sharedPasses = (evidence: Evidence[], known: Set<string>): Pass[] =>
  evidence.filter((e): e is Pass => isPass(e) && e.members.length > 1 && e.members.every((m) => known.has(m)));

const latestKeys = (evidence: Evidence[], passSet: Set<Pass>): Map<string, string> => {
  const latest = new Map<string, string>();
  for (const e of evidence) {
    if (isPass(e) && passSet.has(e)) {
      for (const m of e.members) latest.set(m, keyOf(e.members));
    } else if (e.kind === "cost" && e.shared === undefined && e.guardrail !== undefined) latest.delete(e.guardrail);
  }
  return latest;
};

const sharedRows = (passes: Pass[], current: Set<string>): SharedRow[] => [...current].flatMap((key) => {
  const rows = passes.filter((e) => keyOf(e.members) === key);
  const [first] = rows;
  if (first === undefined) return [];
  const ms = rows.flatMap((e) => (e.ms === undefined ? [] : [e.ms]));
  return [{ shared: first.shared, guardrails: first.members.length, members: first.members, medianMs: round(median(ms)), slowestMs: round(Math.max(0, ...ms)) }];
});

const reportSource = (set: RecordSet, evidence: Evidence[], baseline: Baseline): ReportSource => {
  const pairs = set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.map((g) => ({ g, x }))));
  const passes = sharedPasses(evidence, new Set(pairs.map(({ g }) => g.id)));
  const passSet = new Set(passes);
  const latest = latestKeys(evidence, passSet);
  const current = new Set(latest.values());
  return { set, evidence, baseline, pairs, passSet, latest, current, shared: sharedRows(passes, current) };
};

const sharedFor = ({ shared, latest }: ReportSource, id: string): SharedRow | undefined =>
  shared.find((s) => s.members.includes(id) && keyOf(s.members) === latest.get(id));

const baselineRemaining = (baseline: Baseline, id: string): number =>
  Object.values(baseline[id] ?? {}).reduce((sum, count) => sum + count, 0);

const guardrailRow = (source: ReportSource, { g, x }: { g: Guardrail; x: Practice }): GuardrailRow => {
  const { evidence, baseline } = source;
  const costShared = sharedFor(source, g.id)?.shared;
  const rows = evidence.filter((e): e is Timed => isTimed(e) && e.guardrail === g.id && e.outcome === undefined);
  const ms = rows.map((e) => e.ms);
  const perFile = rows.flatMap((e) => ((e.files ?? 0) > 0 ? [e.ms / (e.files ?? 0)] : []));
  const own = costShared === undefined
    ? { medianMs: round(median(ms)), slowestMs: round(Math.max(0, ...ms)), ...(perFile.length === 0 ? {} : { medianMsPerFile: Math.round(median(perFile) * 100) / 100 }) }
    : { costShared };
  return {
    guardrail: g.id,
    practice: x.id,
    kind: g.kind,
    strength: g.kind === "instruction" ? "prose" : "proven",
    baselineRemaining: baselineRemaining(baseline, g.id),
    fired: evidence.filter((e) => e.kind === "fired" && e.guardrail === g.id).length,
    ...own,
  };
};

const charge = (byPack: Map<string, Map<string, number>>, pack: string | undefined, run: string, ms: number): void => {
  if (pack === undefined) return;
  const runs = byPack.get(pack) ?? new Map<string, number>();
  runs.set(run, (runs.get(run) ?? 0) + ms);
  byPack.set(pack, runs);
};

const packRows = (inTier: Cost[], set: RecordSet): PackTotalRow[] => {
  const packOf = new Map(set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.map((g): [string, string] => [g.id, p.id]))));
  const byPack = new Map<string, Map<string, number>>();
  for (const e of inTier) {
    if (e.outcome !== undefined) continue;
    if (e.shared === undefined) charge(byPack, e.pack, e.run, e.ms);
    else for (const [id, ms] of Object.entries(e.rules ?? {})) charge(byPack, packOf.get(id), e.run, ms);
  }
  return set.packs.flatMap((p): PackTotalRow[] => {
    const runs = byPack.get(p.id);
    return runs === undefined ? [] : [{ pack: p.id, ...spread([...runs.values()]) }];
  });
};

const passRows = (inTier: Cost[], { current, passSet }: ReportSource): PassTotalRow[] => [...current].flatMap((key) => {
  const rows = inTier.filter((e): e is Cost & Pass & Rules => isPass(e) && hasRules(e) && passSet.has(e) && keyOf(e.members) === key);
  const [first] = rows;
  if (first === undefined) return [];
  const overhead = new Map<string, number>();
  for (const e of rows) {
    const rulesMs = Object.values(e.rules).reduce((a, b) => a + b, 0);
    overhead.set(e.run, (overhead.get(e.run) ?? 0) + e.ms - rulesMs);
  }
  return [{ shared: first.shared, members: first.members, ...spread([...overhead.values()]) }];
});

const tierRow = (source: ReportSource, tier: Tier): TierRow => {
  const { set, evidence } = source;
  const inTier = evidence.filter((e): e is Cost => isCost(e) && e.tier === tier);
  const totals = inTier.filter((e) => e.guardrail === RUN_TOTAL && e.outcome !== undefined);
  const ran = totals.filter((e) => e.outcome === "ran");
  const budgetMs = set.config.tierBudgetMs[tier];
  const durations = ran.map((e) => e.ms);
  const combined = spread(durations);
  const baseTimes = totals.flatMap((e) => (e.baseVerificationMs === undefined ? [] : [e.baseVerificationMs]));
  return {
    tier, ...combined, earlyExits: totals.length - ran.length, budgetMs,
    withinBudget: ran.length === 0 ? null : combined.medianMs <= budgetMs,
    overBudgetRuns: durations.filter((ms) => ms > budgetMs).length,
    ...(baseTimes.length === 0 ? {} : { baseVerification: spread(baseTimes) }),
    packs: packRows(inTier, set),
    passes: passRows(inTier, source),
  };
};

const practiceRows = (set: RecordSet): PracticeRow[] => set.packs
  .flatMap((p) => p.practices)
  .filter((x) => x.guardrails.length > 0)
  .map((x): PracticeRow => {
    const strongestKind = x.guardrails.map((g) => g.kind).reduce((a, b) => (kindRank(b) < kindRank(a) ? b : a));
    return { practice: x.id, strongestKind, promote: strongestKind === "review" || strongestKind === "instruction", guardrails: x.guardrails.map((g) => g.id) };
  })
  .sort((a, b) => kindRank(a.strongestKind) - kindRank(b.strongestKind));

const scalingKey = (e: Evidence): ScalingKey => (e.pack === undefined ? (e.guardrail === undefined ? {} : { guardrail: e.guardrail }) : { pack: e.pack });

const newestScaling = (evidence: Evidence[]): Map<string, ScalingRow> => {
  const newest = new Map<string, ScalingRow>();
  for (const e of evidence) {
    if (e.kind !== "scaling" || e.verdict === undefined || e.warden === undefined) continue;
    const key = scalingKey(e);
    const flipped = e.previous !== undefined && e.previous.verdict !== e.verdict ? { flippedFrom: e.previous.verdict } : {};
    newest.set(JSON.stringify(key), { ...key, verdict: e.verdict, ...(e.k === undefined ? {} : { k: e.k }), warden: e.warden, at: e.at, ...flipped });
  }
  return newest;
};

const scalingRows = ({ set, evidence }: ReportSource): ScalingRow[] => {
  const newest = newestScaling(evidence);
  const scalingOf = (key: ScalingKey): ScalingRow[] => {
    const row = newest.get(JSON.stringify(key));
    return row === undefined ? [] : [row];
  };
  return [
    ...set.packs.flatMap((p) => [...scalingOf({ pack: p.id }), ...p.practices.flatMap((x) => x.guardrails.flatMap((g) => scalingOf({ guardrail: g.id })))]),
    ...scalingOf({ guardrail: ESLINT_PASS }),
  ];
};

const policyRows = (set: RecordSet, source: ReportSource) => ({
  practices: practiceRows(set),
  guardrails: source.pairs.map((pair) => guardrailRow(source, pair)),
});

const cachedPolicyHistory = new WeakMap<Evidence[], { scope: string; guardrails: GuardrailRow[] }>();
const policyHistory = (set: RecordSet, evidence: Evidence[]): GuardrailRow[] => {
  const scope = JSON.stringify(set.packs.flatMap((pack) =>
    pack.practices.flatMap((practice) => practice.guardrails.map(({ id, kind }) => [id, kind, practice.id]))));
  const cached = cachedPolicyHistory.get(evidence);
  if (cached?.scope === scope) return cached.guardrails;
  const source = reportSource(set, evidence, {});
  const guardrails = source.pairs.map((pair) => guardrailRow(source, pair));
  cachedPolicyHistory.set(evidence, { scope, guardrails });
  return guardrails;
};

export const policyReport = (set: RecordSet, evidence: Evidence[]) => {
  const baseline = readBaseline(set.root);
  return {
    practices: practiceRows(set),
    guardrails: policyHistory(set, evidence).map((row) => ({ ...row, baselineRemaining: baselineRemaining(baseline, row.guardrail) })),
  };
};

export async function buildReport(root: string, wardenRoot: string): Promise<Report> {
  const set = await loadRecords(root, wardenRoot);
  const source = reportSource(set, readEvidence(set.config.project), readBaseline(root));
  return {
    ...policyRows(set, source),
    shared: source.shared,
    tiers: TIERS.map((tier) => tierRow(source, tier)),
    scaling: scalingRows(source),
  };
}

export async function runReport(root: string, wardenRoot: string, json: boolean): Promise<number> {
  const report = await buildReport(root, wardenRoot);
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }
  process.stdout.write(`${textLines(report).join("\n")}\n`);
  return 0;
}

export async function runLearningReport(root: string, wardenRoot: string, json: boolean): Promise<number> {
  const scorecard = await learningScorecard(root, wardenRoot);
  if (json) {
    process.stdout.write(`${JSON.stringify(scorecard, null, 2)}\n`);
    return 0;
  }
  process.stdout.write("Learning scorecard from retained checkout Evidence, dispute rulings, and repository review confirmations\n");
  for (const row of scorecard) {
    const precision = row.precision === null ? "unmeasured" : `${Math.round(row.precision * 100)}%`;
    const strength = row.mutationStrength === null ? "unmeasured" : `${Math.round(row.mutationStrength * 100)}%`;
    process.stdout.write(`${row.pack}/${row.guardrail}  resolved=${row.resolved}  upheld=${row.upheldDisputes}  precision=${precision}  confirmed ${row.practice} escapes=${row.confirmedPracticeEscapes}  stalls=${row.stalls}  mutation strength=${strength}\n`);
    if (row.mutationPolicyIssue !== undefined) process.stdout.write(`  Mutation evidence could not be verified: ${row.mutationPolicyIssue}\n`);
  }
  return 0;
}
