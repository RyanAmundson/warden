import { directoryItems, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { join } from "node:path";
import { VERDICT_BEHAVIORS } from "../adapters/metadata.js";
import { skillGenerationAdapter } from "../compiler/skills.js";
import { KIND_LADDER } from "../records/types.js";
import { parseConfig, readBundledPacks, readPack, readText } from "../records/load.js";
import { builtInReviewAdapters } from "../review/adapter.js";
import { describeRule } from "../runner/rule-details.js";
import { builtInAdapters, prefixOf } from "../runner/run.js";
import { packDescriptions } from "./pack-catalog-copy.js";
const ids = (dir) => (readSnapshot(pathExists(dir)) ? readSnapshot(directoryItems(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name) : []);
export async function packCatalog(root, wardenRoot, source, policyDir = join(root, ".warden")) {
    const configFile = join(policyDir, "config.yaml");
    const text = source ?? await readText(configFile);
    const configured = new Map((text === undefined ? [] : parseConfig(configFile, text).packs).filter((p) => p.enabled !== false).map((p) => [p.id, p.paths]));
    const all = [...new Set([...ids(join(wardenRoot, "packs")), ...ids(join(policyDir, "packs"))])];
    const rows = [];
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
const checkAdapterId = (rule) => rule.kind === "instruction" ? undefined : prefixOf(rule);
const checkBehavior = (adapter) => adapter === undefined ? "No verdict" : (checkAdapters.get(adapter)?.behavior ?? "Unclassified");
function verdictEntries(pack) {
    const checks = pack.practices.flatMap(({ statement, guardrails }) => guardrails.map((rule) => {
        const adapter = checkAdapterId(rule);
        return {
            id: rule.id, activity: "check", description: statement, adapter, behavior: checkBehavior(adapter),
            runs: adapter === undefined ? undefined : rule.runs,
        };
    }));
    const capabilities = pack.capabilities.flatMap(({ id, kind, purpose, when, review }) => [
        ...(kind === "skill" ? [{
                id, activity: "generation", adapter: skillGenerationAdapter.id,
                behavior: skillGenerationAdapter.verdictBehavior, description: purpose, when,
            }] : []),
        ...(review === undefined ? [] : [{
                id, activity: "review", adapter: review.adapter,
                behavior: reviewBehaviors.get(review.adapter) ?? "Unclassified", description: purpose, when,
            }]),
    ]);
    return [...checks, ...capabilities];
}
export async function bundledPackCatalog(wardenRoot) {
    const bundled = await readBundledPacks(wardenRoot);
    const packs = bundled.map((pack) => {
        const entries = verdictEntries(pack);
        const adaptersFor = (activity) => [...new Set(entries.flatMap((entry) => entry.activity === activity && entry.adapter !== undefined ? [entry.adapter] : []))].sort();
        const verdictBreakdown = [...VERDICT_BEHAVIORS, "Unclassified"].flatMap((behavior) => {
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
    const describe = (registered, key) => registered.map(([{ id }, name, type, description, verdictBehavior]) => ({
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
export async function bundledRuleCatalog(wardenRoot, activatablePack) {
    const packs = await readBundledPacks(wardenRoot);
    return { rules: packs.flatMap(({ id, practices }) => {
            const pack = { id, name: packDescriptions[id]?.name ?? id };
            return practices.flatMap(({ id: practice, statement, paths, guardrails }) => guardrails.map(({ packDir: _packDir, ...rule }) => {
                const adapterId = checkAdapterId(rule);
                const adapter = adapterId === undefined ? undefined : (checkAdapters.get(adapterId) ?? { id: adapterId });
                return {
                    ...rule, ...describeRule(id, rule.id, statement), pack, practice, paths, adapter,
                    behavior: checkBehavior(adapterId), activationCheck: id === activatablePack && rule.runs.includes("edit"),
                };
            }));
        }) };
}
export async function listPacks(root, wardenRoot, source) {
    return (await packCatalog(root, wardenRoot, source)).map(({ row }) => row);
}
export async function runPacks(root, wardenRoot, json) {
    const rows = await listPacks(root, wardenRoot);
    if (json) {
        process.stdout.write(`${JSON.stringify({ packs: rows }, null, 2)}\n`);
        return 0;
    }
    for (const r of rows) {
        process.stdout.write(`${r.id}  ${r.source}  ${r.practices} practices  ${Object.entries(r.kinds).map(([k, n]) => `${k}=${n}`).join(" ")}  ${r.on ? `on  ${r.paths.join(", ")}` : "off"}\n`);
    }
    if (!readSnapshot(pathExists(join(root, ".warden", "config.yaml"))))
        process.stdout.write("Next action: run warden init\n");
    return 0;
}
