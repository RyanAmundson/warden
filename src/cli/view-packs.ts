import { type Kind, kindRank } from "../records/types.js";
import type { Evidence } from "../runner/evidence.js";
import { clock, runRecords, visible } from "./runs.js";
import { MAX_RECORDED_FAILURES } from "./check-record.js";
import { SHORT } from "./view-runs.js";
import { clip, count, header, HEADS, runCheckHint, spread, wrap, type Size } from "./view-text.js";
import type { ViewModel } from "./view.js";

export const BANDS: { name: string; kinds: Kind[] }[] = [
  { name: "DETERMINISTIC", kinds: ["type", "lint", "runtime"] },
  { name: "JUDGMENT", kinds: ["model", "review"] },
  { name: "PROSE", kinds: ["instruction", "legacy"] },
];

const LAYER_TEXT: Record<Kind, string> = {
  type: "compiler proves it",
  lint: "static analysis on every edit",
  runtime: "a command or test must pass",
  model: "a model decides",
  review: "a reviewer decides",
  instruction: "told, not checked",
  legacy: "wrapped old check",
};

const DETERMINISTIC = new Set<Kind>(BANDS[0]?.kinds);

export function renderLayers(model: ViewModel, size: Size): string[] {
  const width = Math.max(20, size.cols);
  const rule = "─".repeat(width);
  const inner = width - 5;
  const boxed = (left: string, right = ""): string => ` │ ${spread(left, right, inner).padEnd(inner)} │`;
  const promoted = new Set(model.practices.filter((p) => p.promote).map((p) => p.practice));
  const body = BANDS.flatMap(({ name, kinds }) => [
    ` ┌ ${name} ${"─".repeat(Math.max(0, width - 5 - name.length))}┐`,
    ...kinds.flatMap((kind) => {
      const rules = model.layers.filter((r) => r.kind === kind);
      const proven = kind === "instruction" ? "prose" : rules.length === 0 ? "" : `${rules.length}/${rules.length}`;
      const label = `${kindRank(kind)} ${kind.padEnd(12)}${LAYER_TEXT[kind].padEnd(30)}${rules.length === 0 ? "(none yet)" : ""}`;
      return [
        boxed(label, `${String(rules.length).padStart(5)} ${proven.padStart(6)}`),
        ...rules.map((r) => boxed(`${" ".repeat(4)}${r.pack.padEnd(6)} ${r.guardrail.padEnd(23)} ${r.adapter.padEnd(7)} ${r.runs.join(",").padEnd(12)} ${r.median.padEnd(7)}${promoted.has(r.practice) ? "  ▲ promote" : ""}`)),
      ];
    }),
    ` └${"─".repeat(width - 3)}┘`,
  ]);
  const packs = [
    ...model.packList.filter((p) => p.on).map((p) => `● ${p.id} (${p.source}, ${p.rules} rule${p.rules === 1 ? "" : "s"})`),
    ...model.packList.filter((p) => !p.on).map((p) => `○ ${p.id} (${p.source}, off)`),
    "+ local",
  ].join("   ");
  const weakest = [...model.practices].sort((a, b) => kindRank(b.strongestKind) - kindRank(a.strongestKind))[0];
  const verdict =
    weakest === undefined || DETERMINISTIC.has(weakest.strongestKind)
      ? " Weakest practice: none. Every practice is held by a deterministic rule."
      : ` Weakest practice: ${weakest.practice}, held only by ${weakest.strongestKind}. Next action: add a type, lint, or runtime Guardrail to ${weakest.practice}`;
  const top = [header(model, HEADS.layers, "l runs", width), rule, spread(" LAYERS  strongest first · a rule can only move up", "rules  proven", width - 1)];
  const bottom = [clip(` PACKS   ${packs}`, width), rule, ...wrap(verdict, width, 3)];
  const room = Math.max(0, size.rows - top.length - bottom.length);
  return [...top, ...body.slice(0, room), ...bottom].map((l) => visible(l).trimEnd());
}

const MIN_BAR = 8;

const LEGEND = [" █ baselined, allowed until touched", " ▓ new in the last run, blocking"];

export const packViolations = (model: Pick<ViewModel, "evidence" | "packs" | "rules" | "layers">, runs = runRecords(model.evidence)) => {
  const baselined = new Map(model.rules.map((r) => [r.guardrail, r.baselined]));
  return model.packs.map((pack) => {
    const ids = model.layers.filter((r) => r.pack === pack).map((r) => r.guardrail);
    const run = runs.filter((e) => ids.some((id) => e.rules?.[id] !== undefined || (e.cachedRules ?? []).includes(id))).at(-1);
    const fresh = (id: string): number | undefined => (run === undefined ? undefined : (run.failures ?? []).filter((f) => f.guardrail === id).length);
    const rows = ids.map((id) => ({ label: `  ${id}`, old: baselined.get(id) ?? 0, fresh: fresh(id) }));
    const sum = (xs: (number | undefined)[]): number | undefined => (run === undefined ? undefined : xs.reduce<number>((a, b) => a + (b ?? 0), 0));
    return { label: pack, old: rows.reduce((a, r) => a + r.old, 0), fresh: sum(rows.map((r) => r.fresh)), last: run === undefined ? "" : `${clock(run.at).slice(0, 5)} ${SHORT[run.trigger ?? ""] ?? run.trigger ?? "-"}`, run, rows };
  });
};

type PackRun = ReturnType<typeof packViolations>[number];
type ViolationRow = Pick<PackRun, "label" | "old" | "fresh" | "last">;

const newText = (n: number | undefined): string => (n === undefined ? "–" : count(n));

