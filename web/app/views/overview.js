import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { Empty, Held, Link, NextAction, PageHead, RunTag, Section } from "./common.js";
import { capColor, projectNames } from "./ring.js";
import { DETAIL_TEXT, alertLabel, displayTime, elapsed, plural, short, trigger } from "../../dashboard-format.js";
import { notPassing, outcome } from "../../run-outcome.js";

const streamOf = (data) => Object.entries(data.runs ?? {})
  .flatMap(([project, runs]) => runs.map((run) => ({ ...run, project })))
  .sort((a, b) => b.at.localeCompare(a.at));

const GROUPS = 12;

const sameKind = (a, b) => a.project === b.project && a.trigger === b.trigger && outcome(a).text === outcome(b).text;

export const groupRuns = (stream) => stream.reduce((groups, run) => {
  const last = groups.at(-1);
  if (last && sameKind(last.runs[0], run)) last.runs.push(run);
  else groups.push({ runs: [run] });
  return groups;
}, []);

const When = ({ runs }) => {
  const [newest] = runs;
  const link = h(Link, { page: "run", params: { project: newest.project, run: newest.run } }, displayTime(newest.at));
  if (runs.length === 1) return link;
  return h("span", { className: "when" }, link, h("small", { className: "repeat" }, ` ×${runs.length} since ${short(runs.at(-1).at)}`));
};

const ActivityRow = ({ group, color }) => {
  const [run] = group.runs;
  return h("tr", null,
    h("td", null, h(When, { runs: group.runs })),
    h("td", { title: run.project }, h("i", { className: "cap", style: { background: color }, "aria-hidden": true }), h("span", { className: "narrow-hide" }, run.project)),
    h("td", { className: "narrow-hide wrap" }, trigger(run), run.tier ? h("small", { className: "repeat tier" }, run.tier) : null),
    h("td", null, h(RunTag, { run })),
    h("td", { className: "num mono narrow-hide" }, elapsed(run.ms)));
};

const HEAD = [["Time"], ["Project"], ["Trigger · tier", "narrow-hide"], ["Outcome"], ["Duration", "num narrow-hide"]];

const ActivityTable = ({ groups, names }) => h("div", { className: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null, HEAD.map(([label, className]) => h("th", { key: label, scope: "col", className }, label)))),
    h("tbody", null, groups.map((group) => h(ActivityRow, { key: `${group.runs[0].project}-${group.runs[0].run}`, group, color: capColor(group.runs[0].project, names) })))));

const Activity = ({ data }) => {
  const stream = streamOf(data);
  const groups = groupRuns(stream).slice(0, GROUPS);
  const shown = groups.reduce((sum, group) => sum + group.runs.length, 0);
  return h(Section, { id: "activity", title: "Live activity", aside: `${plural(shown, "recent run")}, newest first` },
    stream.length === 0 ? h(Empty, null, "No check has run yet. Runs appear here as agents edit and commit.") : h(ActivityTable, { groups, names: projectNames(data.projects) }));
};

const alertGroups = (open) => [...Map.groupBy(open, (alert) => `${alert.project}\u0000${alert.detail}`).values()];

const AlertItem = ({ group }) => {
  const [first] = group;
  return h("li", { className: "needs-item" },
    h("div", { className: "needs-title" },
      h(Link, { page: "project", params: { project: first.project } }, first.project),
      h("strong", null, alertLabel(first.detail)),
      group.length > 1 ? h("span", { className: "count" }, `${group.length} open`) : null),
    h("p", null, DETAIL_TEXT[first.detail] ?? first.file),
    h(NextAction, { text: first.next }));
};

const FailingItem = ({ entry }) => h("li", { className: "needs-item" },
  h("div", { className: "needs-title" },
    h(Link, { page: "project", params: { project: entry.project } }, entry.project),
    h(RunTag, { run: entry.lastRun }),
    h(Link, { page: "run", params: { project: entry.project, run: entry.lastRun.run } }, `Last run ${displayTime(entry.lastRun.at)}`)));

const NeedsYou = ({ data }) => {
  const groups = alertGroups(data.tamper?.open ?? []);
  const failing = data.projects.filter((p) => p.lastRun && notPassing(p.lastRun) && !groups.some((g) => g[0].project === p.project));
  const total = groups.length + failing.length;
  return h(Section, { id: "needs-you", title: "Needs you", aside: total === 0 ? "Nothing open" : plural(total, "item") },
    total === 0 ? h(Empty, null, "Every watched project is quiet. Open alerts and failing runs appear here with their next action.") :
      h("ul", { className: "needs" },
        groups.map((group) => h(AlertItem, { key: `${group[0].project}-${group[0].detail}`, group })),
        failing.map((entry) => h(FailingItem, { key: entry.project, entry }))));
};

export const summary = (data) => {
  const audits = data.projects.filter((p) => p.auditOnly).length;
  return `${plural(data.projects.length - audits, "watched project")}${audits ? ` and ${plural(audits, "published audit")}` : ""}`;
};

export const OverviewPage = () => {
  const state = useResource("/api/overview");
  return h(Held, { state, what: "activity" }, (data) => h("div", { className: "page" },
    h(PageHead, { title: "Ring", sub: summary(data) }),
    h("div", { className: "overview-grid" }, h(Activity, { data }), h(NeedsYou, { data }))));
};
