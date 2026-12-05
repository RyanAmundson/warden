import { pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileBytes } from "../io/sources/file-contents.js";
import { join } from "node:path";
import type { RunResult, Violation } from "../adapters/types.js";
import { LOCK_PATH, canonicalJson, sha256 } from "../compiler/lock.js";
import type { Kind } from "../records/types.js";
import { BASELINE_PATH, applyBaseline, carryRenames, readBaseline, writeBaseline, type Baseline } from "../runner/baseline.js";
import { type Changes, changesSinceMergeBase, cleanHead, commitsOf, covers, indexTree, matchesHead, skippedIndexPaths, sparseMode, stageFile } from "../runner/changed.js";
import { type Detection } from "../runner/daemon-state.js";
import { type Evidence, type RuleOutcome, type Outcome, appendEvidence } from "../runner/evidence.js";
import type { Killed, Notes, OverBudget } from "../runner/feedback.js";
import { recordResolutions } from "../runner/resolutions.js";
import { wholeTree } from "../runner/run.js";
import { type CostLog, type Fired, recordCosts, recordFired } from "./check-evidence.js";
import type { Plan } from "./check-plan.js";
import { baselineTotal, closeStep, failedOf, finish, noteAlerts, openStep, report, reportAlert } from "./check-record.js";
import type { Ready } from "./check-policy.js";
import { type Executed, mergeResults, sizeOf } from "./check-run.js";

interface JudgedRun {
  perFile: RunResult[];
  wholeProject: RunResult[];
  overBudget: OverBudget[];
  killed: Killed[];
  errors: { guardrail: string; problem: string }[];
  errored: Set<string>;
}

const problemOf = (r: RunResult): string => {
  if (r.problem === undefined) throw new Error(`Guardrail ${r.guardrail} errored without a problem`);
  return r.problem;
};

const judgedOf = (plan: Plan, run: Executed): JudgedRun => {
  const wanted = (r: RunResult): boolean => plan.selected.has(r.guardrail) || !plan.known.has(r.guardrail);
  const perFile = mergeResults([...run.ran.perFile, ...run.blobRun]).filter(wanted);
  const wholeProject = run.ran.wholeProject.filter(wanted);
  const results = [...perFile, ...wholeProject];
  const overBudget: OverBudget[] = results.filter((r) => r.overBudget === true).map((r) => ({ guardrail: r.guardrail, ms: r.ms, ...(r.shared?.budgetMs === undefined ? {} : { budgetMs: r.shared.budgetMs }) }));
  const killed: Killed[] = results.filter((r) => r.status === "killed").map((r) => ({ guardrail: r.guardrail, ms: r.ms, ...(r.command === undefined ? {} : { command: r.command }), ...(r.recovery === undefined ? {} : { recovery: r.recovery }) }));
  const errors = results.flatMap((r) => (r.status === "error" ? [{ guardrail: r.guardrail, problem: problemOf(r) }] : []));
  return { perFile, wholeProject, overBudget, killed, errors, errored: new Set(errors.map((e) => e.guardrail)) };
};

interface Sparse {
  missing: Set<string>;
  skipped: Set<string>;
  sparseProjectFiles: number;
  incompleteSparse: boolean;
}

interface Applied {
  failures: Violation[];
  previous: Baseline;
  next: Baseline;
  ratchetFrom: "head" | "uncommitted";
  sparse: Sparse;
  sparseCoverage: Record<string, Kind[]>;
}

const baselinePaths = (carried: Baseline): string[] => Object.values(carried).flatMap((entries) => Object.keys(entries));

const sparseOf = async (s: Ready, plan: Plan, carried: Baseline, outside: string[]): Promise<Sparse> => {
  const { live, root } = s;
  const missing = new Set(baselinePaths(carried).filter((file) => !readSnapshot(pathExists(join(root, file)))));
  const needsProject = live.tier === "commit" && plan.chosen.some((g) => wholeTree(g) || /^(?:tsc|cmd):/.test(g.implementation)) && sparseMode(root) !== "off";
  const skipped = await skippedIndexPaths(root, needsProject ? undefined : missing);
  const sparseProjectFiles = needsProject ? [...skipped].filter((file) => !readSnapshot(pathExists(join(root, file)))).length : 0;
  return { missing, skipped, sparseProjectFiles, incompleteSparse: outside.length > 0 || sparseProjectFiles > 0 };
};

