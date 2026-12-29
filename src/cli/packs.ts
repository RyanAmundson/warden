import { directoryItems, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { join } from "node:path";
import { VERDICT_BEHAVIORS, type NamedAdapter, type VerdictBehavior } from "../adapters/metadata.js";
import { skillGenerationAdapter } from "../compiler/skills.js";
import { KIND_LADDER, type Guardrail, type Kind, type Pack, type RunPoint } from "../records/types.js";
import { parseConfig, readBundledPacks, readPack, readText } from "../records/load.js";
import { builtInReviewAdapters } from "../review/adapter.js";
import { describeRule } from "../runner/rule-details.js";
import { builtInAdapters, prefixOf } from "../runner/run.js";
import { packDescriptions } from "./pack-catalog-copy.js";

interface PackRow {
  id: string;
  source: "bundled" | "local";
  practices: number;
  kinds: Partial<Record<Kind, number>>;
  on: boolean;
  paths: string[];
}

const ids = (dir: string): string[] => (readSnapshot(pathExists(dir)) ? readSnapshot(directoryItems(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name) : []);

export async function packCatalog(root: string, wardenRoot: string, source?: string, policyDir = join(root, ".warden")): Promise<{ row: PackRow; pack: Pack }[]> {
  const configFile = join(policyDir, "config.yaml");
  const text = source ?? await readText(configFile);
  const configured = new Map((text === undefined ? [] : parseConfig(configFile, text).packs).filter((p) => p.enabled !== false).map((p) => [p.id, p.paths]));
  const all = [...new Set([...ids(join(wardenRoot, "packs")), ...ids(join(policyDir, "packs"))])];
  const rows: { row: PackRow; pack: Pack }[] = [];
  for (const id of all) {
    const { pack, source } = await readPack(policyDir, wardenRoot, id, configFile);
    const all = pack.practices.flatMap((x) => x.guardrails);
    const kinds = Object.fromEntries(KIND_LADDER.flat().flatMap((k) => (all.some((g) => g.kind === k) ? [[k, all.filter((g) => g.kind === k).length]] : [])));
    rows.push({ pack, row: { id, source, practices: pack.practices.length, kinds, on: configured.has(id), paths: configured.get(id) ?? [] } });
  }
  return rows.sort(({ row: a }, { row: b }) => (a.source === b.source ? a.id.localeCompare(b.id) : a.source === "bundled" ? -1 : 1));
}

const checkAdapters = new Map(builtInAdapters.map(([{ id }, name, type, , behavior]) => [id, { id, name, type, behavior }]));
const reviewBehaviors = new Map(builtInReviewAdapters.map(([{ id }, , , , behavior]) => [id, behavior]));

type Activity = "check" | "review" | "generation";
type CatalogBehavior = VerdictBehavior | "Unclassified";
const checkAdapterId = (rule: Guardrail): string | undefined => rule.kind === "instruction" ? undefined : prefixOf(rule);
const checkBehavior = (adapter: string | undefined): CatalogBehavior =>
  adapter === undefined ? "No verdict" : (checkAdapters.get(adapter)?.behavior ?? "Unclassified");

interface VerdictEntry {
  id: string;
  activity: Activity;
  adapter?: string | undefined;
  behavior: CatalogBehavior;
  description: string;
  runs?: RunPoint[] | undefined;
  when?: string;
}

function verdictEntries(pack: Pack): VerdictEntry[] {
  const checks = pack.practices.flatMap(({ statement, guardrails }) => guardrails.map((rule): VerdictEntry => {
    const adapter = checkAdapterId(rule);
    return {
      id: rule.id, activity: "check", description: statement, adapter, behavior: checkBehavior(adapter),
      runs: adapter === undefined ? undefined : rule.runs,
    };
  }));
  const capabilities = pack.capabilities.flatMap(({ id, kind, purpose, when, review }): VerdictEntry[] => [
    ...(kind === "skill" ? [{
      id, activity: "generation" as const, adapter: skillGenerationAdapter.id,
      behavior: skillGenerationAdapter.verdictBehavior, description: purpose, when,
    }] : []),
    ...(review === undefined ? [] : [{
      id, activity: "review" as const, adapter: review.adapter,
      behavior: reviewBehaviors.get(review.adapter) ?? ("Unclassified" as const), description: purpose, when,
    }]),
  ]);
  return [...checks, ...capabilities];
}

export async function bundledPackCatalog(wardenRoot: string) {
  const bundled = await readBundledPacks(wardenRoot);
  const packs = bundled.map((pack) => {
    const entries = verdictEntries(pack);
    const adaptersFor = (activity: Activity) => [...new Set(entries.flatMap((entry) =>
      entry.activity === activity && entry.adapter !== undefined ? [entry.adapter] : []))].sort();
    const verdictBreakdown = [...VERDICT_BEHAVIORS, "Unclassified" as const].flatMap((behavior) => {
      const members = entries.filter((entry) => entry.behavior === behavior);
      return members.length ? [{ behavior, count: members.length, entries: members }] : [];
    });
    const { name = pack.id, description = "" } = packDescriptions[pack.id] ?? {};
    return {
      id: pack.id, name, description,
      rules: entries.filter(({ activity }) => activity === "check").length,
      adapters: adaptersFor("check"), reviewAdapters: adaptersFor("review"), skillAdapters: adaptersFor("generation"),
      verdictBreakdown,
    };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const describe = (registered: ReadonlyArray<NamedAdapter<{ id: string }>>, key: "adapters" | "reviewAdapters" | "skillAdapters") =>
    registered.map(([{ id }, name, type, description, verdictBehavior]) => ({
      id,
      name,
      type,
      description,
      verdictBehavior,
      packs: packs.filter((pack) => pack[key].includes(id)).map((pack) => pack.id),
    })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return {
    packs,
    adapters: describe(builtInAdapters, "adapters"),
    reviewAdapters: describe(builtInReviewAdapters, "reviewAdapters"),
    skillAdapters: describe([[skillGenerationAdapter, skillGenerationAdapter.name, skillGenerationAdapter.type, skillGenerationAdapter.description, skillGenerationAdapter.verdictBehavior]], "skillAdapters"),
  };
}

export async function bundledRuleCatalog(wardenRoot: string, activatablePack?: string) {
  const packs = await readBundledPacks(wardenRoot);
  return { rules: packs.flatMap(({ id, practices }) => {
    const pack = { id, name: packDescriptions[id]?.name ?? id };
    return practices.flatMap(({ id: practice, statement, paths, guardrails }) =>
      guardrails.map(({ packDir: _packDir, ...rule }) => {
        const adapterId = checkAdapterId(rule);
        const adapter = adapterId === undefined ? undefined : (checkAdapters.get(adapterId) ?? { id: adapterId });
        return {
          ...rule, ...describeRule(id, rule.id, statement), pack, practice, paths, adapter,
          behavior: checkBehavior(adapterId), activationCheck: id === activatablePack && rule.runs.includes("edit"),
        };
      }));
  }) };
}

export async function listPacks(root: string, wardenRoot: string, source?: string): Promise<PackRow[]> {
  return (await packCatalog(root, wardenRoot, source)).map(({ row }) => row);
}

export async function runPacks(root: string, wardenRoot: string, json: boolean): Promise<number> {
  const rows = await listPacks(root, wardenRoot);
  if (json) {
    process.stdout.write(`${JSON.stringify({ packs: rows }, null, 2)}\n`);
    return 0;
  }
  for (const r of rows) {
    process.stdout.write(`${r.id}  ${r.source}  ${r.practices} practices  ${Object.entries(r.kinds).map(([k, n]) => `${k}=${n}`).join(" ")}  ${r.on ? `on  ${r.paths.join(", ")}` : "off"}\n`);
  }
  if (!readSnapshot(pathExists(join(root, ".warden", "config.yaml")))) process.stdout.write("Next action: run warden init\n");
  return 0;
}
