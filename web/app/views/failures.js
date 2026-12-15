import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { Held, Link, RunTag, Section } from "./common.js";
import { FindingsList } from "./findings.js";
import { ProjectFrame } from "./project.js";
import { alertLabel, checkout, num, pathTail, tierTitle, trigger } from "../../dashboard-format.js";

const Note = ({ children }) => h("p", { className: "empty" }, children);

const Problem = ({ run, project }) => h("li", { className: "needs-item" },
  h("div", { className: "needs-title" }, h(RunTag, { run }), h("strong", null, tierTitle(run)),
    run.run ? h(Link, { page: "run", params: { project, run: run.run } }, "Open run") : null),
  h("p", null, trigger(run), checkout(run) ? h("span", { className: "mono", title: checkout(run) }, ` · ${pathTail(checkout(run))}`) : null),
  run.next ? h("p", { className: "mono" }, run.next) : null);

const Detection = ({ alert }) => h("li", { className: "needs-item" },
  h("strong", null, alertLabel(alert.detail)),
  h("p", { className: "mono" }, `${alert.file} · ${alert.root}`),
  alert.next ? h("p", null, alert.next) : null);

const Failures = ({ data }) => {
  const { project, checked, findings, problems, alerts } = data;
  const current = findings.filter((finding) => !finding.unverified);
  const unverified = findings.filter((finding) => finding.unverified);
  return h("div", { className: "stack" },
    h(Section, { id: "rule-findings", title: "Rule findings", aside: num(current.length) },
      current.length ? h(FindingsList, { findings: current, project }) : h(Note, null, checked ? "No unresolved tracked failures or audit findings in the retained records." : "No check has run for a watched checkout yet.")),
    unverified.length ? h(Section, { id: "unverified", title: "Findings with unverified status", aside: num(unverified.length) },
      h(Note, null, "Warden recorded these findings without evidence that tracks when they clear."), h(FindingsList, { findings: unverified, project })) : null,
    h(Section, { id: "run-problems", title: "Latest run problems", aside: num(problems.length) },
      problems.length ? h("ul", { className: "needs" }, problems.map((run) => h(Problem, { key: run.run ?? run.at, run, project }))) : h(Note, null, "No run problems in the latest recorded attempts.")),
    h(Section, { id: "detections", title: "Open tamper detections", aside: num(alerts.length) },
      alerts.length ? h("ul", { className: "needs" }, alerts.map((alert) => h(Detection, { key: `${alert.root}-${alert.file}-${alert.detail}`, alert }))) : h(Note, null, "No open tamper detections.")));
};

export const FailuresPage = ({ project }) => {
  const state = useResource(`/api/failures?project=${encodeURIComponent(project)}`);
  return h(ProjectFrame, { project, tab: "failures" }, () => h(Held, { state, what: "current failures" }, (data) => h(Failures, { data })));
};