const touched = (changes: Changes, v: Violation): boolean => {
  const lines = changes.lines.get(v.file);
  if (lines === "all") return true;
  for (let n = v.line; n <= (v.endLine ?? v.line); n++) if (lines?.has(n) === true) return true;
  return false;
};

type BlobJudge = (rule: string, file: string) => boolean;

const blobJudgeOf = (run: Executed): BlobJudge => {
  const judged = new Map(run.blobRun.filter((r) => r.status !== "killed" && r.status !== "error" && r.overBudget !== true).map((r) => [r.guardrail, r.judgedFiles]));
  return (rule, file) => judged.get(rule)?.get(file) === run.blobShas.get(file) && run.blobShas.has(file);
};

const sparseCoverageOf = (run: Executed, plan: Plan, judgedBlob: BlobJudge): Record<string, Kind[]> =>
  Object.fromEntries(run.sparsePaths.map((file) => [file, [...new Set(run.scope.blobRules.filter((g) => plan.selected.has(g.id) && judgedBlob(g.id, file)).map((g) => g.kind))]]));

const judgedFilesOf = (s: Ready, run: Executed, whole: RunResult[], { next, sparse }: { next: Baseline; sparse: Sparse }): string[] => {
  if (s.live.tier === "edit") return [...run.scope.scanned];
  const baselined = whole.flatMap((r) => Object.keys(next[r.guardrail] ?? {}).filter((file) => !sparse.missing.has(file) || !sparse.skipped.has(file)));
  return [...new Set([...run.scope.scanned, ...whole.flatMap((r) => r.violations.map((v) => v.file)), ...baselined])].filter((f) => f !== "");
};

const appliedOf = async (s: Ready, plan: Plan, run: Executed, judged: JudgedRun): Promise<Applied> => {
  const { root } = s;
  const changes = await changesSinceMergeBase(root, s.comparison, run.scope.indexedLint);
  const previous = readBaseline(root);
  const carried = plan.pack === undefined ? carryRenames(previous, changes.renames) : {};
  const sparse = await sparseOf(s, plan, carried, run.sparsePaths);
  const ratchetFrom = matchesHead(root, BASELINE_PATH) ? "head" : "uncommitted";
  const judgedBlobs = new Set(run.blobPaths);
  const exists = (file: string): boolean => !sparse.missing.has(file) || sparse.skipped.has(file) || judgedBlobs.has(file);
  const judgedBlob = blobJudgeOf(run);
  const narrow = applyBaseline(judged.perFile, carried, [...run.scope.scanned, ...run.blobPaths], { existing: exists, touched: (v) => touched(changes, v), canRatchet: (r, file) => !judgedBlobs.has(file) || judgedBlob(r.guardrail, file) });
  const files = judgedFilesOf(s, run, judged.wholeProject, { next: narrow.next, sparse });
  const wide = applyBaseline(judged.wholeProject, narrow.next, files, { existing: exists, touched: (v) => touched(changes, v) });
  return { failures: [...narrow.failures, ...wide.failures], previous, next: wide.next, ratchetFrom, sparse, sparseCoverage: sparseCoverageOf(run, plan, judgedBlob) };
};

const storeBaseline = (s: Ready, run: Executed, applied: Applied): void => {
  const { audit, live, opts, root } = s;
  const { previous, next } = applied;
  if (audit || live.tier === "edit" || run.scope.onlyCommit || canonicalJson(next) === canonicalJson(previous)) return;
  writeBaseline(root, next);
  if (live.tier !== "commit") return;
  stageFile(root, BASELINE_PATH);
  if (live.trigger === "manual" && opts.format !== "json") process.stdout.write(`Staged ${BASELINE_PATH}, which now holds ${baselineTotal(next)} baselined violations; it held ${baselineTotal(previous)}.\n`);
};

interface Noted {
  judged: JudgedRun;
  waiting: Plan["waiting"];
  sparsePaths: string[];
  root: string;
}

