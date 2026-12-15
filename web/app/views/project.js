import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { Empty, Held, Link, NextAction, PageHead, RunTag, Section, Tag } from "./common.js";
import { Key, TEETH, capColor } from "./key.js";
import { needsYou, projectNames, useDirectory } from "./ring.js";
import { CheckoutSwitcher, ComparedTag } from "./checkouts.js";
import { DETAIL_TEXT, UNWIRED_EFFECT, alertLabel, displayTime, mainAuditRuns, plural, shortRef } from "../../dashboard-format.js";

const q = encodeURIComponent;

const TABS = [["project", "Status"], ["runs", "Runs"], ["failures", "Current failures"], ["checks", "Checks"], ["violations", "Violations"], ["rule-strength", "Rule strength"]];

const CHECKOUT_ONLY = new Set(["violations", "rule-strength"]);

const tabParams = (id, project) => (id === "checks" ? { project, tab: "checks" } : { project });

const tabPage = (id) => (id === "checks" ? "project" : id);

const ProjectTabs = ({ project, tab, auditOnly }) => h("nav", { className: "tabs", "aria-label": "Project pages" },
  TABS.filter(([id]) => !(auditOnly && CHECKOUT_ONLY.has(id))).map(([id, label]) => h(Link, {
    key: id, page: tabPage(id), params: tabParams(id, project), ...(id === tab ? { "aria-current": "page" } : {}),
  }, label)));

export const projectEntry = (directory, project) => directory.data?.projects?.find((p) => p.project === project);

const describe = (entry) => {
  if (entry?.auditOnly) return `Published audit of ${shortRef(entry.auditOnly.ref) ?? "main"}`;
  if (entry?.lastRun) return `Last run ${displayTime(entry.lastRun.at)}`;
  return "Watched project";
};

const BigKey = ({ project, names }) => {
  const runs = useResource(`/api/runs?project=${q(project)}&limit=${TEETH}&view=list`);
  return h("div", { className: "big-key" }, h(Key, { color: capColor(project, names), runs: runs.data?.runs ?? [], label: `${project} key: its last ${TEETH} runs` }));
};

const UnwiredBanner = ({ entry }) => {
  const first = entry?.unwired?.[0];
  if (first === undefined) return null;
  return h("section", { className: "alert-banner", role: "alert" },
    h("div", { className: "banner-title" }, h(Tag, { cls: "tamper", text: "Warden unwired" }), h("h2", null, `Warden is unwired in ${entry.project}`)),
    h("p", null, `${DETAIL_TEXT[first.detail] ?? first.detail} ${UNWIRED_EFFECT[first.detail] ?? ""} This is a setup problem, not a rule failure.`),
    h(NextAction, { text: first.next }));
};

export const ProjectFrame = ({ project, tab, title, children }) => {
  const directory = useDirectory();
  const entry = projectEntry(directory, project);
  if (directory.data && !entry) return h("div", { className: "page" }, h(PageHead, { title: project, sub: `The daemon watches no project named ${project}.` }), h(NextAction, { text: "pick a project in the sidebar" }));
  const names = projectNames(directory.data?.projects ?? []);
  return h("div", { className: "page" },
    h("header", { className: "project-head" },
      h(BigKey, { project, names }),
      h("div", null, h("h1", null, title ?? project), h("p", { className: "sub" }, describe(entry)),
        entry && needsYou(entry) ? h(Tag, { cls: "tamper", text: plural(entry.openAlerts, "open alert") }) : null)),
    h(ProjectTabs, { project, tab, auditOnly: Boolean(entry?.auditOnly) }),
    h(UnwiredBanner, { entry }),
    children(entry));
};

const AlertList = ({ data }) => (data.alerts ?? []).length === 0
  ? h(Empty, null, "No open tamper detections.")
  : h("ul", { className: "needs" }, data.alerts.map((alert) => h("li", { key: `${alert.repo}-${alert.file}-${alert.detail}`, className: "needs-item" },
    h("div", { className: "needs-title" }, h("strong", null, alertLabel(alert.detail)), h("span", { className: "mono muted" }, alert.file)),
    h("p", null, DETAIL_TEXT[alert.detail] ?? ""),
    h(NextAction, { text: alert.next }))));

