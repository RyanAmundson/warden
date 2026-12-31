import { cpuShareSince, monotonicTime, threadCpuTime, workTime } from "../runner/sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileText } from "../io/sources/file-contents.js";
import { readFileText } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import type { ESLint, Linter } from "eslint";
import { sha256 } from "../compiler/lock.js";
import { RecordError } from "../records/load.js";
import { pathGroups } from "../records/paths.js";
import type { Guardrail, Practice, RecordSet } from "../records/types.js";
import { BOM, NO_COMMENTS, NO_SUPPRESSIONS, doThisFor, rewrite, shippedDoThis } from "./eslint-hints.js";
import { isProbe, probeId, targetPlugin } from "./eslint-target.js";
import { packEntry, targetOf } from "./pack-code.js";
import { inSandbox } from "./sandbox.js";
import { checkedTarget, type Adapter, PARSE_ERROR, type RunContext, type RunResult, type Violation } from "./types.js";

const RULES_PATH = ".warden/generated/eslint.rules.json";

export const BATCH_FILES = 500;

const isPluginRule = (rule: string): boolean => rule.includes("/");

const ruleId = (g: Guardrail): string => (isPluginRule(targetOf(g)) ? targetOf(g) : `${g.id}/${targetOf(g)}`);

const ruleValue = (options: unknown): unknown =>
  options === undefined ? "error" : Array.isArray(options) ? ["error", ...options] : ["error", options];

const owner = (g: Guardrail, set: RecordSet): { practice?: Practice; paths: (string | string[])[]; settings?: Record<string, unknown>; file?: string } => {
  for (const pack of set.packs) {
    for (const practice of pack.practices) {
      if (!practice.guardrails.some((x) => x.id === g.id)) continue;
      const entry = set.config.packs.find((p) => p.id === pack.id);
      const paths = pathGroups(practice.paths, entry ? entry.paths : []).map((grp) => (grp.length === 1 ? (grp[0] ?? "") : grp));
      return { practice, paths, file: pack.file, ...(entry?.settings === undefined ? {} : { settings: entry.settings }) };
    }
  }
  return { paths: [] };
};

const pluginValue = (g: Guardrail, practice: Practice | undefined, settings: Record<string, unknown> | undefined): unknown => {
  if (practice === undefined) throw new Error(`guardrail ${g.id} uses a plugin rule but belongs to no practice`);
  const extra = typeof g.options === "object" && g.options !== null && !Array.isArray(g.options) ? g.options : {};
  return ["error", { practice: practice.id, statement: practice.statement, ...(settings === undefined ? {} : { settings }), ...extra }];
};

const emit = (gs: Guardrail[], set: RecordSet): Record<string, string> => {
  const users = new Map<string, string>();
  for (const g of gs) {
    const other = users.get(ruleId(g));
    if (other !== undefined) {
      const file = owner(g, set).file ?? "";
      throw new RecordError(file, `/guardrails/${g.id}/implementation`, `ESLint rule ${ruleId(g)} is already the implementation of Guardrail ${other}, and a plugin rule carries one Practice. Next action: remove Guardrail ${g.id} from ${file}, then run warden compile.`);
    }
    users.set(ruleId(g), g.id);
    if (!isPluginRule(targetOf(g)) && (g.id === "warden" || set.packs.some((p) => p.id === g.id))) {
      const file = owner(g, set).file ?? "";
      throw new RecordError(file, `/guardrails/${g.id}/id`, `Guardrail id ${g.id} is also the ESLint namespace of a pack's rules. Next action: rename Guardrail ${g.id} in ${file}, then run warden compile.`);
    }
  }
  const entries = gs.map((g) => {
    const { practice, paths, settings } = owner(g, set);
    const value = isPluginRule(targetOf(g)) ? pluginValue(g, practice, settings) : ruleValue(g.options);
    return { files: paths, rules: { [ruleId(g)]: value } };
  });
  return { [RULES_PATH]: `${JSON.stringify({ entries }, null, 2)}\n` };
};

const shippedRule = (g: Guardrail): boolean => isPluginRule(targetOf(g)) && !targetOf(g).startsWith("warden/");

interface Linted {
  results: ESLint.LintResult[];
  ms: number;
  inputShas?: ReadonlyMap<string, string> | undefined;
  cpuShares?: ReadonlyMap<string, number> | undefined;
}

interface MadeLinter {
  eslint: ESLint;
  inputShas: Map<string, string>;
  cpuShares: Map<string, number>;
}

interface SandboxLint {
  results: (ESLint.LintResult & { cpuShare: number })[];
  cpuMs: number;
}

