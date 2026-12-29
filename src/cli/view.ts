import { pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { wallTime } from "../runner/sources/clock.js";
import { join } from "node:path";
import { wardenVersion } from "../compiler/compile.js";
import { bundledTools } from "../compiler/lock.js";
import { RecordError, loadRecords } from "../records/load.js";
import { type Kind, type RunPoint } from "../records/types.js";
import { type Evidence, evidenceProjects, readEvidence } from "../runner/evidence.js";
import { describeRules } from "../runner/rule-details.js";
import { listPacks } from "./packs.js";
import { policyReport } from "./report.js";
import { runRecords } from "./runs.js";
import { renderLayers, renderViolations } from "./view-packs.js";
import { renderDeterminism } from "./view-determinism.js";
import { render } from "./view-runs.js";


interface RuleRow {
  guardrail: string;
  strength: string;
  fired: number;
  median: string;
  budgetMs: number;
  baselined: number;
}

export interface ViewModel {
  project: string;
  base: string;
  version: string;
  packs: string[];
  tools: Record<string, string>;
  rules: RuleRow[];
  evidence: Evidence[];
  now: number;
  layers: LayerRule[];
  practices: { practice: string; strongestKind: Kind; promote: boolean }[];
  packList: { id: string; source: "bundled" | "local"; on: boolean; rules: number }[];
  projects: { project: string; run?: Evidence }[];
}

interface LayerRule {
  pack: string;
  guardrail: string;
  practice: string;
  kind: Kind;
  adapter: string;
  runs: RunPoint[];
  median: string;
}

export type Screen = "runs" | "layers" | "violations" | "determinism";

const projectRun = (project: string, list: Evidence[]): { project: string; run?: Evidence } => {
  const run = runRecords(list).filter((e) => e.outcome === "ran").at(-1);
  return { project, ...(run === undefined ? {} : { run }) };
};

export async function loadPolicyView(root: string, wardenRoot: string, read: (project: string) => Evidence[]) {
  if (!readSnapshot(pathExists(join(root, ".warden/config.yaml")))) throw new RecordError(".warden/config.yaml", "", ".warden/config.yaml not found. Next action: run warden init");
  const set = await loadRecords(root, wardenRoot);
  const evidence = read(set.config.project);
  const report = policyReport(set, evidence);
  const budget = new Map(set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.map((g) => [g.id, g.budgetMs] as const))));
  const ruleDetails = describeRules(set.packs, new Set(budget.keys()));
  const median = (id: string): string => {
    const row = report.guardrails.find((g) => g.guardrail === id);
    return row?.costShared !== undefined ? "shared" : `${row?.medianMs ?? 0} ms`;
  };
  return {
    project: set.config.project,
    base: set.config.base,
    packs: set.config.packs.map((p) => p.id),
    rules: report.guardrails.map((g) => ({ guardrail: g.guardrail, strength: g.strength, fired: g.fired, median: g.costShared === undefined ? `${g.medianMs ?? 0} ms` : "shared", budgetMs: budget.get(g.guardrail) ?? 0, baselined: g.baselineRemaining })),
    evidence,
    layers: set.packs.flatMap((p) =>
      p.practices.flatMap((x) =>
        x.guardrails.map((g) => ({ pack: p.id, guardrail: g.id, practice: x.id, name: ruleDetails[g.id]?.name ?? g.id, statement: x.statement, kind: g.kind, adapter: g.implementation.slice(0, g.implementation.indexOf(":")), runs: g.runs, median: median(g.id) })),
      ),
    ),
    practices: report.practices.map(({ practice, strongestKind, promote }) => ({ practice, strongestKind, promote })),
    packList: (await listPacks(root, wardenRoot)).map((r) => ({ id: r.id, source: r.source, on: r.on, rules: Object.values(r.kinds).reduce((a, b) => a + b, 0) })),
  } satisfies Omit<ViewModel, "version" | "tools" | "now" | "projects">;
}

export async function loadView(root: string, wardenRoot: string) {
  const model = await loadPolicyView(root, wardenRoot, readEvidence);
  return {
    ...model,
    version: await wardenVersion(wardenRoot),
    tools: bundledTools(),
    now: readSnapshot(wallTime()),
    projects: [...new Set([model.project, ...evidenceProjects()])].map((project) => projectRun(project, project === model.project ? model.evidence : readEvidence(project))),
  } satisfies ViewModel;
}

const plain = (lines: string[]): string => `${lines.join("\n")}\n`;

export const plainDeterminism = (model: ViewModel, cols = 80): string => plain(renderDeterminism(model, { plain: true, cols, rows: 200 }));

export const plainViolations = (model: ViewModel, cols = 80): string => plain(renderViolations(model, { plain: true, cols, rows: 200 }));

export const plainLayers = (model: ViewModel, cols = 80): string => plain(renderLayers(model, { plain: true, cols, rows: 60 }));

export const plainView = (model: ViewModel, cols = 80): string => plain(render(model, { plain: true, cols, rows: 40 }, 0));
