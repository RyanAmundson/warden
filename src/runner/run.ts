import { firstValueFrom } from "rxjs";
import { monotonicTime } from "./sources/clock.js";
import type { NamedAdapter } from "../adapters/metadata.js";
import { cmdAdapter } from "../adapters/cmd.js";
import { eslintAdapter } from "../adapters/eslint.js";
import { fsAdapter, graphAdapter, moduleAdapter } from "../adapters/tree.js";
import { tscAdapter } from "../adapters/tsc.js";
import { createShellAdapter, createSystemOneAdapter, createToolRegistrationAdapter } from "./check-adapters.js";
import { type Adapter, PARSE_ERROR, type RunContext, type RunResult } from "../adapters/types.js";
import { RecordError } from "../records/load.js";
import { declaredUnits } from "../records/units.js";
import type { Guardrail, RecordSet } from "../records/types.js";
import type { Finding } from "../compiler/consistency.js";

export const builtInAdapters: ReadonlyArray<NamedAdapter<Adapter>> = [
  [eslintAdapter, "ESLint", "Linter", "Selects an ESLint rule and options, lints matching source files, and reports violations.", "Deterministic"],
  [tscAdapter, "TypeScript Compiler", "Type checker", "Runs TypeScript type checking and reports diagnostics associated with the rule.", "Deterministic"],
  [cmdAdapter, "Command Runner", "Command runner", "Runs a declared command, such as a test or model checker, and turns its result into a finding or pass.", "Depends on the check"],
  [fsAdapter, "File System and Source Inspection", "Static analyzer", "Passes file paths and contents to a pack check for layout, documents, declarations, or source patterns.", "Deterministic"],
  [graphAdapter, "Import Dependency Analysis", "Static analyzer", "Builds the import graph and passes it to pack checks for relationships such as cycles, shared dependencies, and unused exports.", "Deterministic"],
  [moduleAdapter, "Module Loading and Contract Checks", "Runtime checker", "Loads project modules and passes their exported values to pack checks for declarations and contract conformance.", "Depends on the check"],
  [createSystemOneAdapter(), "Jev and Laya Model Judgment", "Model evaluator", "Sends a question and selected inputs to a pinned Jev or Laya model through System One. Rule thresholds determine the verdict.", "Judgment-based"],
  [createShellAdapter(), "Agent Command Inspection", "Static analyzer", "Parses the shell command an agent is about to run and reports the ones a rule describes. It never runs or changes the command.", "Deterministic"],
  [createToolRegistrationAdapter(), "Script and CLI Registration Check", "Static analyzer", "Compares npm scripts, bin entries, and standalone launchers with the base commit and reports new commands without a tool Capability.", "Deterministic"],
];

export const adapters = new Map(builtInAdapters.map(([adapter]) => [adapter.id, adapter]));

export const prefixOf = (g: Guardrail): string => g.implementation.slice(0, g.implementation.indexOf(":"));

export const unknownAdapters = (set: RecordSet): (Finding & { file: string })[] => {
  const known = [...adapters.keys()];
  return set.packs.flatMap((pack) =>
    pack.practices
      .flatMap((x) => x.guardrails)
      .filter((g) => g.kind !== "instruction" && !adapters.has(prefixOf(g)))
      .map((g) => ({
        code: "unknown-adapter",
        record: g.id,
        file: pack.file,
        message: `Guardrail ${g.id} names adapter "${prefixOf(g)}", which is not registered; the known adapters are ${known.join(", ")}. Next action: set implementation to one of ${known.map((k) => `${k}:<...>`).join(", ")} in ${pack.file}, then run warden compile.`,
      })),
  );
};

export const wholeTree = (g: Guardrail): boolean => adapters.get(prefixOf(g))?.wholeTree === true;

export const refuseUnknownAdapters = (set: RecordSet): void => {
  const [unknown] = unknownAdapters(set);
  if (unknown !== undefined) throw new RecordError(unknown.file, `/guardrails/${unknown.record}/implementation`, unknown.message);
};

const problemOf = (cause: unknown): string => {
  const message = cause instanceof RecordError ? `${cause.file} ${cause.pointer}: ${cause.message}`.trimStart() : cause instanceof Error ? cause.message : String(cause);
  return message.includes("Next action: ") ? message : `${message.replace(/\.$/, "")}. Next action: fix what stopped the rule, then run the check again.`;
};

