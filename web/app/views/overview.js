import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { Empty, Held, Link, NextAction, PageHead, RunTag, Section } from "./common.js";
import { capColor, projectNames } from "./ring.js";
import { DETAIL_TEXT, alertLabel, displayTime, ms, plural, trigger } from "../../dashboard-format.js";
import { notPassing } from "../../run-outcome.js";

const streamOf = (data) => Object.entries(data.runs ?? {})
  .flatMap(([project, runs]) => runs.map((run) => ({ ...run, project })))
  .sort((a, b) => b.at.localeCompare(a.at));

const ActivityRow = ({ run, color }) => h("tr", { className: notPassing(run) ? "row-flag" : undefined },
  h("td", null, h(Link, { page: "run", params: { project: run.project, run: run.run } }, displayTime(run.at))),
  h("td", null, h("i", { className: "cap", style: { background: color }, "aria-hidden": true }), run.project),
  h("td", null, trigger(run)),
  h("td", null, run.tier ?? "–"),
  h("td", null, h(RunTag, { run })),
  h("td", { className: "num" }, ms(run.ms)),
  h("td", { className: "clip mono", title: run.next }, run.next ?? ""));

const Activity = ({ data }) => {
  const stream = streamOf(data);
  const names = projectNames(data.projects);
  return h(Section, { id: "activity", title: "Live activity", aside: `${plural(stream.length, "recent run")}, newest first` },
    stream.length === 0 ? h(Empty, null, "No check has run yet. Runs appear here as agents edit and commit.") : h("div", { className: "table-wrap" },
      h("table", null,
        h("thead", null, h("tr", null, ["Time", "Project", "Trigger", "Tier", "Outcome", "ms", "Next action"].map((label) => h("th", { key: label, scope: "col", className: label === "ms" ? "num" : undefined }, label)))),
        h("tbody", null, stream.map((run) => h(ActivityRow, { key: `${run.project}-${run.run}`, run, color: capColor(run.project, names) }))))));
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

const summary = (data) => {
  const audits = data.projects.filter((p) => p.auditOnly).length;
  return `${plural(data.projects.length - audits, "watched project")}${audits ? ` and ${plural(audits, "published audit")}` : ""}`;
};

export const OverviewPage = () => {
  const state = useResource("/api/overview");
  return h(Held, { state, what: "activity" }, (data) => h("div", { className: "page" },
    h(PageHead, { title: "Ring", sub: summary(data) }),
    h("div", { className: "overview-grid" }, h(Activity, { data }), h(NeedsYou, { data }))));
};
