import { basename } from "node:path";
import { type Evidence, type Step, type Trigger } from "../runner/evidence.js";
import { clock, firstFailure, msText, noRules, older, ruleParts, runRecords, target, visible } from "./runs.js";
import { clip, count, header, HEADS, runCheckHint, spread, wrap, type Size } from "./view-text.js";
import type { ViewModel } from "./view.js";

interface Shown {
  record?: Evidence;
  steps: Evidence[];
  interrupted?: boolean;
}

interface StepText {
  step: Step;
  done: string;
  running: string;
}

const STEPS: StepText[] = [
  { step: "rules-intact", done: "rules intact", running: "checking rules" },
  { step: "tools-ready", done: "tools ready", running: "checking tools" },
  { step: "rules", done: "rules", running: "running rules" },
  { step: "verdict", done: "verdict", running: "deciding" },
];

const TRIGGER: Record<string, string> = { "agent-edit": "agent edit", "git-commit": "git commit", manual: "manual run" };

export const SHORT: Record<string, string> = { "agent-edit": "edit", "git-commit": "commit", manual: "manual" };

const BAR = 16;
const DETAIL = 25;

const partLines = (first: string, parts: string[], right: string, width: number): string[] => {
  const room = width - DETAIL - right.length - 1;
  const lines: string[] = [];
  for (const part of parts) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 3 + part.length <= room) lines[lines.length - 1] = `${last} · ${part}`;
    else lines.push(part);
  }
  const [head = "", ...rest] = lines;
  return [spread(`${first}${head}`, right, width), ...rest.map((l) => clip(`${" ".repeat(DETAIL)}${l}`, width))];
};

const spent = (events: Evidence[]): number => events.filter((e) => e.state !== "start").reduce((sum, e) => sum + (e.ms ?? 0), 0);

const finishedCount = (all: Evidence[]): number =>
  STEPS.filter(({ step }) => {
    const last = all.filter((e) => e.step === step).at(-1);
    return last !== undefined && last.state !== "start";
  }).length;

const membersOf = (events: Evidence[]): string => [...new Set(events.flatMap((e) => e.members ?? []))].join(" · ");

const emptyText = (status: string | undefined): string => (status === "empty" ? "no changed files" : "every result cached");

const unstartedLine = (record: Evidence, width: number): string =>
  clip(`   ${record.steps === undefined ? "steps not recorded (older Warden)" : "stopped before the first step"} · total ${msText(record.ms ?? 0)}`, width);

interface StepView {
  step: Step;
  done: string;
  running: string;
  n: number;
  events: Evidence[];
  status: string | undefined;
  members: string;
  failed: boolean;
  ms: number;
  cached: boolean;
  first: string;
  right: string;
}

const stepView = (text: StepText, n: number, events: Evidence[]): StepView => {
  const failed = events.some((e) => e.state === "fail");
  const ms = spent(events);
  const cached = events.some((e) => e.status === "cached") && text.step === "tools-ready";
  return {
    step: text.step, done: text.done, running: text.running, n, events, status: events.at(-1)?.status, members: membersOf(events), failed, ms, cached,
    first: `   ${failed ? "✗" : "✓"} ${n} ${text.done.padEnd(18)}`,
    right: cached ? "cached" : msText(ms),
  };
};

interface StepContext {
  all: Evidence[];
  interrupted: boolean | undefined;
  tools: Record<string, string>;
  record: Evidence | undefined;
  finished: number;
  width: number;
}

const pendingLine = ({ done, running, n, step, members }: StepView, { interrupted, finished, width }: StepContext): string => {
  if (interrupted === true) return spread(`   ✗ ${n} ${done.padEnd(18)}${members}`, "interrupted", width);
  const bar = "█".repeat(Math.round((finished / STEPS.length) * BAR)).padEnd(BAR, "░");
  return spread(`   ● ${n} ${running.padEnd(18)}${step === "rules" ? `${bar}  ${members}` : ""}`, "...", width);
};

const toolText = (tools: Record<string, string>): string =>
  Object.entries(tools).filter(([name]) => name !== "typescript-eslint").map(([name, v]) => `${name} ${v}`).join(" · ");

const verdictDetail = (failed: boolean, record: Evidence | undefined): string => {
  const blocked = record === undefined ? "" : firstFailure(record);
  return failed ? `BLOCK  ${blocked}`.trimEnd() : "pass";
};

const stepDetail = ({ step, status, members, failed }: StepView, tools: Record<string, string>, record: Evidence | undefined): string => {
  if (step === "rules-intact") return failed ? "records or generated config changed outside warden compile" : "lock matches, 0 tampered files";
  if (step === "tools-ready") return failed ? "a bundled tool or a cmd Guardrail's command is missing" : toolText(tools);
  if (step === "rules") return members === "" ? emptyText(status) : members;
  return verdictDetail(failed, record);
};

