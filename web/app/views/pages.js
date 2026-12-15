import { h } from "../h.js";
import { Pending } from "./common.js";
import { useDirectory } from "./ring.js";
import { OverviewPage } from "./overview.js";
import { StatusPage } from "./project.js";
import { RunsPage } from "./runs.js";
import { RunPage } from "./run.js";
import { FailuresPage } from "./failures.js";

const scoped = (Page) => ({ at }) => {
  const directory = useDirectory();
  const project = at.project ?? directory.data?.projects?.[0]?.project;
  if (project === undefined) return directory.data ? h("div", { className: "page" }, h("p", { className: "empty" }, "No projects are watched yet. Run warden init in a project.")) : h(Pending, { what: "projects" });
  return h(Page, { key: project, project, at });
};

const ProjectPage = ({ project, at }) => h(StatusPage, { project, at });

export const PAGES = {
  overview: OverviewPage,
  project: scoped(ProjectPage),
  runs: scoped(RunsPage),
  run: scoped(RunPage),
  failures: scoped(FailuresPage),
};
