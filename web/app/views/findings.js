import { h } from "../h.js";
import { Link } from "./common.js";
import { pathTail, short, shortRef, trigger } from "../../dashboard-format.js";

const location = (file, line) => (file ? `${file}${line > 0 ? `:${line}` : ""}` : "Project-wide");

const SourceRun = ({ source, project }) => {
  const label = `${new Date(source.at).toLocaleDateString()} ${short(source.at)} · ${source.tier ?? "Run"}`;
  return h("div", { className: "finding-source" },
    source.run ? h(Link, { page: "run", params: { project, run: source.run } }, label) : label,
    h("div", { className: "muted" }, [trigger(source), shortRef(source.ref)].filter(Boolean).join(" · ")),
    source.root ? h("div", { className: "mono muted", title: source.root }, pathTail(source.root)) : null);
};

const Finding = ({ finding, project, details }) => {
  const detail = Object.hasOwn(details, finding.guardrail) ? details[finding.guardrail] : undefined;
  return h("li", { className: "finding" },
    h("div", null, h("div", { className: "mono" }, location(finding.file, finding.line)), finding.doThis ? h("p", null, finding.doThis) : null),
    h("div", null, detail ? h("strong", { title: finding.guardrail }, detail.name) : h("span", { className: "mono" }, finding.guardrail),
      finding.practice && !detail ? h("p", null, finding.practice) : null),
    project && finding.source ? h(SourceRun, { source: finding.source, project }) : null);
};

export const FindingsList = ({ findings, project, details = {} }) => h("ul", { className: `findings${project ? " with-source" : ""}`, "aria-label": "Rule findings" },
  findings.map((finding, index) => h(Finding, { key: `${finding.guardrail}-${finding.file}-${finding.line}-${index}`, finding, project, details })));
