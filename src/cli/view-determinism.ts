import type { Kind } from "../records/types.js";
import type { Evidence } from "../runner/evidence.js";
import { visible } from "./runs.js";
import { BANDS } from "./view-packs.js";
import { clip, count, header, HEADS, runCheckHint, wrap, type Size } from "./view-text.js";
import type { ViewModel } from "./view.js";

const BAND_MARKS = ["█", "▒", "░"];

const UNKNOWN = { name: "unknown", mark: "·" };

const MIN_BAR = 8;

const MIN_LABEL = 8;

const SHARE = "det. share";

export const bandCounts = (run: Evidence): number[] => {
  const kinds: Partial<Record<Kind | "unknown", number>> = run.kinds ?? { unknown: (run.failures ?? []).length };
  return [...BANDS.map((b) => b.kinds.reduce((n, k) => n + (kinds[k] ?? 0), 0)), kinds.unknown ?? 0];
};

const det = (c: number[]): number => c[0] ?? 0;

const known = (c: number[]): number => c.slice(0, BANDS.length).reduce((a, b) => a + b, 0);

const shareText = (c: number[] | undefined): string => (c === undefined || known(c) === 0 ? "–" : `${Math.min(Math.round((det(c) / known(c)) * 100), det(c) === known(c) ? 100 : 99)}%`);

const smallestOf = (counts: number[], n: number[]): number =>
  counts.reduce((best, c, i) => ((n[i] ?? 0) > 0 && (best < 0 || c < (counts[best] ?? Infinity)) ? i : best), -1);

const segments = (counts: number[], scale: number, barW: number): number[] => {
  const n = counts.map((c) => (c === 0 ? 0 : Math.max(1, Math.round(c * scale))));
  while (n.reduce((a, b) => a + b, 0) > barW) {
    const i = Math.max(...n) > 1 ? n.indexOf(Math.max(...n)) : smallestOf(counts, n);
    n[i] = (n[i] ?? 0) - 1;
  }
  return n;
};

interface ProjectRow {
  label: string;
  counts: number[] | undefined;
}

const projectRows = (model: ViewModel): ProjectRow[] =>
  [...model.projects]
    .sort((a, b) => Number(b.project === model.project) - Number(a.project === model.project) || a.project.localeCompare(b.project))
    .map((p) => ({ label: visible(`${p.project === model.project ? "▸" : " "} ${p.project}`), counts: p.run === undefined ? undefined : bandCounts(p.run) }));

interface ColumnSource {
  rows: ProjectRow[];
  names: string[];
}

interface ColumnFormat {
  short: boolean;
  share: boolean;
  compact?: boolean;
  tiny?: boolean;
}

interface ColumnLayout {
  heads: string[];
  cell: (n: number) => string;
  right: (cells: string[], shareCell: string | undefined) => string;
  rightW: number;
}

const columnLayout = ({ rows, names }: ColumnSource, { short, share, compact = false, tiny = false }: ColumnFormat): ColumnLayout => {
  const heads = tiny ? names.map((n) => n.slice(0, 3)) : short ? names.map((n) => n.slice(0, 5)) : names;
  const cell = (n: number): string => (!compact || n < 10000 ? count(n) : n < 1000000 ? `${Math.floor(n / 1000)}k` : `${(Math.floor(n / 100000) / 10).toFixed(1)}M`);
  const colW = heads.map((name, i) => Math.max(name.length, ...rows.map((r) => (r.counts === undefined ? 0 : cell(r.counts[i] ?? 0).length))));
  const right = (cells: string[], shareCell: string | undefined): string => `${cells.map((c, i) => `  ${c.padStart(colW[i] ?? 0)}`).join("")}${share ? `  ${(shareCell ?? "").padStart(SHARE.length)}` : ""}`;
  return { heads, cell, right, rightW: right(heads.map(() => ""), "").length };
};

const chosenColumns = (source: ColumnSource, labelW: number, width: number): ColumnLayout => {
  const minLabel = Math.min(labelW, MIN_LABEL);
  const narrow: ColumnFormat = { short: true, share: false, compact: true };
  const compact = columnLayout(source, narrow);
  const tiny = columnLayout(source, { ...narrow, tiny: true });
  const candidates: [ColumnLayout, number][] = [
    [columnLayout(source, { short: false, share: true }), labelW],
    [columnLayout(source, { short: false, share: false }), labelW],
    [columnLayout(source, { short: false, share: false }), minLabel],
    [columnLayout(source, { short: true, share: false }), labelW],
    [columnLayout(source, { short: true, share: false }), minLabel],
    [compact, minLabel],
  ];
  const fitting = candidates.find(([layout, label]) => width - 2 - label - layout.rightW >= MIN_BAR);
  if (fitting !== undefined) return fitting[0];
  return width - compact.rightW >= " DETERMINISM".length ? compact : tiny;
};

interface BarColumns {
  names: string[];
  marks: string[];
  cell: (n: number) => string;
  right: (cells: string[], shareCell: string | undefined) => string;
}

interface BarLayout {
  labelW: number;
  barW: number;
  scale: number;
  rightW: number;
}

const leadOf = (label: string, layout: BarLayout): string => ` ${clip(label, layout.labelW).padEnd(layout.labelW)} `;

