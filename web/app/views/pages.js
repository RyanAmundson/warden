import { h } from "../h.js";
import { Pending } from "./common.js";
import { useDirectory } from "./ring.js";
import { OverviewPage } from "./overview.js";
import { StatusPage } from "./project.js";
import { RunsPage } from "./runs.js";
import { RunPage } from "./run.js";
import { FailuresPage } from "./failures.js";
import { ProjectsPage } from "./projects.js";
import { TamperPage } from "./tamper.js";
import { DeterminismPage } from "./determinism.js";
import { PackCatalogPage, RuleCatalogPage } from "./catalog.js";
import { AboutPage } from "./about.js";
import { ChecksPage } from "./checks.js";
import { PacksPage } from "./packs.js";
import { SettingsPage } from "./settings.js";
import { RuleStrengthPage, ViolationsPage } from "./policy.js";

const scoped = (Page) => ({ at }) => {
  const directory = useDirectory();
  const project = at.project ?? directory.data?.projects?.[0]?.project;
  if (project === undefined) return directory.data ? h("div", { className: "page" }, h("p", { className: "empty" }, "No projects are watched yet. Run warden init in a project.")) : h(Pending, { what: "projects" });
  return h(Page, { key: project, project, at });
};

const ProjectPage = ({ project, at }) => h(at.params.get("tab") === "checks" ? ChecksPage : StatusPage, { project, at });

export const PAGES = {
  overview: OverviewPage,
  project: scoped(ProjectPage),
  runs: scoped(RunsPage),
  run: scoped(RunPage),
  failures: scoped(FailuresPage),
  projects: ProjectsPage,
  tamper: TamperPage,
  determinism: DeterminismPage,
  "pack-catalog": PackCatalogPage,
  "rule-catalog": RuleCatalogPage,
  about: AboutPage,
  packs: scoped(PacksPage),
  configuration: SettingsPage,
  "rule-strength": scoped(RuleStrengthPage),
  violations: scoped(ViolationsPage),
};