const evidenceProcessor = (root: string): Omit<MadeLinter, "eslint"> & { processor: Linter.Processor } => {
  const inputShas = new Map<string, string>();
  const cpuShares = new Map<string, number>();
  let at = { wall: 0, cpu: 0 };
  const processor: Linter.Processor = {
    meta: { name: "warden-input-evidence" },
    supportsAutofix: true,
    preprocess(source, filename) {
      inputShas.set(relative(root, filename), sha256(source));
      at = { wall: readSnapshot(monotonicTime()), cpu: readSnapshot(threadCpuTime()) };
      return [source];
    },
    postprocess(messages, filename) {
      cpuShares.set(filename, readSnapshot(cpuShareSince(at)));
      return messages.flat();
    },
  };
  return { processor, inputShas, cpuShares };
};

const makeLinter = async (gs: Guardrail[], entries: Linter.Config[], ctx: RunContext): Promise<MadeLinter> => {
  const [{ ESLint: Linting }, { default: tseslint }, { plugin }, { builtinRules }] = await Promise.all([import("eslint"), import("typescript-eslint"), import("../../eslint-plugin/index.js"), import("eslint/use-at-your-own-risk")]);
  const require = createRequire(import.meta.url);
  const espree: { parse(source: string, options: Linter.ParserOptions): unknown } = createRequire(require.resolve("eslint/package.json"))("espree");
  const workflowParser: Linter.Parser = {
    parse(source: string, options: Linter.ParserOptions) {
      return espree.parse(source, { ...options, ecmaFeatures: { ...options.ecmaFeatures, globalReturn: true } });
    },
  };
  const plugins: Record<string, ESLint.Plugin> = { warden: plugin, ...targetPlugin(entries) };
  for (const g of gs) {
    const target = targetOf(g);
    if (isPluginRule(target)) continue;
    const core = builtinRules.get(target);
    if (core === undefined) {
      const file = g.packDir === undefined ? "pack.yaml" : join(g.packDir, "pack.yaml");
      throw new RecordError(file, `/guardrails/${g.id}/implementation`, `ESLint has no core rule ${target}. Next action: set implementation of Guardrail ${g.id} to an ESLint core rule in ${file}, then run warden compile.`);
    }
    plugins[g.id] = { rules: { [target]: core } };
  }
  const { processor, inputShas, cpuShares } = evidenceProcessor(ctx.root);
  const eslint = new Linting({
    cwd: ctx.root,
    overrideConfigFile: true,
    overrideConfig: [
      { plugins },
      { files: ["**/*.{ts,tsx,mts,cts}"], languageOptions: { parser: tseslint.parser } },
      { files: [".claude/workflows/**/*.mjs"], languageOptions: { parser: workflowParser } },
      { linterOptions: { noInlineConfig: true } },
      { ignores: ["!**/node_modules/"] },
      ...entries,
      ...(ctx.captureLintSource === true || ctx.cpuTime === true ? [{ processor }] : []),
    ],
    allowInlineConfig: false,
    warnIgnored: false,
    stats: true,
  });
  return { eslint, inputShas, cpuShares };
};

const benchmarkLinters = new WeakMap<object, MadeLinter>();

const lintInProcess = async (gs: Guardrail[], entries: Linter.Config[], files: string[], ctx: RunContext): Promise<Linted> => {
  const scope = ctx.captureLintSource === true ? undefined : ctx.eslintBenchmarkScope;
  const made = (scope === undefined ? undefined : benchmarkLinters.get(scope)) ?? await makeLinter(gs, entries, ctx);
  if (scope !== undefined) benchmarkLinters.set(scope, made);
  const { eslint, inputShas, cpuShares } = made;
  const results: ESLint.LintResult[] = [];
  let ms = 0;
  for (let i = 0; i < files.length; i += BATCH_FILES) {
    const start = readSnapshot(workTime(ctx.cpuTime));
    results.push(...(await eslint.lintFiles(files.slice(i, i + BATCH_FILES))));
    ms += readSnapshot(workTime(ctx.cpuTime)) - start;
  }
  return { results, ms, ...(ctx.cpuTime === true ? { cpuShares } : {}), ...(ctx.captureLintSource === true ? { inputShas } : {}) };
};