function ruleOutcome(result: RunResult | undefined): RuleOutcome {
  if (!result) return { status: "not-applicable", reason: "No files matched the rule in this check." };
  const reason = result.problem ?? result.recovery;
  const review = result.review;
  const comparison = review && { head: review.head, base: review.base, committed: !review.working };
  return { status: result.status, ...(comparison && { comparison }), ...(reason && { reason }) };
}

function ruleOutcomes(plan: Plan, judged: JudgedRun): Record<string, RuleOutcome> {
  const results = new Map([...judged.perFile, ...judged.wholeProject].map((r) => [r.guardrail, r]));
  const outcomes: Record<string, RuleOutcome> = {};
  for (const g of plan.chosen) {
    outcomes[g.id] = ruleOutcome(results.get(g.id));
  }
  for (const { guardrail, needs } of plan.waiting) outcomes[guardrail] = { status: "needs-input", reason: needs };
  return outcomes;
}

const notesOf = ({ judged, waiting, sparsePaths, root }: Noted, fired: Fired): Notes => ({
  ...(fired.repeated === undefined ? {} : { repeated: fired.repeated }),
  overBudget: judged.overBudget,
  killed: judged.killed,
  ...(judged.errors.length === 0 ? {} : { errors: judged.errors }),
  ...(waiting.length === 0 ? {} : { waiting }),
  ...(sparsePaths.length === 0 ? {} : { outside: sparsePaths, sparse: sparseMode(root) }),
});

interface Weighed {
  plan: Plan;
  run: Executed;
  judged: JudgedRun;
  applied: Applied;
}

interface Decided {
  scope: "full" | "partial";
  alert: Detection | undefined;
  failed: boolean;
  code: number;
  outcome: Outcome;
}

const noteNoGroups = (s: Ready, plan: Plan, run: Executed): void => {
  if (run.groups !== 0) return;
  const { scanned } = run.scope;
  openStep(s.live, "rules", { members: plan.chosen.map((g) => g.id), ...sizeOf(scanned) });
  closeStep(s.live, "done", { status: scanned.length === 0 ? "empty" : "cached" });
};

const fullScope = ({ opts }: Ready, w: Weighed): boolean =>
  opts.paths === undefined && opts.rule === undefined && w.plan.pack === undefined && !w.applied.sparse.incompleteSparse;

const treeFor = (s: Ready, scope: Decided["scope"], failed: boolean): string | undefined =>
  s.live.tier === "commit" && scope === "full" && !failed ? indexTree(s.root) : undefined;

const uncovered = (s: Ready, tree: string | undefined, d: Detection): boolean =>
  d.detail !== "unchecked-commit" || tree === undefined || !commitsOf(s.root, [d.file]).some((c) => covers(s.root, { tree, mergeBase: s.mergeBase }, c));

const alertOf = ({ advisory, audit }: Ready, open: Detection[], failed: boolean): Detection | undefined =>
  advisory || audit || !failed ? open[0] : undefined;

const exitCode = (s: Ready, w: Weighed, notes: Notes, alert: Detection | undefined): number =>
  alert !== undefined && !s.advisory ? reportAlert(alert, s.opts) : report({ failures: w.applied.failures, set: s.set, opts: s.opts, notes, audit: s.audit, advisory: s.advisory });

const isEmpty = (plan: Plan, run: Executed): boolean =>
  (plan.chosen.length === 0 && plan.waiting.length > 0) || (run.scope.scanned.length === 0 && run.ran.ran.length === 0 && run.blobRun.length === 0);

const outcomeOf = (audit: boolean, alert: Detection | undefined, empty: boolean, code: number): Outcome =>
  audit && alert !== undefined ? "refused" : empty && (!audit || code === 0) ? "empty" : "ran";

const decide = (s: Ready, w: Weighed, { notes, failed }: { notes: Notes; failed: boolean }): Decided => {
  const { audit, live } = s;
  if (!audit) closeStep(live, failed ? "fail" : "done");
  const scope = fullScope(s, w) ? "full" : "partial";
  const tree = treeFor(s, scope, failed);
  const open = s.alerts.filter((d) => uncovered(s, tree, d));
  const alert = alertOf(s, open, failed);
  noteAlerts(s, open);
  const code = exitCode(s, w, notes, alert);
  if (audit) closeStep(live, failed || code !== 0 ? "fail" : "done");
  return { scope, alert, failed, code, outcome: outcomeOf(audit, alert, isEmpty(w.plan, w.run), code) };
};

