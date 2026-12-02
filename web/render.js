import { withoutActions } from "./render-mode.js";
import { overviewPage, runsPage } from "./run-list.js";
import { apiError, pageHeading, lostBanner, projectsPage, selectedProject, sidebar } from "./dashboard-shell.js";
import { projectPage } from "./project-checks.js";
import { configurationPage, packsPage } from "./pack-settings.js";
import { aboutPage } from "./about.js";
import { packCatalogPage } from "./pack-catalog.js";
import { ruleCatalogPage } from "./rule-catalog.js";
import { runPage } from "./run-detail.js";
import { failuresPage } from "./run-findings.js";
import { determinismPage, ruleStrengthPage, tamperPage, violationsPage } from "./policy-results.js";
import { PAGES, auditRefLabel, checkoutPageUnavailable, esc, href } from "./dashboard-format.js";

export { PAGES, STEPS, checkoutPageUnavailable, displayTime as clock, esc } from "./dashboard-format.js";
export { apiError, beatText, durationBar, emptyState, lostBanner, projectStatus, unwiredBanner } from "./dashboard-shell.js";
export { packsPage, weakest } from "./pack-settings.js";
export { determinismPage, ruleStrengthPage, share, tamperPage, violationsPage } from "./policy-results.js";
export { checklist } from "./run-checks.js";
export { runPage, streakOf } from "./run-detail.js";
export { failuresPage } from "./run-findings.js";
export { filterRuns, overviewPage, runsPage } from "./run-list.js";
export { notPassing, outcome, passed, stoppedAt } from "./run-outcome.js";

const RENDER = { overview: overviewPage, projects: projectsPage, project: projectPage, configuration: configurationPage, about: aboutPage, "pack-catalog": packCatalogPage, "rule-catalog": ruleCatalogPage, runs: runsPage, run: runPage, failures: failuresPage, packs: packsPage, "rule-strength": ruleStrengthPage, violations: violationsPage, determinism: determinismPage, tamper: tamperPage };

export const pageTitle = (state) => `${state.page === "run" ? "Run" : state.page === "project" && state.project ? state.project : state.page === "packs" ? "Configuration" : (PAGES[state.page] ?? "Warden")} · Warden`;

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

export const renderApp = (state) => {
  const body = state.lost ? `${lostBanner(state)}<div class="frozen" inert style="display:flex;flex-direction:column;gap:16px">${state.frozen ?? ""}</div>` : mainHtml(state);
  return `<div class="shell">${sidebar(state)}<main class="main" id="main">${body}</main></div>`;
};

export const frozenHtml = (state) => withoutActions(() => mainHtml(state));
