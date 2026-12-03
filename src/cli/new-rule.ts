import type { Command } from "commander";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse, parseDocument } from "yaml";
import { findWardenRoot, isFields, parsePack, readText } from "../records/load.js";
import { adapters } from "../runner/run.js";
import { root } from "./command-context.js";
import { editPack } from "./edit-pack.js";
import { packDestination } from "./new-pack.js";
import { packCatalog } from "./packs.js";

interface Options {
  pack: string;
  practice?: string;
  statement?: string;
  kind: string;
  runs: string[];
  budgetMs: string;
  implementation: string;
  examples: string;
  bundled?: boolean;
}

async function guardrail(id: string, options: Options) {
  const path = resolve(options.examples);
  const source = await readText(path);
  if (source === undefined) throw new Error(`Missing example file ${path}.`);
  const examples: unknown = parse(source);
  if (!isFields(examples) || Object.keys(examples).some((k) => k !== "mustPass" && k !== "mustFail")) {
    throw new Error("Supply mustPass and mustFail in the examples file.");
  }
  return { id, kind: options.kind, runs: options.runs, budgetMs: Number(options.budgetMs), version: 1,
    implementation: options.implementation, mustPass: examples.mustPass, mustFail: examples.mustFail };
}

type Rule = Awaited<ReturnType<typeof guardrail>>;

function amended(original: string, file: string, options: Options, rule: Rule): string {
  const before = parsePack(options.pack, file, original);
  const doc = parseDocument(original);
  const id = options.practice ?? `${rule.id}-practice`;
  const index = before.practices.findIndex((p) => p.id === id);
  const expected = JSON.parse(JSON.stringify(before));
  if (index === -1) {
    if (!options.statement) throw new Error(`Supply --statement to create Practice ${id}.`);
    const practice = { id, statement: options.statement, terms: [], paths: [], conflictsWith: [], guardrails: [rule] };
    doc.addIn(["practices"], practice);
    expected.practices.push(practice);
  } else {
    if (options.statement !== undefined && options.statement !== before.practices[index]?.statement) throw new Error(`Practice ${id} already has a different statement.`);
    doc.addIn(["practices", index, "guardrails"], rule);
    expected.practices[index].guardrails.push(rule);
  }
  const output = doc.toString();
  parsePack(options.pack, file, output);
  if (!isDeepStrictEqual(parse(output), expected)) throw new Error("The edit would also change a YAML alias. Give the Practice its own sequence and retry.");
  return output;
}

async function createRule(id: string, options: Options): Promise<void> {
  const project = root();
  const { folder, source } = await packDestination(project, findWardenRoot(), options.bundled === true);
  const rule = await guardrail(id, options);
  const file = await editPack(project, folder, options.pack, async (original, file) => {
    const catalog = await packCatalog(project, source);
    const practices = catalog.filter(({ row }) => row.on || row.id === options.pack).flatMap(({ pack }) => pack.practices);
    if (practices.some((p) => p.guardrails.some((g) => g.id === id))) throw new Error(`Guardrail ${id} already exists.`);
    const owner = options.practice ?? `${id}-practice`;
    if (practices.some((p) => p.id === owner && p.pack !== options.pack)) throw new Error(`Practice ${owner} belongs to another pack.`);
    if (rule.kind !== "instruction" && !adapters.has(rule.implementation.split(":", 1)[0] ?? "")) throw new Error(`Unknown adapter in ${rule.implementation}.`);
    return amended(original, file, options, rule);
  });
  process.stdout.write(`${id}\t${file}\n`);
}

export function newRuleCommand(parent: Command): void {
  parent.command("rule <id>").description("add a Guardrail and its examples to a pack")
    .requiredOption("--pack <id>", "pack that owns the rule")
    .requiredOption("--implementation <implementation>", "adapter and check name, or instruction text")
    .requiredOption("--examples <file>", "YAML file containing mustPass and mustFail source text or file maps")
    .option("--practice <id>", "owning Practice (default: <rule-id>-practice)")
    .option("--statement <text>", "policy statement, required for a new Practice")
    .option("--kind <kind>", "Guardrail kind", "lint")
    .option("--runs <tiers...>", "tiers that run the Guardrail", ["edit"])
    .option("--budget-ms <ms>", "time budget in milliseconds", "5000")
    .option("--bundled", "edit the bundled pack in the Warden source checkout")
    .action(createRule);
}
