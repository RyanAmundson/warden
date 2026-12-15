import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { Empty, Held, Link, PageHead, Section } from "./common.js";
import { displayTime, num, plural } from "../../dashboard-format.js";
import { outcome } from "../../run-outcome.js";

const STRENGTHS = [
  ["deterministic", "det", "deterministic: type, lint, runtime"],
  ["judgment", "jud", "judgment: model, review"],
  ["prose", "pro", "prose: instruction, legacy"],
  ["unknown", "unk", "unknown: recorded before kinds were kept"],
];

const STOPS = [["tampered", "Tampered"], ["refused", "Refused"], ["error", "Error"], ["unstaged", "Unstaged"]];

export const share = (c) => {
  const known = c.deterministic + c.judgment + c.prose;
  if (known === 0) return "–";
  return `${Math.min(Math.round((c.deterministic / known) * 100), c.deterministic === known ? 100 : 99)}%`;
};

const barLabel = (c) => `${c.deterministic} deterministic, ${c.judgment} judgment, ${c.prose} prose${c.unknown ? `, ${c.unknown} unknown` : ""}`;

const StrengthBar = ({ counts, total }) => h("div", { className: "sbar", role: "img", "aria-label": barLabel(counts) },
  STRENGTHS.filter(([key]) => counts[key] > 0).map(([key, cls]) => h("span", { key, className: cls, style: { width: `${((counts[key] / total) * 100).toFixed(2)}%` } })));

const ProjectCell = ({ entry }) => h("th", { scope: "row" }, entry.project,
  entry.at ? h("div", { className: "muted" }, `run at ${displayTime(entry.at)}`) : null);

const StrengthRow = ({ entry }) => {
  const c = entry.counts;
  if (c === null) return h("tr", null, h(ProjectCell, { entry }), h("td", { colSpan: 5, className: "muted" }, "No run has reached rules yet"));
  const total = c.deterministic + c.judgment + c.prose + c.unknown;
  if (total === 0) return h("tr", null, h(ProjectCell, { entry }), h("td", { colSpan: 4, className: "muted" }, "No rule failed at that run"), h("td", { className: "num" }, "–"));
  return h("tr", null, h(ProjectCell, { entry }),
    h("td", { className: "bar-cell" }, h(StrengthBar, { counts: c, total })),
    ["deterministic", "judgment", "prose"].map((key) => h("td", { key, className: "num" }, num(c[key]))),
    h("td", { className: "num share" }, share(c)));
};

const Legend = ({ unknown }) => h("div", { className: "legend" },
  STRENGTHS.filter(([key]) => key !== "unknown" || unknown).map(([key, cls, text]) => h("span", { key }, h("i", { className: `sw ${cls}`, "aria-hidden": true }), text)));

const headings = (labels) => h("thead", null, h("tr", null, labels.map((label, i) => h("th", { key: label, scope: "col", className: i > 0 && label !== "Failures" && label !== "Most recent" ? "num" : undefined }, label))));

const Strengths = ({ projects }) => {
  const unknown = projects.some((p) => (p.counts?.unknown ?? 0) > 0);
  return h(Section, { id: "dt-proj", title: "Rule failures by strength", aside: h(Legend, { unknown }) },
    h("div", { className: "table-wrap" }, h("table", { className: "strength-table" },
      headings(["Project", "Failures", "Deterministic", "Judgment", "Prose", "Deterministic share"]),
      h("tbody", null, projects.map((entry) => h(StrengthRow, { key: entry.project, entry }))))));
};

const Recent = ({ entry }) => {
  const recent = entry.latest;
  if (!recent) return h("span", { className: "muted" }, "none");
  return h("span", null, h(Link, { page: "run", params: { project: entry.project, run: recent.run } }, displayTime(recent.at)),
    ` · ${outcome(recent).text}`, recent.next ? h("span", null, " · ", h("code", null, recent.next)) : null);
};

const StopRow = ({ entry }) => h("tr", null, h("th", { scope: "row" }, entry.project),
  STOPS.map(([key]) => h("td", { key, className: "num" }, num(entry.stops?.[key] ?? 0))),
  h("td", { className: "wrap" }, h(Recent, { entry })));

const Stops = ({ projects }) => {
  const depth = Math.max(0, ...projects.map((p) => p.depth ?? 0));
  return h(Section, { id: "dt-stops", title: "Stops before any rule ran", aside: `Not counted above: these runs ended before any rule ran · last ${plural(depth, "run")} per project` },
    h("div", { className: "table-wrap" }, h("table", null,
      headings(["Project", ...STOPS.map(([, label]) => label), "Most recent"]),
      h("tbody", null, projects.map((entry) => h(StopRow, { key: entry.project, entry }))))));
};

const Body = ({ data }) => data.projects.length === 0
  ? h("section", { className: "panel" }, h(Empty, null, "No projects are watched yet. Run warden init in a project."))
  : h("div", { className: "stack" }, h(Strengths, { projects: data.projects }), h(Stops, { projects: data.projects }));

export const DeterminismPage = () => {
  const state = useResource("/api/determinism");
  return h("div", { className: "page ref" },
    h(PageHead, { title: "Determinism", sub: "Which strength of rule caught each failure, at each project's last run that reached rules. A deterministic catch is proof; a prose catch is a promise." }),
    h(Held, { state, what: "determinism" }, (data) => h(Body, { data })));
};