const lintInSandbox = async (gs: Guardrail[], entries: Linter.Config[], files: string[], ctx: RunContext): Promise<Linted> => {
  const codes = await Promise.all(gs.map((g) => packEntry(g, "eslint")));
  const texts = Object.fromEntries(files.map((file) => [file, readSnapshot(fileText(join(ctx.root, file), "utf8"))]));
  const unread = (file: string): string => {
    throw new Error(`pack ESLint rules read no files, but one asked for ${file}`);
  };
  const byPack = new Map<string, typeof codes>();
  for (const c of codes) byPack.set(c.packDir, [...(byPack.get(c.packDir) ?? []), c]);
  const start = readSnapshot(workTime(ctx.cpuTime));
  let childMs = 0;
  const results: SandboxLint["results"] = [];
  for (const pack of byPack.values()) {
    const first = pack[0];
    if (first === undefined) continue;
    const ids = new Set(pack.map((c) => `${c.namespace}/${c.name}`));
    const config = entries.filter((e) => Object.keys(e.rules ?? {}).filter((id) => !isProbe(id)).every((r) => ids.has(r)));
    const linted = await inSandbox<SandboxLint>(first, { kind: "eslint", root: ctx.root, entries: pack, config, texts }, unread, { signal: ctx.signal });
    results.push(...linted.results);
    childMs += linted.cpuMs;
  }
  const ms = readSnapshot(workTime(ctx.cpuTime)) - start + (ctx.cpuTime === true ? childMs : 0);
  const cpuShares = ctx.cpuTime === true ? new Map(results.map((r) => [r.filePath, r.cpuShare])) : undefined;
  const inputShas = ctx.captureLintSource === true ? new Map(Object.entries(texts).map(([file, source]) => [file, sha256(source)])) : undefined;
  return { results, ms, ...(cpuShares === undefined ? {} : { cpuShares }), ...(inputShas === undefined ? {} : { inputShas }) };
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isSeverity = (value: unknown): value is Linter.Severity => value === "error" || value === "warn" || value === "off" || value === 0 || value === 1 || value === 2;

const isRuleValue = (value: unknown): value is Linter.RuleEntry => isSeverity(value) || (Array.isArray(value) && isSeverity(value[0]));

const isConfig = (value: unknown): value is Linter.Config => isRecord(value) && (value.rules === undefined || isRecord(value.rules)) && Object.values(value.rules ?? {}).every(isRuleValue);

const rulesOf = async (ctx: RunContext): Promise<Linter.Config[]> => {
  const parsed: unknown = JSON.parse(await firstValueFrom(readFileText(join(ctx.generatedDir, "eslint.rules.json"), "utf8")));
  const entries = isRecord(parsed) ? parsed.entries : undefined;
  if (!Array.isArray(entries) || !entries.every(isConfig)) throw new RecordError(RULES_PATH, "", "is not a rule file Warden compiled. Next action: run warden compile.");
  return entries;
};

const entriesFor = (all: Linter.Config[], subset: Guardrail[]): Linter.Config[] => {
  const owned = new Set(subset.map(ruleId));
  return all.filter((e) => Object.keys(e.rules ?? {}).every((r) => owned.has(r))).map((entry) => {
    const probes = subset.flatMap((g) => g.target && Object.hasOwn(entry.rules ?? {}, ruleId(g))
      ? [[probeId(g.id), ["error", g.target.selector]]] : []);
    return { ...entry, rules: { ...entry.rules, ...Object.fromEntries(probes) } };
  });
};

interface Bucket {
  guardrail: string;
  violations: Violation[];
}

interface Tally {
  targeted: Set<string>;
  eligible: Set<string>;
  namespaces: Set<string>;
  byRule: Map<string, Bucket>;
  parseErrors: Violation[];
  ruleMs: Map<string, number>;
  judgedFiles: Map<string, Map<string, string>>;
}

interface Timed {
  result: ESLint.LintResult;
  cpuShare: number;
}

interface Lined {
  result: ESLint.LintResult;
  file: string;
  source: string;
}

const tallyOf = (gs: Guardrail[], shipped: Guardrail[]): Tally => ({
  targeted: new Set(gs.filter((g) => g.target).map(ruleId)),
  eligible: new Set(),
  namespaces: new Set(shipped.map((g) => targetOf(g).split("/", 1)[0] ?? "")),
  byRule: new Map(gs.map((g): [string, Bucket] => [ruleId(g), { guardrail: g.id, violations: [] }])),
  parseErrors: [],
  ruleMs: new Map(),
  judgedFiles: new Map(),
});

const shaOf = (result: ESLint.LintResult, inputShas: Linted["inputShas"], file: string): string | undefined =>
  result.messages.some((m) => m.fatal === true) ? undefined : inputShas?.get(file);

function eligibleFile(tally: Tally, result: ESLint.LintResult & { activeRules?: string[] }, id: string): boolean {
  const bucket = tally.byRule.get(id);
  if (result.activeRules && !result.activeRules.includes(id)) return false;
  if (!bucket || result.messages.some((m) => m.fatal)) return false;
  return !tally.targeted.has(id) || result.messages.some((m) => m.ruleId === probeId(bucket.guardrail) || m.ruleId === id);
}

const judge = (tally: Tally, { result, cpuShare }: Timed, file: string, sha: string | undefined): void => {
  for (const pass of result.stats?.times.passes ?? []) {
    for (const [id, t] of Object.entries(pass.rules ?? {})) {
      tally.ruleMs.set(id, (tally.ruleMs.get(id) ?? 0) + t.total * cpuShare);
      if (!eligibleFile(tally, result, id)) continue;
      tally.eligible.add(id);
      if (sha === undefined) continue;
      const judged = tally.judgedFiles.get(id) ?? new Map<string, string>();
      judged.set(file, sha);
      tally.judgedFiles.set(id, judged);
    }
  }
};

const rememberParseError = (parseErrors: Violation[], file: string, m: Linter.LintMessage): void => {
  const parsed: Violation = { guardrail: PARSE_ERROR, file, line: m.line, message: m.message };
  if (!parseErrors.some((p) => p.file === parsed.file && p.line === parsed.line)) parseErrors.push(parsed);
};

const addViolation = (tally: Tally, lined: Lined, m: Linter.LintMessage): void => {
  const id = m.ruleId ?? undefined;
  const bucket = id === undefined ? undefined : tally.byRule.get(id);
  if (id === undefined || bucket === undefined) throw new Error(`eslint reported ${id ?? "a fatal error"} in ${lined.result.filePath}: ${m.message}`);
  bucket.violations.push({
    guardrail: bucket.guardrail,
    file: lined.file,
    line: m.line,
    endLine: m.endLine ?? m.line,
    message: m.message,
    ...doThisFor(rewrite(lined.source, m, id) ?? shippedDoThis(tally.namespaces, id, m.message)),
  });
};

const collect = (tally: Tally, ctx: RunContext, timed: Timed, inputShas: Linted["inputShas"]): void => {
  const { result } = timed;
  const file = relative(ctx.root, result.filePath);
  judge(tally, timed, file, shaOf(result, inputShas, file));
  if (result.messages.length > 0 && result.source === undefined) throw new Error(`eslint returned messages for ${result.filePath} without its source`);
  const lined: Lined = { result, file, source: (result.source ?? "").replace(BOM, "") };
  const suppressed = new Set(result.messages.filter((m) => m.ruleId === NO_SUPPRESSIONS).map((m) => `${m.line}:${m.column}`));
  for (const m of result.messages) {
    if (isProbe(m.ruleId)) continue;
    if (m.ruleId === NO_COMMENTS && suppressed.has(`${m.line}:${m.column}`)) continue;
    if (m.ruleId === null && m.fatal === true) rememberParseError(tally.parseErrors, file, m);
    else addViolation(tally, lined, m);
  }
};

const run = async (gs: Guardrail[], files: string[], ctx: RunContext): Promise<RunResult[]> => {
  const all = await rulesOf(ctx);
  const local = gs.filter((g) => !shippedRule(g));
  const shipped = gs.filter(shippedRule);
  const localRun = local.length === 0 ? undefined : await lintInProcess(local, entriesFor(all, local), files, ctx);
  const shippedRun = shipped.length === 0 ? undefined : await lintInSandbox(shipped, entriesFor(all, shipped), files, ctx);
  const runs = [localRun, shippedRun].filter((r) => r !== undefined);
  const results = runs.flatMap(({ results, inputShas, cpuShares }) => results.map((result) => ({ result, inputShas, cpuShare: cpuShares?.get(result.filePath) ?? 1 })));
  const ms = runs.reduce((sum, r) => sum + r.ms, 0);
  const tally = tallyOf(gs, shipped);
  for (const { inputShas, ...timed } of results) collect(tally, ctx, timed, inputShas);
  const shared = { id: "eslint", guardrails: gs.length, members: gs.map((g) => g.id) };
  const out = gs.map((g): RunResult => {
    const id = ruleId(g);
    const violations = tally.byRule.get(id)?.violations ?? [];
    const judged = tally.judgedFiles.get(id);
    const inputShas = (shippedRule(g) ? shippedRun : localRun)?.inputShas;
    const verdict = checkedTarget(violations, tally.eligible.has(id), g.target?.description ?? "No parsed file matched the rule scope.");
    return { guardrail: g.id, ...verdict, violations, ms, shared, ruleMs: tally.ruleMs.get(id) ?? 0, ...(inputShas === undefined ? {} : { inputShas }), ...(judged === undefined ? {} : { judgedFiles: judged }) };
  });
  return tally.parseErrors.length > 0 ? [...out, { guardrail: PARSE_ERROR, status: "fail", violations: tally.parseErrors, ms, shared }] : out;
};

export const eslintAdapter: Adapter = { id: "eslint", emit, run };
