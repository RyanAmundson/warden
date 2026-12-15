import { h } from "../h.js";
import { summary } from "./overview.js";
import { useResource } from "../bridges/use-resource.js";
import { Empty, Held, Link, NextAction, PageHead, Tag } from "./common.js";
import { Key, TEETH, capColor } from "./key.js";
import { projectNames, ringOrder, useDirectory } from "./ring.js";
import { displayTime, plural, shortRef } from "../../dashboard-format.js";
import { outcome } from "../../run-outcome.js";

export const projectStatus = (p) => {
  if (p.unwired?.length > 0) return { cls: "tamper", text: "Warden unwired" };
  if (p.openAlerts > 0) return { cls: "tamper", text: plural(p.openAlerts, "open alert") };
  if (!p.lastRun) return { cls: "idle", text: "No runs yet" };
  return outcome(p.lastRun);
};

const describe = (p) => {
  if (p.auditOnly) return `Published audit of ${shortRef(p.auditOnly.ref) ?? "main"}`;
  return p.lastRun ? `Last run ${displayTime(p.lastRun.at)}` : "Watching repository";
};

const ProjectRow = ({ entry, color }) => {
  const runs = useResource(`/api/runs?project=${encodeURIComponent(entry.project)}&limit=${TEETH}&view=list`);
  const status = projectStatus(entry);
  return h("li", null, h(Link, { page: "project", params: { project: entry.project }, className: "project-row" },
    h(Key, { color, runs: runs.data?.runs ?? [], label: `${entry.project} key: its last ${TEETH} runs` }),
    h("span", { className: "project-row-name" }, h("strong", null, entry.project), h("span", { className: "muted" }, describe(entry))),
    h(Tag, status)));
};

const Gallery = ({ projects }) => {
  const names = projectNames(projects);
  return h("ul", { className: "project-list" }, ringOrder(projects).map((entry) => h(ProjectRow, { key: entry.project, entry, color: capColor(entry.project, names) })));
};

const NoProjects = () => h("section", { className: "panel" },
  h(Empty, null, "The daemon watches every project that warden init registered, and every project whose checks wrote evidence. It has found none yet."),
  h("div", { className: "pad" }, h(NextAction, { text: "run warden init in a project" })));

export const ProjectsPage = () => {
  const state = useDirectory();
  return h(Held, { state, what: "projects" }, (data) => h("div", { className: "page ref" },
    h(PageHead, { title: "Projects", sub: summary(data) }),
    data.projects.length ? h(Gallery, { projects: data.projects }) : h(NoProjects)));
};