const extraOf = (costs: CostLog, { run, judged, plan, applied }: Weighed, decided: Decided): Partial<Evidence> => ({
  scope: decided.scope,
  ...(applied.sparse.incompleteSparse ? { sparseCoverage: applied.sparseCoverage, sparseProjectFiles: applied.sparse.sparseProjectFiles } : {}),
  ...(decided.alert === undefined ? {} : { alert: decided.alert.detail, next: decided.alert.next }),
  guardrails: plan.chosen.length,
  cached: run.ran.cached,
  rules: costs.rules,
  passes: costs.passes,
  cachedRules: judged.perFile.filter((r) => costs.rules[r.guardrail] === undefined && r.status === "pass" && r.judgedFiles?.size).map((r) => r.guardrail),
  ...(judged.wholeProject.some((result) => result.inputs !== undefined)
    ? { inputs: judged.wholeProject.flatMap((result) => result.inputs === undefined ? [] : [result.inputs]) } : {}),
  ratchet: [baselineTotal(applied.previous), baselineTotal(applied.next)],
  ratchetFrom: applied.ratchetFrom,
});

const cleanVerdict = (d: Decided): boolean => d.scope === "full" && d.code === 0 && d.alert === undefined && !d.failed;

const coveredHead = (s: Ready, run: Executed): string | undefined => {
  const before = run.beforeCoverage;
  if (before === undefined || cleanHead(s.root) !== before || sha256(readSnapshot(fileBytes(join(s.root, LOCK_PATH)))) !== run.lockSha) return undefined;
  return before;
};

const noteCoverage = (s: Ready, { run, judged }: Weighed, d: Decided): void => {
  const before = cleanVerdict(d) ? coveredHead(s, run) : undefined;
  if (before === undefined) return;
  const members = judged.wholeProject.filter((r) => run.coverageRules.has(r.guardrail) && r.status === "pass" && r.overBudget !== true && (r.files ?? 0) > 0).map((r) => r.guardrail);
  const coveredTree = members.length > 0 ? commitsOf(s.root, [before])[0]?.tree : undefined;
  if (coveredTree !== undefined) appendEvidence(s.project, { at: s.live.at, kind: "coverage", root: s.root, run: s.live.run, commit: before, tree: coveredTree, policy: run.lockSha, tier: s.live.tier, members });
};

export const conclude = async (s: Ready, plan: Plan, run: Executed): Promise<number> => {
  noteNoGroups(s, plan, run);
  openStep(s.live, "verdict");
  const judged = judgedOf(plan, run);
  const applied = await appliedOf(s, plan, run, judged);
  storeBaseline(s, run, applied);
  const costs = recordCosts(s, run);
  const fired = recordFired(s, run, judged.perFile, applied.failures);
  const outcomes = ruleOutcomes(plan, judged);
  const notes: Notes = notesOf({ judged, waiting: plan.waiting, sparsePaths: run.sparsePaths, root: s.root }, fired);
  notes.ruleOutcomes = outcomes;
  const weighed: Weighed = { plan, run, judged, applied };
  const decided = decide(s, weighed, { notes, failed: failedOf(applied.failures, notes) });
  const judgedRun = { set: s.set, failures: applied.failures, notes, extra: { ...extraOf(costs, weighed, decided), ruleOutcomes: outcomes } };
  const code = finish(s, { project: s.project, outcome: decided.outcome, files: run.scope.scanned, judged: judgedRun, blobs: { paths: run.blobPaths, bytes: run.blobBytes } }, decided.code);
  noteCoverage(s, weighed, decided);
  if (decided.alert === undefined && !decided.failed) recordResolutions(s.project, fired.prior, judged.perFile, { at: s.live.at, root: s.root, tier: s.live.tier, run: s.live.run, policy: fired.policy });
  if (s.audit) s.live.auditResult = { outcomes, complete: code === 0 && !decided.failed && !decided.alert };
  return code;
};
