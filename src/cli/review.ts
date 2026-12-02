import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { wardenVersion } from "../compiler/compile.js";
import { sha256 } from "../compiler/lock.js";
import { loadRecords } from "../records/load.js";
import type { Capability, ReviewRule } from "../records/types.js";
import { type Normalized, type ReviewAdapter, type ReviewScope, reviewAdapters } from "../review/adapter.js";
import { codeReview, codeReviewBase, isPullRequestUrl } from "../review/code-review.js";
import { type RawFinding, type Touched, type Triage, exitCode, touchedLines, triage } from "../review/findings.js";
import { getRound, recordRound, reviewSignals, reviewState } from "../review/history.js";
import type { ReviewRound, ReviewSeries } from "../review/series.js";
import { isAncestor } from "../runner/changed.js";
import { type ReviewOptions, requiredReport } from "./review-options.js";
import { printRecord, roundSummary, seriesKey, type SeriesOptions } from "./review-history.js";


type DiffMode = "no-untracked" | "commits";
type Reviewed = Capability & { review: NonNullable<Capability["review"]> };

const statusOf = (cause: unknown): unknown => (typeof cause === "object" && cause !== null && "status" in cause ? cause.status : undefined);

const resolveRef = (root: string, ref: string): string => {
  try {
    return execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (cause) {
    if (typeof statusOf(cause) !== "number") throw new Error("git is not available. Next action: install git and put it on PATH, then run the command again");
    throw new Error(`${ref} is not a commit. Next action: run git fetch origin ${ref}, then run the command again`);
  }
};

const readFile = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error(`${path} cannot be read. Next action: save the reviewer's report to ${path}, then run the command again`);
  }
};

const quote = (v: string): string => (/^[\w./@%+=:,-]+$/.test(v) ? v : `'${v.replaceAll("'", "'\\''")}'`);

interface Rerun {
  head: string;
  previousHead?: string | undefined;
  previousReport?: string | undefined;
}

const briefLine = (o: ReviewOptions, base: string, r: Rerun): string =>
  [
    `warden review brief --capability ${o.capability} --base ${base} --head ${r.head}`,
    ...(o.pullRequest === undefined ? [] : [`--pull-request ${quote(o.pullRequest)}`]),
    ...(o.component === undefined ? [] : [`--component ${quote(o.component)}`]),
    ...(r.previousHead === undefined ? [] : [`--previous-head ${r.previousHead}`]),
    ...(r.previousReport === undefined ? [] : [`--previous-report ${quote(r.previousReport)}`]),
    `--requirements ${o.requirements.map(quote).join(" ")}`,
  ].join(" ");

interface Unreviewed {
  o: ReviewOptions;
  base: string;
  head: string;
  capabilities: Capability[];
  ids: string[];
}

function refuseUnreviewed({ o, base, head, capabilities, ids }: Unreviewed): never {
  const why = capabilities.some((c) => c.id === o.capability) ? `Capability ${o.capability} has no review block` : `no Capability has id ${o.capability}`;
  const [first] = ids;
  if (first === undefined) throw new Error(`${why}. Next action: add a review block to a Capability in a pack, then run warden compile`);
  if (o.requirements.length === 0) throw new Error(`${why}. Next action: run the command again with --capability ${first} and --requirements <paths...>`);
  throw new Error(`${why}. Next action: run ${briefLine({ ...o, capability: first }, base, { head, previousHead: o.previousHead, previousReport: o.previousReport })}`);
}

const refuseMissingOptions = (adapter: ReviewAdapter, o: ReviewOptions): void => {
  if (adapter.id === "component-quality" && !/^[\w$.-]+$/.test(o.component ?? "")) {
    throw new Error("The component-quality adapter needs a component name. Next action: run the command again with --component <name>");
  }
  if (adapter === codeReview && !isPullRequestUrl(o.pullRequest)) {
    throw new Error("The code-review adapter needs a GitHub pull request URL. Next action: run the command again with --pull-request https://github.com/<owner>/<repo>/pull/<number>");
  }
};

