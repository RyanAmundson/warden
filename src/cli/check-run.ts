import { rmSync, temporaryDirectory } from "../io/sinks/files.js";
import { canonicalPath, pathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { monotonicTime } from "../runner/sources/clock.js";
import { fileBytes } from "../io/sources/file-contents.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GENERATED_TSCONFIG, TSC_CONFIG_SOURCE } from "../adapters/tsc-config.js";
import { checkedTarget, PARSE_ERROR, type RunContext, type RunResult, type Violation } from "../adapters/types.js";
import { LOCK_PATH, sha256 } from "../compiler/lock.js";
import type { Guardrail, RecordSet, Tier } from "../records/types.js";
import { projectFiles, projectInventory } from "../runner/baseline.js";
import { cleanHead, type StagedBlob, checkoutBlobs, sparseMode } from "../runner/changed.js";
import { cacheKey, type CachedViolations, readCache, writeCache } from "../runner/cache.js";
import { runGuardrails, wholeTree } from "../runner/run.js";
import { openStep, type Live } from "./check-record.js";
import type { Plan, Scope } from "./check-plan.js";
import type { Ready } from "./check-policy.js";

export const cacheableFileLint = (g: Guardrail): boolean => g.kind === "lint" && !wholeTree(g) && !g.implementation.startsWith("cmd:");

const sized = async (set: RecordSet, gs: Guardrail[], files: string[], ctx: RunContext): Promise<RunResult[]> => {
  const size = { files: files.length, bytes: files.reduce((n, f) => n + readSnapshot(pathStatus(join(ctx.root, f))).size, 0) };
  return (await runGuardrails(set, gs, files, ctx)).map((r) => ({ ...size, ...r }));
};

interface CacheRun {
  set: RecordSet;
  gs: Guardrail[];
  scanned: string[];
  shas: ReadonlyMap<string, string>;
  ctx: RunContext;
  project: string;
  lockSha: string;
  warden: string;
  tier: Tier;
}

interface Cached {
  perFile: RunResult[];
  wholeProject: RunResult[];
  ran: RunResult[];
  cached: number;
}

interface Groups {
  lint: Guardrail[];
  rest: Guardrail[];
  trees: Guardrail[];
  activeFull: Guardrail[];
}

const groupsOf = ({ set, gs, scanned }: CacheRun): Groups => {
  const active = gs.filter((g) => g.scope === "project");
  return {
    lint: scanned.length === 0 ? [] : gs.filter(cacheableFileLint),
    rest: gs.filter((g) => !cacheableFileLint(g) && !wholeTree(g) && (scanned.length > 0 || !g.implementation.startsWith("eslint:"))),
    trees: gs.filter((g) => wholeTree(g) && g.scope !== "project"),
    activeFull: active.filter((g) => g.unitExample === undefined || set.config.units !== undefined),
  };
};

const shaOf = (shas: ReadonlyMap<string, string>, file: string): string => {
  const sha = shas.get(file);
  if (sha === undefined) throw new Error(`Warden hashed no content for ${file}.`);
  return sha;
};

const lintKey = ({ shas, lockSha, warden }: CacheRun, file: string, g: Guardrail): string => cacheKey(file, shaOf(shas, file), g, { lockSha, warden });

interface Lookups {
  hits: Map<string, CachedViolations>;
  misses: Set<string>;
}

const lookups = (run: CacheRun, lint: Guardrail[]): Lookups => {
  const hits = new Map<string, CachedViolations>();
  const misses = new Set<string>();
  for (const g of lint) {
    for (const f of run.scanned) {
      const key = lintKey(run, f, g);
      const cached = run.tier === "edit" ? readCache(run.project, key) : undefined;
      if (cached === undefined) misses.add(f);
      else hits.set(key, cached);
    }
  }
  return { hits, misses };
};

interface LintState extends CacheRun, Lookups {
  unparsed: Set<string>;
  fresh: RunResult[];
}

interface LintFile {
  guardrail: Guardrail;
  file: string;
  key: string;
  judgedFiles: Map<string, string>;
  r: RunResult | undefined;
}

const cachedOnes = (file: LintFile, expected: string | undefined, hits: Lookups["hits"]): Violation[] => {
  const cached = hits.get(file.key);
  if (cached === undefined) throw new Error(`No cached result for ${file.key}`);
  if (cached.judgedSha !== undefined && cached.judgedSha === expected) file.judgedFiles.set(file.file, cached.judgedSha);
  return cached.violations;
};

const sameSource = (r: RunResult, own: Violation[], file: string, expected: string | undefined): boolean => {
  const actual = r.inputShas?.get(file);
  return actual === undefined ? r.inputShas === undefined || own.length === 0 : actual === expected;
};

const fileViolations = (run: LintState, file: LintFile): Violation[] => {
  const expected = run.shas.get(file.file);
  if (!run.misses.has(file.file)) return cachedOnes(file, expected, run.hits);
  if (file.r === undefined) throw new TypeError(`Warden ran no result for Guardrail ${file.guardrail.id}.`);
  const own = file.r.violations.filter((v) => v.file === file.file);
  if (!file.r.overBudget && !run.unparsed.has(file.file) && sameSource(file.r, own, file.file, expected)) writeCache(run.project, file.key, own, file.judgedFiles.get(file.file));
  return own;
};

const kept = (r: RunResult | undefined, judgedFiles: Map<string, string>): Pick<RunResult, "ms" | "overBudget" | "shared" | "judgedFiles"> => ({
  ms: r?.ms ?? 0,
  overBudget: r?.overBudget === true,
  ...(r?.shared === undefined ? {} : { shared: r.shared }),
  ...(judgedFiles.size === 0 ? {} : { judgedFiles }),
});

const lintResult = (run: LintState, g: Guardrail): RunResult => {
  const r = run.fresh.find((x) => x.guardrail === g.id);
  if (r !== undefined && (r.status === "killed" || r.status === "error")) return r;
  const judgedFiles = new Map(r?.judgedFiles);
  const violations = run.scanned.flatMap((file) => fileViolations(run, { guardrail: g, file, key: lintKey(run, file, g), judgedFiles, r }));
  const verdict = checkedTarget(violations, judgedFiles.size > 0, g.target?.description ?? "No parsed file matched the rule scope.");
  return { guardrail: g.id, ...verdict, violations, ...kept(r, judgedFiles) };
};

const sparseError = (g: Guardrail): RunResult => ({
  guardrail: g.id,
  status: "error",
  violations: [],
  ms: 0,
  problem: "Project-scoped rules need the complete checkout. Next action: run the same Warden check from a full worktree.",
});

const fullRun = async (run: CacheRun, full: Guardrail[]): Promise<RunResult[]> => {
  const start = readSnapshot(monotonicTime());
  const { entries, nonRegular, bytes } = await projectInventory(run.set.root);
  const results = await runGuardrails(run.set, full, entries, { ...run.ctx, projectInventory: { nonRegular, discoveryMs: readSnapshot(monotonicTime()) - start } });
  return results.map((result) => ({ files: entries.length, bytes, ...result }));
};

const othersOf = async (run: CacheRun, groups: Groups, sparse: boolean): Promise<RunResult[]> => {
  const { set, ctx, scanned, tier } = run;
  const others = [
    ...(groups.rest.length > 0 ? await sized(set, groups.rest, scanned, ctx) : []),
    ...(groups.trees.length > 0 ? await sized(set, groups.trees, projectFiles(set.root, set.config.packs.flatMap((p) => p.paths), tier !== "commit"), ctx) : []),
  ];
  if (groups.activeFull.length === 0) return others;
  const full = sparse ? groups.activeFull.map(sparseError) : await fullRun(run, groups.activeFull);
  return [...others, ...full];
};

const runCached = async (run: CacheRun): Promise<Cached> => {
  const groups = groupsOf(run);
  const sparse = groups.activeFull.length > 0 && sparseMode(run.set.root) !== "off";
  const { hits, misses } = lookups(run, groups.lint);
  const fresh = misses.size > 0 ? await sized(run.set, groups.lint, [...misses], { ...run.ctx, captureLintSource: true }) : [];
  const parse = fresh.filter((r) => r.guardrail === PARSE_ERROR);
  const unparsed = new Set(parse.flatMap((r) => r.violations.map((v) => v.file)));
  const results = groups.lint.map((g) => lintResult({ ...run, hits, misses, unparsed, fresh }, g));
  const wholeProject = await othersOf(run, groups, sparse);
  return { perFile: [...results, ...parse], wholeProject, ran: [...fresh, ...wholeProject], cached: hits.size };
};

const merged = (all: [RunResult, ...RunResult[]]): RunResult => {
  const [first, ...others] = all;
  if (others.length === 0) return first;
  const judgedFiles = new Map(all.flatMap((r) => (r.overBudget === true ? [] : [...(r.judgedFiles ?? [])])));
  const violations = all.flatMap((r) => r.violations);
  const status = all.some((r) => r.status === "error") ? "error" : all.some((r) => r.status === "killed") ? "killed" : violations.length > 0 ? "fail" : all.some((r) => r.status === "pass") ? "pass" : "not-applicable";
  const { problem: _problem, ...base } = first;
  const problem = all.find((r) => r.status === status)?.problem;
  return { ...base, status, ...(problem === undefined ? {} : { problem }), violations, judgedFiles, ms: all.reduce((n, r) => n + r.ms, 0) };
};

export const mergeResults = (results: RunResult[]): RunResult[] => {
  const groups = new Map<string, [RunResult, ...RunResult[]]>();
  for (const r of results) {
    const seen = groups.get(r.guardrail);
    groups.set(r.guardrail, seen === undefined ? [r] : [seen[0], ...seen.slice(1), r]);
  }
  return [...groups.values()].map(merged);
};

interface BlobInput {
  root: string;
  set: RecordSet;
  gs: Guardrail[];
  blobs: StagedBlob[];
  ctx: RunContext;
}

const judgeBlobs = async ({ root, set, gs, blobs, ctx }: BlobInput): Promise<{ results: RunResult[]; shas: Map<string, string>; bytes: number }> => {
  if (blobs.length === 0) return { results: [], shas: new Map(), bytes: 0 };
  const dir = readSnapshot(canonicalPath(readSnapshot(temporaryDirectory(join(tmpdir(), "warden-blobs-")))));
  const remove = (): void => rmSync(dir, { recursive: true, force: true });
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  const release = (): void => {
    for (const s of signals) process.off(s, onSignal);
  };
  const onSignal = (signal: NodeJS.Signals): void => {
    remove();
    release();
    process.kill(process.pid, signal);
  };
  for (const s of signals) process.on(s, onSignal);
  try {
    const paths = blobs.map((b) => b.path);
    const at = checkoutBlobs(root, paths, dir);
    const shas = new Map<string, string>();
    let bytes = 0;
    for (const path of paths) {
      const content = readSnapshot(fileBytes(join(at, path)));
      shas.set(path, sha256(content));
      bytes += content.length;
    }
    const results = gs.length === 0 ? [] : await runGuardrails(set, gs, paths, { ...ctx, root: at, captureLintSource: true });
    return { results: results.map((result) => ({ files: paths.length, bytes, ...result })), shas, bytes };
  } finally {
    release();
    remove();
  }
};

export interface Executed {
  scope: Scope;
  ran: Cached;
  blobRun: RunResult[];
  blobPaths: string[];
  sparsePaths: string[];
  blobShas: Map<string, string>;
  blobBytes: number;
  shas: Map<string, string>;
  lockSha: string;
  coverageRules: Set<string>;
  beforeCoverage: string | undefined;
  groups: number;
}

export const sizeOf = (files: string[]): { files: number; file?: string } => {
  const [only, ...others] = files;
  return others.length === 0 && only !== undefined ? { files: 1, file: only } : { files: files.length };
};

const groupNote = (live: Live, groups: { n: number }, files: string[]) => (adapter: string, ids: string[]): void => {
  groups.n += 1;
  openStep(live, "rules", { detail: adapter, members: ids, ...sizeOf(files) });
};

const runContext = (s: Ready, onGroup: NonNullable<RunContext["onGroup"]>): RunContext => {
  const { working } = s;
  const locked = working === undefined ? {} : { lockedTscConfig: { generated: working.generated[GENERATED_TSCONFIG], sources: Object.fromEntries(Object.entries(working.sources).filter(([name]) => name.startsWith(TSC_CONFIG_SOURCE))) } };
  return { root: s.root, audit: s.audit, generatedDir: join(s.root, ".warden/generated"), base: s.base, comparisonCommit: s.comparison.commit, mergeBase: s.mergeBase, isolate: true, onGroup, ...locked };
};

const coverageRulesOf = (s: Ready, guardrails: Guardrail[]): Set<string> => {
  const { audit, live, opts } = s;
  if (audit || live.tier !== "boundary" || opts.rule !== undefined || opts.paths !== undefined || s.set.config.learning?.removalRuns === undefined || sparseMode(s.root) !== "off") return new Set<string>();
  return new Set(guardrails.filter((g) => g.scope === "project" && g.implementation.startsWith("fs:")).map((g) => g.id));
};

export const execute = async (s: Ready, plan: Plan, scope: Scope): Promise<Executed> => {
  const { live, project, root, running } = s;
  const shas = new Map(scope.scanned.map((f) => [f, sha256(readSnapshot(fileBytes(join(root, f))))]));
  const groups = { n: 0 };
  const lockSha = sha256(readSnapshot(fileBytes(join(root, LOCK_PATH))));
  const coverageRules = coverageRulesOf(s, plan.guardrails);
  const beforeCoverage = coverageRules.size === 0 ? undefined : cleanHead(root);
  const ctx = runContext(s, groupNote(live, groups, scope.scanned));
  if (s.opts.paths !== undefined) ctx.checkPaths = scope.scanned;
  if (plan.pack !== undefined) ctx.snapshotGlobs = s.set.config.packs.find((configured) => configured.id === plan.pack?.id)?.paths ?? [];
  const ran = await runCached({ set: s.set, gs: plan.guardrails, scanned: scope.scanned, shas, ctx, project, lockSha, warden: running, tier: live.tier });
  const blobs = [...scope.absent, ...scope.inherited];
  const blobPaths = blobs.map((b) => b.path);
  const blobsJudged = await judgeBlobs({ root, set: s.set, gs: scope.blobRules, blobs, ctx: runContext(s, groupNote(live, groups, blobPaths)) });
  for (const [path, sha] of blobsJudged.shas) shas.set(path, sha);
  return { scope, ran, blobRun: blobsJudged.results, blobPaths, sparsePaths: scope.absent.map((b) => b.path), blobShas: blobsJudged.shas, blobBytes: blobsJudged.bytes, shas, lockSha, coverageRules, beforeCoverage, groups: groups.n };
};
