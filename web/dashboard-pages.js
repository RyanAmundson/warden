import { overviewPage, runsPage } from "./run-list.js";
import { apiError, pageHeading, projectsPage, selectedProject } from "./dashboard-shell.js";
import { projectHeader, projectPage } from "./project-checks.js";
import { configurationPage, packsPage } from "./pack-settings.js";
import { aboutPage } from "./about.js";
import { packCatalogPage } from "./pack-catalog.js";
import { ruleCatalogPage } from "./rule-catalog.js";
import { runPage } from "./run-detail.js";
import { failuresPage } from "./run-findings.js";
import { determinismPage, ruleStrengthPage, tamperPage, violationsPage } from "./policy-results.js";
import { PAGES, PROJECT_PAGES, auditRefLabel, checkoutPageUnavailable, esc, href } from "./dashboard-format.js";

const RENDER = { overview: overviewPage, projects: projectsPage, project: projectPage, configuration: configurationPage, about: aboutPage, "pack-catalog": packCatalogPage, "rule-catalog": ruleCatalogPage, runs: runsPage, run: runPage, failures: failuresPage, packs: packsPage, "rule-strength": ruleStrengthPage, violations: violationsPage, determinism: determinismPage, tamper: tamperPage };

export const routeHeading = (state) => {
  const { page, project, view } = state;
  if (page === "project" && project) {
    const selected = selectedProject(state);
    return state.directoryLoaded && !selected
      ? pageHeading(esc(project), "")
      : projectHeader(project, view.tab === "checks" ? "checks" : "status", selected);
  }
  const title = page === "run" ? "Run details" : page === "packs" ? "Configuration" : PAGES[page] ?? "Overview";
  return pageHeading(project && PROJECT_PAGES.has(page) && page !== "packs" ? `${title} · ${esc(project)}` : title, "");
};

export const mainHtml = (state) => {
  if (state.error) return `${routeHeading(state)}${apiError(state.error)}`;
  if (state.page === "about") return aboutPage();
  if (!state.data) return `${routeHeading(state)}<p class="muted" role="status">Loading page data…</p>`;
  const selected = selectedProject(state);
  if (checkoutPageUnavailable(state.page, selected)) {
    return `${pageHeading(`${PAGES[state.page]} · ${esc(selected.project)}`, `Automatic audit · ${auditRefLabel(selected.auditOnly)}`)}
<section class="mod" aria-labelledby="checkout-page-unavailable"><div class="modh"><h2 class="h2" id="checkout-page-unavailable">Watched checkout required</h2></div><p class="pad muted">This project has a published audit and 0 watched checkouts.</p><div class="project-links"><a href="${href("failures", { project: selected.project })}">Current failures</a><a href="${href("runs", { project: selected.project })}">Run history</a></div></section>`;
  }
  return (RENDER[state.page] ?? overviewPage)(state);
};