const runIsolated = async (adapter: Adapter, group: Guardrail[], files: string[], ctx: RunContext): Promise<RunResult[]> => {
  if (adapter.independentRules === true && group.length > 1) return (await Promise.all(group.map((g) => runIsolated(adapter, [g], files, ctx)))).flat();
  const start = await firstValueFrom(monotonicTime());
  try {
    return await adapter.run(group, files, ctx);
  } catch (cause) {
    ctx.signal?.throwIfAborted();
    const [only] = group;
    if (group.length === 1 && only !== undefined) {
      return [{ guardrail: only.id, status: "error", violations: [], ms: await firstValueFrom(monotonicTime()) - start, problem: problemOf(cause) }];
    }
    const results: RunResult[] = [];
    for (const g of group) results.push(...await runIsolated(adapter, [g], files, ctx));
    const parse = results.filter((r) => r.guardrail === PARSE_ERROR);
    return [...results.filter((r) => r.guardrail !== PARSE_ERROR), ...parse.slice(0, 1)];
  }
};

function contextFor(set: RecordSet, gs: Guardrail[], ctx: RunContext): RunContext {
  const packOf = new Map(set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.map((g) => [g, p.id] as const))));
  const settingsOf = (g: Guardrail): Record<string, unknown> | undefined => set.config.packs.find((p) => p.id === packOf.get(g))?.settings;
  const units = gs.some((g) => g.scope === "project") ? declaredUnits(set) : undefined;
  const unitStructure = units === undefined ? undefined : {
    units,
    ignoreCase: set.unitIgnoreCase === true,
    termDefinitions: set.packs.flatMap((pack) => pack.terms.map(({ id, definition }) => ({ id, definition }))),
  };
  ctx = { ...ctx, selectedGuardrails: gs, settingsOf, ...(unitStructure === undefined ? {} : { unitStructure }) };
  if (gs.some((g) => prefixOf(g) === "tool")) {
    ctx.toolCommands ??= set.packs.flatMap((pack) => pack.capabilities.filter((c) => c.kind === "tool").flatMap((c) => c.commands));
  }
  return ctx;
}

const budgetedMs = (r: RunResult): number => r.review === undefined ? r.ms : r.review.scopes.filter((scope) => scope.phase.startsWith(r.guardrail === "review-candidate-tests" ? "candidate-" : "base-")).reduce((longest, scope) => Math.max(longest, scope.ms), 0);

const exceedsBudget = (r: RunResult, g: Guardrail | undefined, budget: number | undefined, ctx: RunContext): boolean =>
  ctx.unbudgeted !== true && r.status !== "killed" && r.status !== "error" && g !== undefined && budget !== undefined && budgetedMs(r) > budget;

function withBudgets(results: RunResult[], group: Guardrail[], ctx: RunContext): RunResult[] {
  const out: RunResult[] = [];
  const passBudget = group.reduce((n, x) => n + x.budgetMs, 0);
  const found = results.find((r) => r.shared !== undefined)?.shared;
  const shared = found === undefined ? undefined : { ...found, budgetMs: passBudget };
  for (const r of results) {
    const g = group.find((x) => x.id === r.guardrail);
    const budget = shared === undefined ? g?.budgetMs : passBudget;
    out.push({ ...r, ...(shared === undefined ? {} : { shared }), overBudget: exceedsBudget(r, g, budget, ctx) });
  }
  return out;
}

export async function runGuardrails(set: RecordSet, gs: Guardrail[], files: string[], ctx: RunContext): Promise<RunResult[]> {
  const known = new Set(set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails)));
  const stray = gs.find((g) => !known.has(g));
  if (stray !== undefined) throw new Error(`runGuardrails got Guardrail ${stray.id}, which is not in the record set`);
  refuseUnknownAdapters(set);
  ctx = contextFor(set, gs, ctx);
  const groups = new Map<string, Guardrail[]>();
  for (const g of gs) groups.set(prefixOf(g), [...(groups.get(prefixOf(g)) ?? []), g]);
  const out: RunResult[] = [];
  for (const [prefix, group] of groups) {
    ctx.onGroup?.(prefix, group.map((g) => g.id));
    const adapter = adapters.get(prefix);
    if (adapter === undefined) throw new Error(`Adapter ${prefix} is not registered`);
    const results = ctx.isolate === true ? await runIsolated(adapter, group, files, ctx) : await adapter.run(group, files, ctx);
    out.push(...withBudgets(results, group, ctx));
  }
  return out;
}
