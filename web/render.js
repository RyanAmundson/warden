import { withoutActions } from "./render-mode.js";
import { PAGES } from "./dashboard-format.js";
import { lostBanner, sidebar } from "./dashboard-shell.js";
import { mainHtml, routeHeading } from "./dashboard-pages.js";

export { mainHtml } from "./dashboard-pages.js";
export { PAGES, STEPS, checkoutPageUnavailable, displayTime as clock, esc } from "./dashboard-format.js";
export { apiError, beatText, durationBar, emptyState, lostBanner, projectStatus, unwiredBanner } from "./dashboard-shell.js";
export { packsPage, weakest } from "./pack-settings.js";
export { determinismPage, ruleStrengthPage, share, tamperPage, violationsPage } from "./policy-results.js";
export { checklist } from "./run-checks.js";
export { runPage, streakOf } from "./run-detail.js";
export { failuresPage } from "./run-findings.js";
export { filterRuns, overviewPage, runsPage } from "./run-list.js";
export { notPassing, outcome, passed, stoppedAt } from "./run-outcome.js";

export const pageTitle = (state) => `${state.page === "run" ? "Run" : state.page === "project" && state.project ? state.project : state.page === "packs" ? "Configuration" : (PAGES[state.page] ?? "Warden")} · Warden`;

export const renderApp = (state) => {
  const body = state.lost ? offlineHtml(state) : mainHtml(state);
  return `<div class="shell">${sidebar(state)}<main class="main" id="main">${body}</main></div>`;
};

const offlineHtml = (state) => state.frozen
  ? `${lostBanner(state)}<div class="frozen" inert style="display:flex;flex-direction:column;gap:16px">${state.frozen}</div>`
  : `${withoutActions(() => routeHeading(state))}${lostBanner(state)}`;

export const frozenHtml = (state) => withoutActions(() => mainHtml(state));