const ruleText = (record: Evidence, ms: number, status: string | undefined): string[] => {
  const listed = Object.values(record.rules ?? {}).reduce((a, b) => a + b, 0) + Object.values(record.passes ?? {}).reduce((a, b) => a + b, 0);
  const setup = ms - listed;
  const parts = [...(ruleParts(record) ?? [noRules(record)]), ...(record.rules !== undefined && setup >= 0.05 ? [`loading and cache ${msText(setup)}`] : [])];
  return parts.length === 0 ? [emptyText(status)] : parts;
};

const finishedStep = (view: StepView, context: StepContext): string[] => {
  if (view.step === "rules" && context.record !== undefined) return partLines(view.first, ruleText(context.record, view.ms, view.status), view.right, context.width);
  return [spread(`${view.first}${stepDetail(view, context.tools, context.record)}`, view.right, context.width)];
};

const stepBlock = (text: StepText, n: number, context: StepContext): string[] => {
  const events = context.all.filter((e) => e.step === text.step);
  const last = events.at(-1);
  if (last === undefined) return [`   ○ ${n} ${text.done}`];
  if (last.state === "start") return [pendingLine(stepView(text, n, events), context)];
  return finishedStep(stepView(text, n, events), context);
};

const stepLines = (shown: Shown | undefined, tools: Record<string, string>, width: number): string[] => {
  const all = shown?.steps ?? [];
  const record = shown?.record;
  if (record !== undefined && all.length === 0) return [unstartedLine(record, width)];
  const context: StepContext = { all, interrupted: shown?.interrupted, tools, record, finished: finishedCount(all), width };
  const lines = STEPS.flatMap((text, i) => stepBlock(text, i + 1, context));
  if (record === undefined) return lines;
  return [...lines, spread("     setup and records", msText((record.ms ?? 0) - spent(all)), width)];
};

const blockCell = (e: Evidence): string => {
  const f = e.failures?.[0];
  return `✗ BLOCK ${f === undefined ? "" : `${f.practice} ${f.file === "" ? "project" : `L${f.line}`}`}`.trimEnd();
};

const ranCell = (e: Evidence): string => {
  if (e.result === "pass") return "✓ pass";
  return e.result === "fail" ? blockCell(e) : "? no result recorded";
};

const verdictCell = (e: Evidence): string => {
  if (e.outcome === "ran") return ranCell(e);
  if (e.outcome === "tampered") return "✗ TAMPERED";
  if (e.outcome === "unstaged") return "✗ unstaged";
  if (e.outcome === "error") return "✗ error";
  if (e.outcome === "empty") return "· no changes";
  return `· ${e.outcome ?? ""}`;
};

const footer = (shown: Shown | undefined, live: boolean, size: Size): string => {
  if (shown?.interrupted === true) return ` Next action: ${runCheckHint(size)}`;
  if (live) return " Running warden check…";
  const record = shown?.record;
  if (record === undefined) return ` Next action: ${runCheckHint(size)}`;
  if (record.next !== undefined) return ` Next action: ${record.next}`;
  if (record.result === "pass") return " The last run passed; nothing to do.";
  if (record.outcome === "empty") return " The last run found no changed files; nothing to do.";
  return " This run was recorded without a result.";
};

export const liveDeadline = (model: ViewModel): number | undefined => {
  const lastStep = model.evidence.filter((e) => e.kind === "step").at(-1);
  if (lastStep === undefined || runRecords(model.evidence).some((r) => r.run === lastStep.run)) return undefined;
  const budget = new Map(model.rules.map((r) => [r.guardrail, r.budgetMs]));
  const open = model.evidence.filter((e) => e.kind === "step" && e.run === lastStep.run && e.step === "rules" && e.state === "start").at(-1);
  const members = lastStep.step === "rules" && open !== undefined ? (open.members ?? []) : [...budget.keys()];
  const at = Date.parse(lastStep.at) + members.reduce((n, id) => n + (budget.get(id) ?? 0), 0);
  return at >= model.now ? at : undefined;
};

const stepsOf = (evidence: Evidence[], run: string | undefined): Evidence[] => evidence.filter((e) => e.kind === "step" && e.run === run);

interface Selection {
  pick: number;
  live: boolean;
  shown: Shown | undefined;
}

const selectionOf = (model: ViewModel, runs: Evidence[], selected: number): Selection => {
  const lastStep = model.evidence.filter((e) => e.kind === "step").at(-1);
  const liveRun = lastStep !== undefined && !runs.some((r) => r.run === lastStep.run) ? lastStep.run : undefined;
  const live = liveRun !== undefined && selected === 0;
  const pick = Math.min(Math.max(0, selected), Math.max(0, runs.length - 1));
  const record = live ? undefined : runs[pick];
  if (live) return { pick, live, shown: { steps: stepsOf(model.evidence, liveRun), interrupted: liveRun !== undefined && liveDeadline(model) === undefined } };
  return { pick, live, shown: record === undefined ? undefined : { record, steps: stepsOf(model.evidence, record.run) } };
};

const shownTier = (shown: Shown): string => shown.record?.tier ?? shown.steps[0]?.tier ?? "";

const shownTrigger = (shown: Shown): Trigger | undefined => shown.record?.trigger ?? shown.steps[0]?.trigger;

