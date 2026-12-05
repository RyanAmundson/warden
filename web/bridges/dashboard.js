import { currentTime } from "../heartbeat.js";
import { pageTitle, renderApp } from "../render.js";
import { beatText } from "../dashboard-shell.js";

const catalogFocusKey = (el) => {
  const row = el.closest(".catalog-entry, .catalog-list > li, .rule-catalog-table tbody tr");
  const container = row ? `#${CSS.escape(row.id)}` : "main";
  return `${container} a[href="${CSS.escape(el.getAttribute("href"))}"]`;
};
const dataFocusKey = (el) => el?.dataset?.outcome
  ? `[data-outcome="${el.dataset.outcome}"]`
  : el?.dataset?.action ? `[data-action="${el.dataset.action}"]` : null;
const elementFocusKey = (el) => el?.tagName === "H1" ? "h1" : el?.id ? `#${CSS.escape(el.id)}` : dataFocusKey(el);
const focusKey = (el) => el?.matches?.(".catalog-grid a, .head a[href='#catalog-adapters'], .about-content a, .rule-catalog-table a")
  ? catalogFocusKey(el)
  : elementFocusKey(el);

const caretOf = (selection) => selection?.selectionStart == null ? null : [selection.selectionStart, selection.selectionEnd, selection.selectionDirection];
const redrawSnapshot = (root, ruleCatalog, page) => {
  const key = focusKey(document.activeElement);
  const caret = caretOf(document.activeElement);
  const playing = root.querySelector("video");
  const openBuckets = page === "pack-catalog" ? [...root.querySelectorAll(".catalog-bucket[open]")].map(({ id }) => id) : [];
  const table = ruleCatalog ? root.querySelector("#rule-table-scroll") : null;
  const ruleScroll = table ? { left: table.scrollLeft, top: table.scrollTop } : null;
  return { key, caret, playing, openBuckets, ruleScroll, ruleCount: ruleCatalog ? root.querySelector("#rule-count") : null };
};
const drawPage = (root, state, pageHtml) => {
  try {
    root.innerHTML = pageHtml();
  } catch (cause) {
    root.innerHTML = renderApp({ ...state, lost: false, error: { error: `This page could not be drawn: ${cause.message}`, next: "reload this page" } });
  }
};
const restoreVideo = (root, playing) => {
  const video = root.querySelector("video");
  if (playing && video?.src === playing.src) video.replaceWith(playing);
};
const reopenBuckets = (root, ids) => {
  for (const id of ids) {
    const bucket = root.querySelector(`#${CSS.escape(id)}`);
    if (bucket) bucket.open = true;
  }
};
const restoreRuleScroll = (root, ruleScroll, reset) => {
  const table = ruleScroll ? root.querySelector("#rule-table-scroll") : null;
  if (!table) return null;
  table.scrollLeft = ruleScroll.left;
  table.scrollTop = reset ? 0 : ruleScroll.top;
  return table;
};
const restoreRuleCount = (root, counted) => {
  const count = counted ? root.querySelector("#rule-count") : null;
  if (!count) return;
  count.replaceWith(counted);
  if (counted.textContent !== count.textContent) counted.textContent = count.textContent;
};
const refocus = (root, { key, caret }, table) => {
  const el = key ? root.querySelector(key) : null;
  if (!el) return;
  // A heading takes focus only after a switch; a redraw must keep it there.
  if (key === "h1") el.tabIndex = -1;
  el.focus(key === "h1" || table ? { preventScroll: true } : undefined);
  if (caret && "setSelectionRange" in el) el.setSelectionRange(...caret);
};

export const dashboardRoot = () => document.getElementById("app");

export const drawDashboard = (root, state, navigating, { resetRuleScroll = false, pageHtml }) => {
  if (state.view.ruleSearchComposing) return;
  state.now = currentTime();
  const snapshot = redrawSnapshot(root, state.page === "rule-catalog" && !navigating, state.page);
  drawPage(root, state, pageHtml);
  restoreVideo(root, snapshot.playing);
  reopenBuckets(root, snapshot.openBuckets);
  const table = restoreRuleScroll(root, snapshot.ruleScroll, resetRuleScroll);
  restoreRuleCount(root, snapshot.ruleCount);
  document.title = pageTitle(state);
  refocus(root, snapshot, table);
};

const arriveCatalogRow = (root, page, fragment) => page === "pack-catalog" && fragment
  ? [...root.querySelectorAll(".catalog-grid [id]")].find((row) => encodeURIComponent(row.id) === fragment)
  : null;
const arrivePack = (page, view) => page === "packs"
  ? document.getElementById(location.hash.startsWith("#pack-info-") ? location.hash.slice(1) : view.packShortcut ? "pack-config" : "")
  : location.hash === "#project-alerts" ? document.getElementById("project-alerts") : null;
const arriveTarget = (root, page, view, fragment) => {
  const row = arriveCatalogRow(root, page, fragment);
  const pack = arrivePack(page, view);
  const timing = page === "about" && fragment === "check-timing" ? document.getElementById(fragment) : null;
  return row ?? timing ?? pack;
};
const arriveHeading = (root) => {
  const heading = root.querySelector("h1") ?? root.querySelector("main");
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  window.scrollTo(0, 0);
};
// After an in-page navigation, show the new page the way a fresh load would: at the top, with focus on its heading.
export const focusPage = (root, state, navigating) => {
  const target = arriveTarget(root, state.page, state.view, location.hash.slice(1));
  if (target) {
    target.focus({ preventScroll: true });
    target.scrollIntoView();
    return true;
  }
  if (navigating) arriveHeading(root);
  return false;
};

export const focusSigning = () => (document.querySelector("#pack-signing button:not(:disabled)") ?? document.querySelector("#pack-collection-folders"))?.focus();

export const expandRule = (el, view) => {
  const key = el.dataset.ruleExpand;
  const detail = document.getElementById(`${key}-detail`);
  const expanded = !view.expandedRules.has(key);
  const rules = new Set(view.expandedRules);
  if (expanded) rules.add(key);
  else rules.delete(key);
  view.expandedRules = rules;
  el.setAttribute("aria-expanded", String(expanded));
  detail.hidden = !expanded;
};

export const drawHeartbeat = (health) => {
  const beat = document.getElementById("beat");
  if (beat) beat.textContent = beatText(health, currentTime());
};