const countRow = ({ label, counts }: ProjectRow & { counts: number[] }, { names, marks, cell, right }: BarColumns, layout: BarLayout, width: number): string => {
  const n = segments(counts.slice(0, names.length), layout.scale, layout.barW);
  const bar = n.every((x) => x === 0) ? "▏" : n.map((x, i) => (marks[i] ?? "").repeat(x)).join("");
  return clip(`${`${leadOf(label, layout)}${bar}`.padEnd(width - layout.rightW)}${right(names.map((_, i) => cell(counts[i] ?? 0)), shareText(counts))}`, width);
};

const missingRow = (row: ProjectRow, layout: BarLayout, width: number): string => clip(`${leadOf(row.label, layout)}no completed run yet`, width);

const determinismBody = (rows: ProjectRow[], columns: BarColumns, layout: BarLayout, width: number): string[] =>
  rows.map((row) => (row.counts === undefined ? missingRow(row, layout, width) : countRow({ label: row.label, counts: row.counts }, columns, layout, width)));

const determinismVerdict = (rows: ProjectRow[], size: Size): string => {
  const nonDet = rows.flatMap((r) => (r.counts === undefined ? [] : [{ label: r.label.slice(2), n: known(r.counts) - det(r.counts), total: r.counts.reduce((a, b) => a + b, 0) }])).sort((a, b) => b.n - a.n)[0];
  if (!rows.some((r) => r.counts !== undefined)) return ` No project has a completed run. Next action: ${runCheckHint(size)}`;
  if (nonDet === undefined || nonDet.n === 0) return " No project has a judgment or prose failure in its last completed run.";
  return ` Most non-deterministic failures: ${nonDet.label}, ${count(nonDet.n)} of ${count(nonDet.total)} in its last completed run.`;
};

const legendLines = (names: string[], marks: string[], width: number): string[] =>
  names.map((name, i) => `${marks[i] ?? ""} ${name}`).reduce<string[]>((lines, item) => {
    const last = lines.at(-1);
    return last !== undefined && last.length + 3 + item.length <= width ? [...lines.slice(0, -1), `${last}   ${item}`] : [...lines, ` ${item}`];
  }, []);

const hiddenProjects = (n: number): string => ` ${n} project${n === 1 ? "" : "s"} hidden. Next action: run warden --determinism | cat`;

const clippedRows = (body: string[], room: number, width: number): string[] => {
  const hidden = body.length - room;
  return hidden > 0 ? [...body.slice(0, room), ...wrap(hiddenProjects(hidden), width, 3)] : body;
};

const verdictFrame = ({ legend, verdict, body }: { legend: string[]; verdict: string; body: string[] }, size: Size, width: number): { lines: string[]; fits: boolean; hiddenLines: number } => {
  const fixed = 4 + legend.length;
  const fits = fixed + wrap(verdict, width, 3).length + body.length <= size.rows;
  const hiddenLines = fits ? 0 : wrap(hiddenProjects(body.length), width, 3).length;
  const lines = wrap(verdict, width, fits ? 3 : Math.min(3, Math.max(1, size.rows - fixed - 1 - hiddenLines)));
  return { lines, fits, hiddenLines };
};

export function renderDeterminism(model: ViewModel, size: Size): string[] {
  const width = Math.max(20, size.cols);
  const rule = "─".repeat(width);
  const rows = projectRows(model);
  const unknown = rows.some((r) => (r.counts?.[BANDS.length] ?? 0) > 0);
  const names = [...BANDS.map((b) => b.name.toLowerCase()), ...(unknown ? [UNKNOWN.name] : [])];
  const marks = [...BAND_MARKS, UNKNOWN.mark];
  const labelW = Math.max(0, ...rows.map((r) => r.label.length));
  const columns = chosenColumns({ rows, names }, labelW, width);
  const shownLabelW = Math.max(Math.min(labelW, MIN_LABEL), Math.min(labelW, width - 2 - columns.rightW - MIN_BAR));
  const barW = Math.max(1, width - 2 - shownLabelW - columns.rightW);
  const most = Math.max(0, ...rows.map((r) => (r.counts === undefined ? 0 : r.counts.reduce((a, b) => a + b, 0))));
  const scale = most === 0 ? 0 : barW / most;
  const body = determinismBody(rows, { names, marks, cell: columns.cell, right: columns.right }, { labelW: shownLabelW, barW, scale, rightW: columns.rightW }, width);
  const legend = legendLines(names, marks, width);
  const frame = verdictFrame({ legend, verdict: determinismVerdict(rows, size), body }, size, width);
  const bottom = [rule, ...legend.map((l) => clip(l, width)), ...frame.lines];
  const title = width - columns.rightW > " DETERMINISM BY PROJECT".length ? " DETERMINISM BY PROJECT" : " DETERMINISM";
  const top = [header(model, HEADS.determinism, "d back", width), rule, clip(`${title.padEnd(width - columns.rightW)}${columns.right(columns.heads, SHARE)}`, width)];
  const room = Math.max(1, size.rows - top.length - bottom.length - frame.hiddenLines);
  const shown = frame.fits ? body : clippedRows(body, room, width);
  return [...top, ...shown, ...bottom].map((l) => visible(l).trimEnd());
}