const shownWhere = (shown: Shown): Evidence | undefined => (shown.record === undefined ? shown.steps.find((e) => e.files !== undefined) : shown.record);

const headParts = (shown: Shown): string[] => {
  const tier = shownTier(shown);
  const where = shownWhere(shown);
  const trigger = shownTrigger(shown);
  const ms = shown.record?.ms;
  return [
    ` NOW  ${tier === "" ? "" : `${tier} `}check`,
    ...(where === undefined ? [] : [target(where)]),
    ...(trigger === undefined ? [] : [`triggered by ${TRIGGER[trigger] ?? trigger}`]),
    ...(shown.interrupted === true ? ["interrupted"] : []),
    ...(ms === undefined ? [] : [msText(ms)]),
  ];
};

const runLead = (e: Evidence, mark: string): string => {
  const trigger = SHORT[e.trigger ?? ""] ?? e.trigger ?? "-";
  return ` ${mark} ${clock(e.at)}  ${trigger.padEnd(6)}  ${basename(target(e)).padEnd(14)} `;
};

const unrecorded = (e: Evidence): string => (e.outcome === "ran" && e.result === undefined ? "? result and rules not recorded" : `${verdictCell(e)} · rules not recorded`);

const legacyRow = (e: Evidence, lead: string, ms: string, width: number): string => {
  const what = older(e) ? unrecorded(e) : `${verdictCell(e)} · ${noRules(e)}`;
  return clip(`${lead}${what} · ${ms}`, width);
};

const ratchetText = (e: Evidence): string =>
  e.ratchet === undefined ? "" : `${count(e.ratchet[0])} → ${count(e.ratchet[1])}${e.ratchetFrom === "uncommitted" ? " uncommitted" : ""}`;

const rulesText = (guardrails: number | undefined, rules: Record<string, number>, left: string, width: number): string => {
  const n = guardrails ?? Object.keys(rules).length;
  const counted = `${n} rule${n === 1 ? "" : "s"}`;
  const named = `${counted}: ${Object.keys(rules).join(" · ")}`;
  return left.length + named.length <= width ? named : counted;
};

const withRatchet = (line: string, ratchet: string, width: number): string =>
  ratchet !== "" && line.length + ratchet.length + 2 <= width ? `${line.padEnd(width - ratchet.length)}${ratchet}` : clip(line, width);

const runRow = (e: Evidence, mark: string, width: number): string => {
  const ms = msText(e.ms ?? 0);
  if (e.rules === undefined) return legacyRow(e, runLead(e, mark), ms, width);
  const left = `${runLead(e, mark)}${verdictCell(e).padEnd(22)} ${ms.padStart(7)}  `;
  return withRatchet(visible(`${left}${rulesText(e.guardrails, e.rules, left, width)}`), ratchetText(e), width);
};

const RULE_HEAD = `${"strength".padStart(8)} ${"fired".padStart(7)} ${"median".padStart(8)} ${"budget".padStart(9)}`;

const ruleLines = ({ rules, packs }: Pick<ViewModel, "rules" | "packs">, rows: number, width: number): string[] => [
  spread(` RULES (${packs.join(", ")} pack${packs.length === 1 ? "" : "s"})`, RULE_HEAD, width),
  ...rules.slice(0, rows).map((r) => spread(`   ${r.guardrail}`, `${r.strength.padStart(8)} ${String(r.fired).padStart(7)} ${r.median.padStart(8)} ${`${r.budgetMs} ms`.padStart(9)}`, width)),
];

interface RunWindow {
  start: number;
  rows: number;
  pick: number;
  live: boolean;
  width: number;
}

const runLines = (runs: Evidence[], { start, rows, pick, live, width }: RunWindow): string[] => [
  spread(" RECENT RUNS", width >= 100 ? "ratchet left" : "", width),
  ...runs.slice(start, start + rows).map((e, i) => runRow(e, !live && start + i === pick ? ">" : " ", width)),
];

export function render(model: ViewModel, size: Size, selected: number): string[] {
  const width = Math.max(20, size.cols);
  const rule = "─".repeat(width);
  const runs = runRecords(model.evidence).reverse();
  const { pick, live, shown } = selectionOf(model, runs, selected);
  const head = shown === undefined ? " NOW  idle · no check has run in this project yet" : headParts(shown).join(" · ");
  const top = [header(model, HEADS.runs, "", width), rule, clip(head, width), ...stepLines(shown, model.tools, width), ""];
  const bottom = [rule, ...wrap(footer(shown, live, size), width, 3)];
  const room = Math.max(0, size.rows - top.length - bottom.length - 3);
  const ruleRows = Math.min(model.rules.length, Math.ceil(room / 2));
  const runRows = Math.max(0, room - ruleRows);
  const start = Math.max(0, Math.min(pick - runRows + 1, runs.length - runRows));
  const recent = runLines(runs, { start, rows: runRows, pick, live, width });
  const middle = size.rows - top.length - bottom.length >= 3 ? [...ruleLines(model, ruleRows, width), "", ...recent] : [];
  return [...top, ...middle, ...bottom].slice(0, Math.max(size.rows, 2)).map((l) => visible(l).trimEnd());
}
