import { useState } from "react";
import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { Empty, Held, Link, RunTag, Section } from "./common.js";
import { ProjectFrame } from "./project.js";
import { displayTime, ms, num, pathTail, plural, shortRef, trigger } from "../../dashboard-format.js";
import { notPassing, passed } from "../../run-outcome.js";

const OUTCOMES = [["all", "All"], ["pass", "Passed"], ["not", "Not passing"]];

const TIERS = ["edit", "commit", "boundary"];

const changedFiles = (run) => [run.file ?? "", ...(run.searchFiles ?? (run.failures ?? []).map((f) => f.file))];

const matchesOutcome = (run, outcome) => (outcome === "pass" ? passed(run) : outcome === "not" ? notPassing(run) : true);

export const filterRuns = (runs, { outcome, tier, file }) => runs.filter((run) => matchesOutcome(run, outcome)
  && (!tier || run.tier === tier)
  && (!file || changedFiles(run).some((name) => name?.includes(file))));

const source = (run) => shortRef(run.ref) ?? (run.root ?? run.attemptedRoot ? pathTail(run.root ?? run.attemptedRoot) : undefined);

const RunRow = ({ run, project }) => h("tr", { className: notPassing(run) ? "row-flag" : undefined },
  h("td", null, run.run ? h(Link, { page: "run", params: { project, run: run.run } }, displayTime(run.at)) : displayTime(run.at)),
  h("td", null, trigger(run), source(run) ? h("div", { className: "mono muted" }, source(run)) : null),
  h("td", null, run.tier ?? "–"),
  h("td", null, h(RunTag, { run })),
  h("td", { className: "num" }, ms(run.ms)),
  h("td", { className: "clip mono", title: run.next }, run.next ?? (notPassing(run) ? "–" : "Nothing to do")));

const Filters = ({ filters, setFilters, runs }) => {
  const counts = { all: runs.length, pass: runs.filter(passed).length, not: runs.filter(notPassing).length };
  const set = (change) => setFilters({ ...filters, ...change });
  return h("div", { className: "filters" },
    h("div", { className: "segmented", role: "group", "aria-label": "Outcome" }, OUTCOMES.map(([id, label]) => h("button", {
      key: id, type: "button", "aria-pressed": filters.outcome === id, onClick: () => set({ outcome: id }),
    }, `${label} ${num(counts[id])}`))),
    h("label", null, h("span", null, "Tier"), h("select", { value: filters.tier, onChange: (e) => set({ tier: e.target.value }) },
      h("option", { value: "" }, "Every tier"), TIERS.map((tier) => h("option", { key: tier, value: tier }, tier)))),
    h("label", null, h("span", null, "File"), h("input", { type: "search", value: filters.file, placeholder: "src/cli/view.ts", onChange: (e) => set({ file: e.target.value }) })));
};

const RunTable = ({ data, project }) => {
  const [filters, setFilters] = useState({ outcome: "all", tier: "", file: "" });
  const shown = filterRuns(data.runs, filters);
  return h("div", { className: "stack" },
    h(Filters, { filters, setFilters, runs: data.runs }),
    h(Section, { id: "run-list", title: "Runs, newest first", aside: `${plural(shown.length, "run")} shown of ${num(data.runs.length)}` },
      shown.length === 0 ? h(Empty, null, "No run matches these filters.") : h("div", { className: "table-wrap" }, h("table", null,
        h("thead", null, h("tr", null, ["Time", "Trigger", "Tier", "Outcome", "ms", "Next action"].map((label) => h("th", { key: label, scope: "col", className: label === "ms" ? "num" : undefined }, label)))),
        h("tbody", null, shown.map((run) => h(RunRow, { key: run.run ?? run.at, run, project })))))));
};

export const RunsPage = ({ project }) => {
  const state = useResource(`/api/runs?project=${encodeURIComponent(project)}&limit=100&view=list`);
  return h(ProjectFrame, { project, tab: "runs" }, () => h(Held, { state, what: "runs" }, (data) => h(RunTable, { data, project })));
};
