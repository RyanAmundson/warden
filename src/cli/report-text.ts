import { ESLINT_PASS } from "../runner/evidence.js";
import { type GuardrailRow, type Report, type ScalingRow, type TierRow } from "./report.js";

const guardrailLine = (r: GuardrailRow): string => {
  const perFile = r.medianMsPerFile === undefined ? "" : `  perFile=${r.medianMsPerFile}ms`;
  const own = r.costShared === undefined ? `${r.medianMs}ms` : "shared";
  const slowest = r.costShared === undefined ? `${r.slowestMs}ms` : "shared";
  return `  ${r.guardrail}  kind=${r.kind}  ${r.strength}  baseline=${r.baselineRemaining}  fired=${r.fired}  median=${own}  slowest=${slowest}${perFile}`;
};

const practiceLines = ({ practices, guardrails }: Pick<Report, "practices" | "guardrails">): string[] => practices.flatMap((p) => [
  `practice ${p.practice}  strongest=${p.strongestKind}${p.promote ? "  promote" : ""}`,
  ...p.guardrails.flatMap((id) => {
    const r = guardrails.find((x) => x.guardrail === id);
    if (r === undefined) throw new Error(`Practice ${p.practice} names Guardrail ${id}, which has no report row`);
    return [guardrailLine(r)];
  }),
]);

const tierSummary = (t: TierRow): string => {
  const exits = t.earlyExits === 0 ? "" : `, ${t.earlyExits} early exits`;
  if (t.withinBudget === null) return `tier ${t.tier}: no completed runs${exits}`;
  const overruns = t.overBudgetRuns === 0 ? "" : `, ${t.overBudgetRuns} of ${t.runs} runs over budget`;
  return `tier ${t.tier}: median ${t.medianMs}ms, slowest ${t.slowestMs}ms of ${t.budgetMs}ms over ${t.runs} runs${exits}${overruns}${t.withinBudget ? "" : "  OVER"}`;
};

const tierLines = (t: TierRow): string[] => {
  const { baseVerification: base } = t;
  return [
    tierSummary(t),
    ...(base === undefined ? [] : [`  base verification  median ${base.medianMs}ms  slowest ${base.slowestMs}ms  runs ${base.runs}`]),
    ...t.packs.map((p) => `  pack ${p.pack}  median ${p.medianMs}ms  slowest ${p.slowestMs}ms  runs ${p.runs}`),
    ...t.passes.map((p) => `  pass ${p.shared} (${p.members.length} guardrails, parse and setup)  median ${p.medianMs}ms  slowest ${p.slowestMs}ms  runs ${p.runs}`),
  ];
};

const scalingLine = (r: ScalingRow): string => {
  const label = r.pack === undefined ? `${r.guardrail === ESLINT_PASS ? "  " : "    "}${r.guardrail}` : `  pack ${r.pack}`;
  const k = r.k === undefined ? "" : `  k=${r.k.toFixed(2)}`;
  const defect = r.verdict === "superlinear" ? "  DEFECT" : "";
  const flip = r.flippedFrom === undefined ? "" : `  flipped from ${r.flippedFrom}`;
  return `${label}  ${r.verdict}${k}${defect}${flip}  (warden ${r.warden}, ${r.at.slice(0, 10)})`;
};

export const textLines = (report: Report): string[] => {
  const { practices, guardrails, shared, tiers, scaling } = report;
  return [
    ...practiceLines({ practices, guardrails }),
    ...shared.map((s) => `cost ${s.shared} (shared, ${s.guardrails} guardrails)  median=${s.medianMs}ms  slowest=${s.slowestMs}ms`),
    ...tiers.flatMap(tierLines),
    ...(scaling.length > 0 ? ["scaling (warden bench)"] : []),
    ...scaling.map(scalingLine),
  ];
};
