import { pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { join, sep } from "node:path";
import { LOCK_PATH, readLockFile, type LockedGuardrail, PROJECT_SOURCE, type Lock, canonicalJson } from "../compiler/lock.js";
import { RecordError } from "../records/load.js";
import { ruleSplits } from "../records/splits.js";
import { KIND_LADDER, type BenchSettings, type Kind, type RecordSet, kindRank, type Tier } from "../records/types.js";
import { BASELINE_PATH, carryRenames, parseBaseline, readBaseline } from "./baseline.js";
import { showAtCommit } from "./changed.js";
import { renamesAt } from "./changed-diff.js";
import { type BaseRef } from "./changed-git.js";
import type { Tamper } from "./tamper.js";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const messageOf = (cause: unknown): unknown => (isObject(cause) ? cause.message : undefined);

export const parsedOrSkipped = (text: string): unknown[] => {
  try {
    return [JSON.parse(text)];
  } catch {
    return [];
  }
};

export function readBaseLockAt(root: string, comparison: BaseRef, at: string): Lock | undefined {
  const text = showAtCommit(root, at, LOCK_PATH);
  const base = typeof comparison === "string" ? comparison : comparison.name;
  if (text === undefined) return undefined;
  try {
    return readLockFile(LOCK_PATH, text, base);
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause;
    throw new RecordError(
      LOCK_PATH,
      "",
      `at the merge base with ${base} is not valid JSON (${messageOf(cause)}). Next action: run warden compile on ${base} and commit the lock there, merge ${base} into this branch, then run warden check --base ${base} again.`,
    );
  }
}

const benchLoosened = (was: BenchSettings | undefined, now: BenchSettings | undefined): boolean =>
  was !== undefined &&
  (now === undefined || now.linearMax > was.linearMax || now.constantMs > was.constantMs || now.minMarginalMs > was.minMarginalMs || now.maxFiles < was.maxFiles);

const partOf = (parts: string[], i: number): string => {
  const part = parts[i];
  if (part === undefined) throw new Error(`glob part ${i + 1} of "${parts.join("")}" is missing`);
  return part;
};

const globWidens = (now: string, was: string): boolean => {
  const [a, b] = [now.split(/(\{[^{}]*\})/), was.split(/(\{[^{}]*\})/)];
  if (a.length !== b.length) return false;
  const [kept, dropped] = now.startsWith("!") ? [b, a] : [a, b];
  return a.every((part, i) => {
    if (part === b[i]) return true;
    if (i % 2 === 0) return false;
    const members = new Set(partOf(kept, i).slice(1, -1).split(","));
    return partOf(dropped, i).slice(1, -1).split(",").every((m) => members.has(m));
  });
};

export const widens = (now: string, was: string): boolean => {
  const [a, b] = [now.split(" & "), was.split(" & ")];
  if (a.length === 1 && b.length === 2) return b.includes(now);
  return a.length === b.length && a.every((glob, i) => globWidens(glob, partOf(b, i)));
};

const KINDS: readonly Kind[] = KIND_LADDER.flat();
const TIERS: readonly Tier[] = ["edit", "commit", "boundary"];

const oneOf = <T extends string>(value: unknown, options: readonly T[]): value is T => options.some((option) => option === value);

const rankOf = (kind: unknown): number => (oneOf(kind, KINDS) ? kindRank(kind) : -1);

const isTier = (tier: string): tier is Tier => oneOf(tier, TIERS);

const changedFrom = (was: unknown, now: unknown): boolean => was !== undefined && was !== now;

export interface Weakening {
  root: string;
  lock: Lock;
  before: Lock;
}

const strayRaised = (now: Record<Tier, number>, was: Record<Tier, number>, tier: string): boolean => {
  const budget = Object.entries(now).find(([name]) => name === tier)?.[1];
  const previous = Object.entries(was).find(([name]) => name === tier)?.[1];
  return budget !== undefined && previous !== undefined && budget > previous;
};

const raisedTiers = ({ lock, before }: Weakening, tiers: string[]): boolean =>
  tiers.some((tier) => (isTier(tier) ? lock.config.tierBudgetMs[tier] > before.config.tierBudgetMs[tier] : strayRaised(lock.config.tierBudgetMs, before.config.tierBudgetMs, tier)));

export const configLoosened = (w: Weakening, tiers: string[]): boolean =>
  changedFrom(w.before.config.project, w.lock.config.project) ||
  w.lock.config.loopBreakerRepeats > w.before.config.loopBreakerRepeats ||
  (w.lock.config.mode === "audit" && w.before.config.mode !== "audit") ||
  benchLoosened(w.before.config.bench, w.lock.config.bench) ||
  raisedTiers(w, tiers);

interface RuleSets {
  upgrades: Set<string>;
  bundled: Set<string>;
  reviewGates: Set<string>;
  locals: Set<string>;
}

export const ruleSets = (set: RecordSet, wardenRoot: string, before: Lock): RuleSets => {
  const bundledPrinciples = "packs/principles/pack.yaml";
  const principles = before.sources?.[bundledPrinciples] === undefined ? undefined : set.packs.find((pack) => pack.file === join(wardenRoot, bundledPrinciples));
  return {
    upgrades: new Set([...ruleSplits].filter(([, split]) => {
      const source = `packs/${split.pack}/pack.yaml`;
      const practice = set.packs.find((p) => p.file === join(wardenRoot, source))?.practices.find((p) => p.id === split.practice);
      return before.sources?.[source] !== undefined && Object.entries(split.replacements).every(([id, target]) =>
        !(id in before.guardrails) && practice?.guardrails.some((g) => g.id === id && g.implementation === target));
    }).map(([id]) => id)),
    reviewGates: new Set(set.packs.filter(p => p.file === join(wardenRoot, "packs/review/pack.yaml") && before.sources?.["packs/review/pack.yaml"] !== undefined)
      .flatMap(p => p.practices.flatMap(practice => practice.guardrails.map(rule => rule.id))).filter(id => ["review-candidate-tests", "review-regression-witness"].includes(id))),
    bundled: new Set(principles?.practices.flatMap((practice) => practice.guardrails.map((guardrail) => guardrail.id))),
    locals: new Set(set.packs.filter((pack) => !pack.file.startsWith(join(wardenRoot, "packs") + sep)).flatMap((pack) => pack.practices.flatMap((practice) => practice.guardrails.map((guardrail) => guardrail.id)))),
  };
};

interface GuardReview {
  now: LockedGuardrail | undefined;
  was: LockedGuardrail;
  id: string;
  local: boolean;
  bundled: boolean;
  reviewGate: boolean;
}

interface KindChange {
  known: boolean;
  stronger: boolean;
  lintToRuntime: boolean;
}

const kindChange = (now: LockedGuardrail, was: LockedGuardrail): KindChange => {
  const known = was.kind !== undefined;
  if (!known) return { known, stronger: false, lintToRuntime: false };
  return {
    known,
    stronger: was.kind === "instruction" && rankOf(now.kind) < rankOf(was.kind),
    lintToRuntime: was.kind === "lint" && now.kind === "runtime" && now.implementation.startsWith("cmd:"),
  };
};

const weakenedKind = (now: LockedGuardrail, was: LockedGuardrail, id: string, change: KindChange): Tamper[] => {
  if (!change.known || change.lintToRuntime || !(rankOf(now.kind) > rankOf(was.kind))) return [];
  return [{ file: LOCK_PATH, detail: "weakened-kind", guardrail: id, was: was.kind }];
};

interface Expected {
  local: boolean;
  settings: unknown;
  stronger: boolean;
}

const noLongerRuns = (now: LockedGuardrail, was: LockedGuardrail): boolean => !was.runs.every((run) => now.runs.includes(run));

const noLongerCovers = (now: LockedGuardrail, was: LockedGuardrail): boolean => !was.paths.every((path) => now.paths.some((candidate) => widens(candidate, path)));

const lostProjectScope = (now: LockedGuardrail, was: LockedGuardrail): boolean => was.scope === "project" && now.scope !== "project";

const needsChanged = (now: LockedGuardrail, was: LockedGuardrail, local: boolean): boolean =>
  local && ((now.needs !== undefined && canonicalJson(now.needs) !== canonicalJson(was.needs ?? null)) ||
    (now.target !== undefined && canonicalJson(now.target) !== canonicalJson(was.target ?? null)));

const becameBenchmark = (now: LockedGuardrail, was: LockedGuardrail): boolean => was.benchmark === undefined && now.benchmark === "fixed-input";

const preservesOptions = (now: LockedGuardrail, was: LockedGuardrail): boolean => {
  if (canonicalJson(now.options) === canonicalJson(was.options)) return true;
  if (was.implementation !== "eslint:no-restricted-syntax") return false;
  const previous = was.options;
  const current = now.options;
  if (!Array.isArray(previous) || !Array.isArray(current) || current.length <= previous.length) return false;
  return canonicalJson(current.slice(0, previous.length)) === canonicalJson(previous);
};

const differentlyBuilt = (now: LockedGuardrail, was: LockedGuardrail, settings: unknown): boolean =>
  now.implementation !== was.implementation ||
  !preservesOptions(now, was) ||
  canonicalJson(now.settings ?? null) !== canonicalJson(settings);

const weaker = (now: LockedGuardrail, was: LockedGuardrail, expected: Expected): boolean =>
  now.budgetMs > was.budgetMs ||
  noLongerRuns(now, was) ||
  lostProjectScope(now, was) ||
  needsChanged(now, was, expected.local) ||
  becameBenchmark(now, was) ||
  noLongerCovers(now, was) ||
  (!expected.stronger && differentlyBuilt(now, was, expected.settings));

const loosenedGuardrail = (guardrail: string): Tamper[] => [{ file: LOCK_PATH, detail: "loosened", guardrail }];

export const lockLoosened = (): Tamper[] => [{ file: LOCK_PATH, detail: "loosened" }];

function expectedGateSettings(was: LockedGuardrail, now: LockedGuardrail) {
  if (!was.settings && !now.settings) return null;
  const settings = { ...was.settings };
  if (now.settings?.auditRequirements === undefined) delete settings.auditRequirements;
  else settings.auditRequirements = now.settings.auditRequirements;
  return settings;
}

const guardReview = (r: GuardReview): Tamper[] => {
  const { now, was, id } = r;
  if (now === undefined) return loosenedGuardrail(id);
  const change = kindChange(now, was);
  const settings = r.reviewGate ? expectedGateSettings(was, now) : was.settings ?? (r.bundled ? { contractExports: [] } : null);
  const expected: Expected = { local: r.local, settings, stronger: change.stronger };
  return [...weakenedKind(now, was, id, change), ...(weaker(now, was, expected) ? loosenedGuardrail(id) : [])];
};

const preservesRule = (now: LockedGuardrail | undefined, was: LockedGuardrail, target: string): boolean => {
  if (!now || now.implementation !== target || now.budgetMs > was.budgetMs) return false;
  const { needs, ...current } = now;
  const { needs: previous, ...original } = was;
  const allowed = new Set((previous ?? []).map((need) => canonicalJson(need)));
  return (needs ?? []).every((need) => allowed.has(canonicalJson(need))) &&
    canonicalJson({ ...current, implementation: was.implementation, version: was.version, budgetMs: was.budgetMs }) === canonicalJson(original);
};

const replacedRule = ({ lock }: Weakening, rules: RuleSets, id: string, was: LockedGuardrail): boolean => {
  const split = ruleSplits.get(id);
  return rules.upgrades.has(id) && lock.guardrails[id] === undefined && split?.previous === was.implementation &&
    Object.entries(split.replacements).every(([child, target]) => preservesRule(lock.guardrails[child], was, target));
};

export const guardrailTampering = (w: Weakening, rules: RuleSets): Tamper[] =>
  Object.entries(w.before.guardrails).flatMap(([id, was]) =>
    replacedRule(w, rules, id, was) ? [] : guardReview({ now: w.lock.guardrails[id], was, id, local: rules.locals.has(id), bundled: rules.bundled.has(id), reviewGate: rules.reviewGates.has(id) }));

const editedSource = (key: string, { before, lock }: Weakening): boolean =>
  ((/^\.warden\/packs\/[^/]+\/./.test(key) && !key.endsWith("/pack.yaml")) || key.startsWith(PROJECT_SOURCE)) && before.sources[key] !== lock.sources[key];

export const loosenedBySources = (w: Weakening): Tamper[] => {
  const edited = Object.keys(w.before.sources ?? {}).filter((key) => editedSource(key, w));
  return edited.length === 0 ? [] : lockLoosened();
};

export const loosenedBaselines = async (w: Weakening, at: string): Promise<Tamper[]> => {
  const renames = await renamesAt(w.root, at);
  const baseBaseline = carryRenames(parseBaseline(showAtCommit(w.root, at, BASELINE_PATH) ?? "{}"), renames);
  const found: Tamper[] = [];
  for (const [id, entries] of Object.entries(carryRenames(readBaseline(w.root), renames))) {
    if (id in w.lock.guardrails && !(id in w.before.guardrails)) continue;
    for (const [file, n] of Object.entries(entries)) {
      if (!readSnapshot(pathExists(join(w.root, file)))) continue;
      if (n > (baseBaseline[id]?.[file] ?? 0)) found.push({ file: BASELINE_PATH, detail: "loosened", guardrail: id });
    }
  }
  return found;
};

const movedSources = ({ before, lock }: Weakening): string[] =>
  Object.keys({ ...before.sources, ...lock.sources }).filter((key) =>
    (key.startsWith(".warden/") || (key.startsWith(PROJECT_SOURCE) && key in (before.sources ?? {}))) && before.sources?.[key] !== lock.sources[key]);

export const withSources = (found: Tamper[], w: Weakening): Tamper[] => {
  const sources = movedSources(w);
  return sources.length === 0 ? found : found.map((t) => (t.file === LOCK_PATH && t.detail === "loosened" ? { ...t, sources } : t));
};