interface ViolationLayout {
  rows: ViolationRow[];
  right: (old: string, fresh: string, last: string) => string;
  labelW: number;
  bar: number;
}

const violationLayout = (packs: PackRun[], width: number, guardrails: boolean, lastRun: boolean): ViolationLayout => {
  const rows = packs.flatMap((p) => [p, ...(guardrails ? p.rows.map((r) => ({ ...r, last: "" })) : [])]);
  const oldW = Math.max(9, ...rows.map((r) => count(r.old).length));
  const newW = Math.max(3, ...rows.map((r) => newText(r.fresh).length));
  const lastW = lastRun ? Math.max(8, ...rows.map((r) => r.last.length)) : 0;
  const right = (old: string, fresh: string, last: string): string => `  ${old.padStart(oldW)}   ${fresh.padStart(newW)}${lastRun ? `   ${last.padEnd(lastW)}` : ""}`;
  const labelW = Math.max(0, ...rows.map((r) => r.label.length));
  const bar = width - 1 - labelW - 1 - right("", "", "").length;
  return { rows, right, labelW, bar };
};

const rightWidth = (layout: ViolationLayout): number => layout.right("", "", "").length;

const fitsBars = (layout: ViolationLayout, room: number, packs: number): boolean => layout.bar >= MIN_BAR && layout.rows.length <= Math.max(room, packs);

const chosenLayout = (packs: PackRun[], width: number, room: number): ViolationLayout => {
  const fallback = violationLayout(packs, width, false, false);
  const fitting = [violationLayout(packs, width, true, true), violationLayout(packs, width, false, true), fallback].find((l) => fitsBars(l, room, packs.length));
  return fitting ?? { ...fallback, labelW: Math.max(1, fallback.labelW - MIN_BAR + fallback.bar), bar: MIN_BAR };
};

const withFresh = (packs: PackRun[]): Evidence | undefined =>
  packs.flatMap((p) => (p.run !== undefined && (p.fresh ?? 0) > 0 ? [p.run] : [])).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);

const violationsNext = (runs: Evidence[], packs: PackRun[], size: Size): string => {
  const latest = withFresh(packs);
  if (runs.length === 0) return ` Next action: ${runCheckHint(size)}`;
  return latest?.next === undefined ? "" : ` Next action: ${latest.next}`;
};

const violationsBottom = (capped: boolean, next: string, width: number, rows: number): { bottom: string[]; action: string[] } => {
  const rule = "─".repeat(width);
  const legend = (width >= LEGEND.join("  ").length ? [LEGEND.join("  ")] : LEGEND).map((l) => clip(l, width));
  const partial = capped ? wrap(` New counts are the first ${MAX_RECORDED_FAILURES} failures a run records.`, width, 2) : [];
  const action = next === "" ? [] : wrap(next, width, 3);
  const bottom = [[rule, ...legend, ...partial, ...action], [rule, ...legend, ...action], [rule, ...action], action].find((b) => 4 + b.length <= rows) ?? action;
  return { bottom, action };
};

const violationBody = (layout: ViolationLayout, width: number): string[] => {
  const barW = Math.max(1, Math.min(layout.bar, width - 2 - layout.labelW - rightWidth(layout)));
  const most = Math.max(0, ...layout.rows.map((r) => r.old + (r.fresh ?? 0)));
  const scale = most === 0 ? 0 : barW / most;
  const rightW = rightWidth(layout);
  return layout.rows.map((r) => {
    const fresh = r.fresh ?? 0;
    const n = fresh === 0 ? 0 : Math.max(1, Math.round(fresh * scale));
    const b = Math.min(r.old === 0 ? 0 : Math.max(1, Math.round(r.old * scale)), barW - n);
    const bar = b + n === 0 ? "▏" : `${"█".repeat(b)}${"▓".repeat(n)}`;
    return clip(`${` ${clip(r.label, layout.labelW).padEnd(layout.labelW)} ${bar}`.padEnd(width - rightW)}${layout.right(count(r.old), newText(r.fresh), r.last)}`, width);
  });
};

const fitRows = (body: string[], room: number, width: number, actions: number): string[] => {
  const kept = body.length > room ? Math.max(0, room - 1) : body.length;
  const hidden = body.length - kept;
  const note = ` ${hidden} pack${hidden === 1 ? "" : "s"} hidden.${actions === 0 ? " Next action: run warden --violations | cat" : ""}`;
  return hidden > 0 && room > 0 ? [...body.slice(0, kept), clip(note, width)] : hidden > 0 ? [] : body;
};

export function renderViolations(model: ViewModel, size: Size): string[] {
  const width = Math.max(20, size.cols);
  const rule = "─".repeat(width);
  const runs = runRecords(model.evidence);
  const packs = packViolations(model);
  const capped = packs.some((p) => (p.run?.failures ?? []).length >= MAX_RECORDED_FAILURES);
  const { bottom, action } = violationsBottom(capped, violationsNext(runs, packs, size), width, size.rows);
  const room = Math.max(0, size.rows - 3 - bottom.length);
  const chosen = chosenLayout(packs, width, room);
  const body = violationBody(chosen, width);
  const rightW = rightWidth(chosen);
  const top = [header(model, HEADS.violations, "v back", width), rule, clip(`${" VIOLATIONS BY PACK".padEnd(width - rightW)}${chosen.right("baselined", "new", "last run")}`, width)];
  const lines = [...top, ...fitRows(body, room, width, action.length), ...bottom];
  const fitted = lines.length <= size.rows ? lines : [...top.slice(0, Math.max(0, size.rows - action.length)), ...action].slice(0, size.rows);
  return fitted.map((l) => visible(l).trimEnd());
}
