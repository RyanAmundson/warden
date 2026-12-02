import { overviewPage, runsPage } from "./run-list.js";
import { apiError, pageHeading, projectsPage, selectedProject } from "./dashboard-shell.js";
import { projectPage } from "./project-checks.js";
import { configurationPage, packsPage } from "./pack-settings.js";
import { aboutPage } from "./about.js";
import { packCatalogPage } from "./pack-catalog.js";
import { ruleCatalogPage } from "./rule-catalog.js";
import { runPage } from "./run-detail.js";
import { failuresPage } from "./run-findings.js";
import { determinismPage, ruleStrengthPage, tamperPage, violationsPage } from "./policy-results.js";
import { PAGES, auditRefLabel, checkoutPageUnavailable, esc, href } from "./dashboard-format.js";

const RENDER = { overview: overviewPage, projects: projectsPage, project: projectPage, configuration: configurationPage, about: aboutPage, "pack-catalog": packCatalogPage, "rule-catalog": ruleCatalogPage, runs: runsPage, run: runPage, failures: failuresPage, packs: packsPage, "rule-strength": ruleStrengthPage, violations: violationsPage, determinism: determinismPage, tamper: tamperPage };

export const mainHtml = (state) => {
  if (state.error) return apiError(state.error);
  if (!state.data) return '<p class="muted">Loading…</p>';
  const selected = selectedProject(state);
  if (checkoutPageUnavailable(state.page, selected)) {
    return `${pageHeading(`${PAGES[state.page]} · ${esc(selected.project)}`, `Automatic audit · ${auditRefLabel(selected.auditOnly)}`)}
<section class="mod" aria-labelledby="checkout-page-unavailable"><div class="modh"><h2 class="h2" id="checkout-page-unavailable">Watched checkout required</h2></div><p class="pad muted">This project has a published audit and 0 watched checkouts.</p><div class="project-links"><a href="${href("failures", { project: selected.project })}">Current failures</a><a href="${href("runs", { project: selected.project })}">Run history</a></div></section>`;
  }
  return (RENDER[state.page] ?? overviewPage)(state);
};