const committedChangesOf = (root: string, diffMode: DiffMode): ((from: string, to: string) => Touched) => {
  const committedDiffs = new Map<string, Touched>();
  return (from: string, to: string): Touched => {
    const key = `${from}..${to}`;
    const previous = committedDiffs.get(key);
    if (previous !== undefined) return previous;
    const changed = touchedLines(root, from, to, diffMode);
    committedDiffs.set(key, changed);
    return changed;
  };
};

interface Prepared {
  root: string;
  base: string;
  head: string;
  previousHead: string | undefined;
  capability: Reviewed;
  adapter: ReviewAdapter;
  scope: ReviewScope;
}

async function prepare(root: string, wardenRoot: string, o: ReviewOptions, diffMode: DiffMode = "no-untracked"): Promise<Prepared> {
  const set = await loadRecords(root, wardenRoot);
  const capabilities = set.packs.flatMap((p) => p.capabilities);
  const capability = capabilities.find((c): c is Reviewed => c.id === o.capability && c.review !== undefined);
  const base = resolveRef(root, o.base);
  const head = resolveRef(root, o.head);
  if (capability === undefined) {
    const ids = capabilities.filter((c) => c.review !== undefined).map((c) => c.id);
    refuseUnreviewed({ o, base, head, capabilities, ids });
  }
  const adapter = reviewAdapters.get(capability.review.adapter);
  if (adapter === undefined) throw new Error(`no review adapter has id ${capability.review.adapter}. Next action: set the review adapter of Capability ${capability.id} to one of ${[...reviewAdapters.keys()].join(", ")}, then run warden compile`);
  const practices = set.packs.flatMap((p) => p.practices);
  const previousHead = o.previousHead === undefined ? undefined : resolveRef(root, o.previousHead);
  refuseMissingOptions(adapter, o);
  const scope: ReviewScope = {
    base,
    head,
    requirements: o.requirements,
    upholds: capability.upholds.map((id) => ({ id, statement: practices.find((p) => p.id === id)?.statement ?? id })),
    ...(previousHead === undefined ? {} : { previousHead }),
    ...(adapter !== codeReview || o.pullRequest === undefined ? {} : { pullRequest: o.pullRequest, committedChanges: committedChangesOf(root, diffMode) }),
    ...(adapter.id !== "component-quality" || o.component === undefined ? {} : {
      component: { name: o.component, root },
      resolveCommit: (abbreviation: string) => resolveRef(root, abbreviation),
    }),
  };
  return { root, base, head, previousHead, capability, adapter, scope };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const sameShape = (f: unknown): f is Pick<RawFinding, "n" | "title"> => isRecord(f) && typeof f.n === "number" && typeof f.title === "string";

const triageFindings = (path: string): NonNullable<ReviewScope["previous"]> => {
  const text = readFile(path);
  try {
    const parsed: unknown = JSON.parse(text);
    const findings = isRecord(parsed) ? parsed.findings : undefined;
    if (!Array.isArray(findings) || !findings.every(sameShape)) throw new Error("shape");
    return findings;
  } catch {
    throw new Error(`${path} is not a triage result. Next action: save the reviewer's triage --format json output to ${path}, then run the command again`);
  }
};

interface PreviousReport {
  root: string;
  adapter: ReviewAdapter;
  scope: ReviewScope;
  head: string;
  report: string;
}

const previousFindings = ({ root, adapter, scope, head, report }: PreviousReport): NonNullable<ReviewScope["previous"]> => {
  const text = readFile(report);
  const reportedBase = adapter === codeReview ? codeReviewBase(text) : undefined;
  const base = reportedBase === undefined ? scope.base : resolveRef(root, reportedBase);
  if (adapter === codeReview && !isAncestor(root, base, head)) {
    throw new Error(`${report} names a base outside the previous head's history. Next action: confirm the report's pull request merge base, then run the brief again.`);
  }
  const normalized = adapter.normalize(text, { ...scope, base, head });
  if (normalized.reviewedHead !== head || normalized.findings.some(({ severity, flaky }) => severity === "environment" || flaky)) {
    throw new Error(`${report} does not contain a completed review of ${head}. Next action: pass --previous-report with a completed review of ${head}.`);
  }
  return normalized.findings;
};

const refuseDirtyCheckout = (root: string, scope: ReviewScope): void => {
  if (scope.component === undefined) return;
  const clean = resolveRef(root, "HEAD") === scope.head && execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim() === "";
  if (!clean) throw new Error(`Component Quality needs a clean checkout at ${scope.head}. Next action: run the brief from a clean worktree at that commit`);
};

const carryPrevious = (root: string, o: ReviewOptions, { adapter, scope, previousHead }: Pick<Prepared, "adapter" | "scope" | "previousHead">): void => {
  if (o.previous !== undefined) scope.previous = triageFindings(o.previous);
  if (o.previousReport !== undefined && previousHead !== undefined) {
    scope.previous = previousFindings({ root, adapter, scope, head: previousHead, report: o.previousReport });
  }
};

export async function runBrief(root: string, wardenRoot: string, o: ReviewOptions): Promise<number> {
  const { capability, adapter, scope, previousHead } = await prepare(root, wardenRoot, o);
  refuseDirtyCheckout(root, scope);
  carryPrevious(root, o, { adapter, scope, previousHead });
  const invocation = adapter.invocation(capability.review, scope);
  if (invocation.tool === "Workflow" && !existsSync(invocation.input.scriptPath)) {
    throw new Error(`No Component Quality workflow at ${invocation.input.scriptPath}. Next action: install the component-quality skill and rerun the brief`);
  }
  process.stdout.write(`${JSON.stringify(invocation, null, 2)}\n`);
  return 0;
}

const label = (f: Triage["findings"][number]): string => (f.blocks ? "BLOCK" : f.kind === "env" ? "ENV" : f.kind === "flake" ? "RERUN" : "TASK");

const findingLine = (f: Triage["findings"][number]): string =>
  `${label(f)} ${f.n} ${f.kind} ${f.file === undefined ? "-" : `${f.file}${f.line === undefined ? "" : `:${f.line}`}`}  ${f.title}`;

const printTriage = (result: Triage): void => {
  for (const f of result.findings) process.stdout.write(`${findingLine(f)}\n`);
  if (result.next !== null) process.stdout.write(`Next action: ${result.next}\n`);
};

const touchedSince = (root: string, scope: ReviewScope, from: string, mode: Parameters<typeof touchedLines>[3] = "worktree"): Touched =>
  scope.committedChanges?.(from, scope.head) ?? touchedLines(root, from, scope.head, mode);

export async function runTriage(root: string, wardenRoot: string, o: ReviewOptions): Promise<number> {
  const { adapter, scope, previousHead } = await prepare(root, wardenRoot, o);
  if (previousHead !== undefined && o.previousReport !== undefined) {
    scope.previous = previousFindings({ root, adapter, scope, head: previousHead, report: o.previousReport });
  }
  const normalized = adapter.normalize(readFile(requiredReport("triage", o)), scope);
  const touched = touchedSince(root, scope, previousHead ?? scope.base);
  const round = previousHead === undefined ? 1 : 2;
  const retry = briefLine(o, scope.base, { head: scope.head, previousHead, previousReport: o.previousReport });
  const afterFix = briefLine(o, scope.base, { head: "HEAD", previousHead: scope.head, previousReport: o.report });
  const result = triage(normalized.findings, touched, round, { rerun: retry, rerunAfterFix: afterFix });
  if (result.verdict !== "pass" && o.requirements.length === 0) throw new Error("the rerun command needs the requirements. Next action: run warden review triage again with --requirements <paths...>");
  if (o.format === "json") process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else printTriage(result);
  return exitCode(result);
}

const reportBytes = (path: string): Buffer => {
  try {
    return readFileSync(path);
  } catch {
    throw new Error(`${path} cannot be read. Next action: save the reviewer's report to ${path} and rerun warden review record.`);
  }
};

const utf8 = (path: string, bytes: Buffer): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${path} is not UTF-8. Next action: save the native report as UTF-8 and rerun warden review record.`);
  }
};

const carryRound = (scope: ReviewScope, previous: ReviewRound | undefined): number => {
  if (previous === undefined) return 1;
  scope.previousHead = previous.input.head;
  scope.previous = previous.result.findings;
  return previous.number + 1;
};

function refuseInvalidNumbers(normalized: Normalized, previous: ReviewRound | undefined): void {
  const numbers = normalized.findings.map((finding) => finding.n);
  const unique = new Set(numbers).size === numbers.length;
  const positive = numbers.every((n) => Number.isSafeInteger(n) && n >= 1);
  const earlierKnown = normalized.findings.every((finding) => finding.earlier === undefined || previous?.result.findings.some(({ n }) => n === finding.earlier) === true);
  if (!unique || !positive || !earlierKnown) {
    throw new Error("The report has invalid finding numbers or a missing earlier finding. Next action: correct the finding references and rerun warden review record.");
  }
}

interface RoundSource {
  root: string;
  wardenRoot: string;
  o: ReviewOptions;
  key: ReviewSeries;
  scope: ReviewScope;
  settings: ReviewRule;
  previous: ReviewRound | undefined;
  bytes: Buffer;
  report: string;
  result: { verdict: "pass" | "fail"; findings: Triage["findings"] };
}

const roundEntry = async ({ root, wardenRoot, o, key, scope, settings, previous, bytes, report, result }: RoundSource): Promise<Parameters<typeof recordRound>[0]> => ({
  input: {
    ...key,
    previous: previous?.id ?? null,
    base: scope.base,
    head: scope.head,
    warden: await wardenVersion(wardenRoot),
    settings,
    upholds: scope.upholds,
    requirements: o.requirements.map((path) => ({ path: relative(root, resolve(path)), sha256: sha256(readFileSync(path)) })),
    report: { sha256: sha256(bytes), text: report },
    ...(o.pullRequest === undefined ? {} : { pullRequest: o.pullRequest }),
    ...(o.component === undefined ? {} : { component: o.component }),
  },
  result,
});

export async function runReviewRecord(
  root: string, wardenRoot: string, o: ReviewOptions, options: Pick<SeriesOptions, "series" | "target"> & { previousRound?: string },
): Promise<number> {
  const { adapter, capability, scope } = await prepare(root, wardenRoot, o, "commits");
  const key = seriesKey(root, { ...options, capability: capability.id });
  const previous = options.previousRound === undefined ? undefined : getRound(key, options.previousRound);
  const number = carryRound(scope, previous);
  const reportPath = requiredReport("record", o);
  const bytes = reportBytes(reportPath);
  const report = utf8(reportPath, bytes);
  const normalized = adapter.normalize(report, scope);
  const touched = touchedSince(root, scope, scope.previousHead ?? scope.base, "commits");
  const result = triage(normalized.findings, touched, number, { rerun: "rerun warden review record with the completed report" });
  if (result.verdict === "operational") {
    printRecord(result);
    return 2;
  }
  if (normalized.reviewedHead !== scope.head) {
    throw new Error(`The report must cover ${scope.head}. Next action: save the report on that commit and rerun warden review record.`);
  }
  refuseInvalidNumbers(normalized, previous);
  const priorState = previous === undefined ? undefined : reviewState(previous);
  const state = recordRound(await roundEntry({ root, wardenRoot, o, key, scope, settings: capability.review, previous, bytes, report, result: { verdict: result.verdict, findings: result.findings } }), previous);
  printRecord({ ...roundSummary(state.round), signals: reviewSignals(state, priorState) });
  return exitCode(result);
}
