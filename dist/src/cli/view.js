import { pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { wallTime } from "../runner/sources/clock.js";
import { join } from "node:path";
import { wardenVersion } from "../compiler/compile.js";
import { bundledTools } from "../compiler/lock.js";
import { RecordError, loadRecords } from "../records/load.js";
import { evidenceProjects, readEvidence } from "../runner/evidence.js";
import { describeRules } from "../runner/rule-details.js";
import { listPacks } from "./packs.js";
import { policyReport } from "./report.js";
import { runRecords } from "./runs.js";
import { renderLayers, renderViolations } from "./view-packs.js";
import { renderDeterminism } from "./view-determinism.js";
import { render } from "./view-runs.js";
const projectRun = (project, list) => {
    const run = runRecords(list).filter((e) => e.outcome === "ran").at(-1);
    return { project, ...(run === undefined ? {} : { run }) };
};
export async function loadPolicyView(root, wardenRoot, read) {
    if (!readSnapshot(pathExists(join(root, ".warden/config.yaml"))))
        throw new RecordError(".warden/config.yaml", "", ".warden/config.yaml not found. Next action: run warden init");
    const set = await loadRecords(root, wardenRoot);
    const evidence = read(set.config.project);
    const report = policyReport(set, evidence);
    const budget = new Map(set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.map((g) => [g.id, g.budgetMs]))));
    const ruleDetails = describeRules(set.packs, new Set(budget.keys()));
    const median = (id) => {
        const row = report.guardrails.find((g) => g.guardrail === id);
        return row?.costShared !== undefined ? "shared" : `${row?.medianMs ?? 0} ms`;
    };
    return {
        project: set.config.project,
        base: set.config.base,
        packs: set.config.packs.map((p) => p.id),
        rules: report.guardrails.map((g) => ({ guardrail: g.guardrail, strength: g.strength, fired: g.fired, median: g.costShared === undefined ? `${g.medianMs ?? 0} ms` : "shared", budgetMs: budget.get(g.guardrail) ?? 0, baselined: g.baselineRemaining })),
        evidence,
        layers: set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.map((g) => ({ pack: p.id, guardrail: g.id, practice: x.id, name: ruleDetails[g.id]?.name ?? g.id, statement: x.statement, kind: g.kind, adapter: g.implementation.slice(0, g.implementation.indexOf(":")), runs: g.runs, median: median(g.id) })))),
        practices: report.practices.map(({ practice, strongestKind, promote }) => ({ practice, strongestKind, promote })),
        packList: (await listPacks(root, wardenRoot)).map((r) => ({ id: r.id, source: r.source, on: r.on, rules: Object.values(r.kinds).reduce((a, b) => a + b, 0) })),
    };
}
export async function loadView(root, wardenRoot) {
    const model = await loadPolicyView(root, wardenRoot, readEvidence);
    return {
        ...model,
        version: await wardenVersion(wardenRoot),
        tools: bundledTools(),
        now: readSnapshot(wallTime()),
        projects: [...new Set([model.project, ...evidenceProjects()])].map((project) => projectRun(project, project === model.project ? model.evidence : readEvidence(project))),
    };
}
const plain = (lines) => `${lines.join("\n")}\n`;
export const plainDeterminism = (model, cols = 80) => plain(renderDeterminism(model, { plain: true, cols, rows: 200 }));
export const plainViolations = (model, cols = 80) => plain(renderViolations(model, { plain: true, cols, rows: 200 }));
export const plainLayers = (model, cols = 80) => plain(renderLayers(model, { plain: true, cols, rows: 60 }));
export const plainView = (model, cols = 80) => plain(render(model, { plain: true, cols, rows: 40 }, 0));