const Alerts = ({ project }) => {
  const state = useResource(`/api/project-alerts?project=${q(project)}`);
  return h(Section, { id: "project-alerts", title: "Open alerts", aside: h(Link, { page: "failures", params: { project } }, "Current failures") },
    h(Held, { state, what: "alerts" }, (data) => h(AlertList, { data })));
};

const AuditRuns = ({ project }) => {
  const state = useResource(`/api/projects?project=${q(project)}&view=status`);
  const entry = state.data?.projects?.find((p) => p.project === project);
  const audits = entry ? mainAuditRuns(entry) : [];
  if (audits.length === 0) return null;
  return h(Section, { id: "latest-audit", title: "Latest scheduled audit", aside: shortRef(audits[0].ref) ?? "main" },
    h("ul", { className: "inline-list" }, audits.map((run) => h("li", { key: run.run ?? run.at },
      h(Link, { page: "run", params: { project, run: run.run } }, `${run.tier ?? "Audit"} audit`), " ", h(RunTag, { run })))));
};

const checkStatus = (rule, result, needs) => {
  if (!isAutomated(rule)) return { cls: "idle", text: rule.kind === "instruction" ? "Written guidance" : "No automated check" };
  if (needs) return { cls: "err", text: "Waiting" };
  if (!result) return { cls: "idle", text: "No run recorded" };
  return { cls: result.status === "Passed" ? "pass" : "err", text: result.status };
};

const isAutomated = (rule) => rule.kind !== "instruction" && rule.runs.length > 0;

const CheckRow = ({ rule, result, needs, project, mainResults }) => h("li", { className: "check-row" },
  h("div", null, h("strong", { title: rule.id }, rule.name), h("p", null, rule.statement), needs ? h("p", { className: "needs-note" }, `Needs ${needs}`) : null),
  h("div", { className: "check-result" }, h(Tag, checkStatus(rule, result, needs)),
    mainResults && isAutomated(rule) ? h(ComparedTag, { here: result, main: mainResults[rule.id] }) : null,
    result?.run ? h(Link, { page: "run", params: { project, run: result.run } }, "Last result") : null));

const PackChecks = ({ checks, id, project }) => {
  const details = checks.details.find((entry) => entry.id === id);
  return h(Section, { id: `pack-${id}`, title: id, aside: `${plural(details.checks.length, "check")}` },
    details.checks.length === 0 ? h(Empty, null, "This pack has no checks.") : h("ul", { className: "check-list" }, details.checks.map((rule) => h(CheckRow, {
      key: rule.id, rule, project, result: Object.hasOwn(checks.results, rule.id) ? checks.results[rule.id] : undefined, needs: checks.waiting?.[rule.id], mainResults: checks.mainResults,
    }))));
};

const EnabledPacks = ({ checks, project }) => {
  const on = checks.packs.filter((pack) => pack.on);
  return on.length === 0 ? h(Empty, null, "No packs are enabled.") : h("div", { className: "stack" }, on.map((pack) => h(PackChecks, { key: pack.id, checks, id: pack.id, project })));
};

const statusChecks = (project, root) => `/api/project-checks?project=${q(project)}&view=status${root ? `&root=${q(root)}` : ""}`;

const StatusBody = ({ project, root }) => {
  const state = useResource(statusChecks(project, root));
  return h("div", { className: "stack" },
    state.data ? h(CheckoutSwitcher, { checks: state.data, project }) : null,
    h(Alerts, { project }),
    h(AuditRuns, { project }),
    h(Held, { state, what: "enabled checks" }, (checks) => h(EnabledPacks, { checks, project })));
};

export const StatusPage = ({ project, at }) => h(ProjectFrame, { project, tab: "project" }, () => h(StatusBody, { project, root: at?.params.get("root") ?? undefined }));
