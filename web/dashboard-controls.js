import { afterDelay } from "./heartbeat.js";
import { q } from "./dashboard-data.js";
import { expandRule } from "./bridges/dashboard.js";
import { changePublishedPack, saveWatchChange, submitSettings } from "./settings-actions.js";

const scrollFocusedCell = (event) => {
  if (event.key !== "Tab") return;
  const cell = event.target.closest(".rule-catalog-table thead th:not(:first-child), .rule-catalog-row td");
  if (!cell) return;
  const table = cell.closest(".rule-catalog-table");
  const start = table.querySelector("thead th").getBoundingClientRect().right;
  const end = table.getBoundingClientRect().left + table.clientWidth;
  const bounds = cell.getBoundingClientRect();
  // Native focus scrolling can leave part of the active cell behind the pinned column.
  if (bounds.left < start || bounds.width > end - start) {
    table.scrollLeft += bounds.left - start;
  } else if (bounds.right > end) {
    table.scrollLeft += bounds.right - end;
  }
};

const clickedLink = (e) => {
  const modified = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
  const link = e.target.closest("a[href]") ?? (!modified && !window.getSelection?.()?.toString()
    ? e.target.closest("tr[data-run-row]")?.querySelector("a.run-link")
    : null);
  return { link, modified };
};
const showAlert = (app, el) => {
  const { view, render } = app;
  view.alertIndex = Number(el.dataset.index);
  return render();
};
const clickCopy = async (el) => {
  await navigator.clipboard.writeText(el.dataset.copy);
  const label = el.textContent;
  el.textContent = "Copied";
  afterDelay(1500).subscribe(() => (el.textContent = label));
};
const clickSort = (app, el) => {
  const { view, render } = app;
  const key = el.dataset.ruleSort;
  const current = view.ruleSort ?? { key: "name", direction: "ascending" };
  view.ruleSort = { key, direction: current.key === key && current.direction === "ascending" ? "descending" : "ascending" };
  return render({ resetRuleScroll: true });
};
const clearRuleFilters = (app) => {
  const { view, render, root } = app;
  view.ruleFilters = {};
  render({ resetRuleScroll: true });
  root.querySelector("#rule-search")?.focus();
};
const discardPacks = (app) => {
  const { view, load } = app;
  view.packDraft = new Map();
  view.packMessage = undefined;
  return load();
};
const togglePause = (app) => {
  const { view, render, load, cancelRefresh } = app;
  view.paused = !view.paused;
  if (view.paused) {
    cancelRefresh();
    return render();
  }
  return load();
};
const clickButton = (app, el) => {
  const { view } = app;
  if (el.dataset.alert) return showAlert(app, el);
  if (el.dataset.packSetup) return app.togglePackSetup(el.dataset.packSetup);
  if (el.dataset.watch) return saveWatchChange(app, { project: el.dataset.watch, watching: el.dataset.watching === "true" });
  if (el.dataset.copy !== undefined) return clickCopy(el);
  if (el.dataset.ruleExpand) return expandRule(el, view);
  if (el.dataset.ruleSort) return clickSort(app, el);
  return clickViewControl(app, el);
};
const clickViewControl = (app, el) => {
  const { view, render, connect, load } = app;
  if (el.dataset.action === "clear-rule-filters") return clearRuleFilters(app);
  if (el.dataset.ruleGroup) {
    view.ruleGroup = el.dataset.ruleGroup;
    return render();
  }
  if (el.dataset.outcome) {
    view.outcome = el.dataset.outcome;
    return render();
  }
  if (el.dataset.action === "discard-packs") return discardPacks(app);
  if (el.dataset.action === "pause") return togglePause(app);
  if (el.dataset.action === "reconnect") {
    connect();
    load();
  }
};

const onClick = async (app, e) => {
  const { leavesToBrowser, go } = app;
  const { link, modified } = clickedLink(e);
  if (link && e.button === 0 && !modified && !link.target && !link.hasAttribute("download")) {
    const url = new URL(link.href);
    if (leavesToBrowser(url)) return;
    e.preventDefault();
    return go(url);
  }
  const el = e.target.closest("button");
  if (el) return clickButton(app, el);
};

const startPackDraft = (app, checkout, revision) => {
  const { cancelRefresh, view, state, invalidateLoad } = app;
  cancelRefresh();
  view.packTarget = { project: state.project, root: checkout, revision };
  invalidateLoad();
};
const activatePack = (app, el, settings) => {
  const { state } = app;
  const { revision } = settings;
  if (el.dataset.pack !== settings.activatablePack || state.data.activation?.stage) return;
  void changePublishedPack(app, "packs", { revision, changes: [{ id: el.dataset.pack, enabled: el.checked }] }, "Preparing Collection Folders…");
};
const draftPack = (app, el, { checkout, revision, packs }) => {
  const { view, render } = app;
  if (view.packDraft.size === 0) startPackDraft(app, checkout, revision);
  const saved = packs.find((pack) => pack.id === el.dataset.pack);
  const draft = new Map(view.packDraft);
  if (el.checked === saved.on) draft.delete(saved.id);
  else draft.set(saved.id, el.checked);
  view.packDraft = draft;
  view.packMessage = undefined;
  render();
};
const changeCheckout = (app, el) => {
  const { state, go, view } = app;
  const path = state.page === "packs" ? "configuration" : state.page;
  go(new URL(`/${path}?project=${q(state.project)}&root=${q(el.value)}${view.packShortcut ? "#pack-config" : ""}`, location.href));
};
const onChange = (app, e) => {
  const { view, render, state } = app;
  const el = e.target;
  if (el.dataset.ruleFilter) {
    view.ruleFilters = { ...view.ruleFilters, [el.dataset.ruleFilter]: el.value };
    return render({ resetRuleScroll: true });
  }
  if (el.dataset.nav === "checkout") changeCheckout(app, el);
  if (el.dataset.pack !== undefined) {
    const settings = state.data.checks ?? state.data.layers.packSettings;
    const { root: checkout, revision, packs } = settings;
    if (settings.needsSignature) return activatePack(app, el, settings);
    draftPack(app, el, { checkout, revision, packs });
  }
  if (el.dataset.action === "tier") {
    view.tier = el.value;
    render();
  }
};

const searchRules = (app, { target }) => {
  const { view, render } = app;
  view.ruleFilters = { ...view.ruleFilters, query: target.value };
  render({ resetRuleScroll: true });
};

const startComposition = (app, e) => {
  const { view } = app;
  if (e.target.id === "rule-search") view.ruleSearchComposing = true;
};

const finishComposition = (app, e) => {
  const { view, render } = app;
  if (e.target.id !== "rule-search") return;
  view.ruleSearchComposing = false;
  if (e.target.value !== view.ruleFilters.query) searchRules(app, e);
  else render();
};

const onInput = (app, e) => {
  const { view, render } = app;
  if (e.target.id === "rule-search") {
    if (!e.isComposing && e.target.value !== view.ruleFilters.query) searchRules(app, e);
    return;
  }
  if (e.target.dataset.action !== "file") return;
  view.file = e.target.value;
  render();
};

export function bindDashboardControls(app) {
  app.root.addEventListener("submit", (e) => submitSettings(app, e));
  app.root.addEventListener("keyup", (e) => scrollFocusedCell(e));
  app.root.addEventListener("click", (e) => onClick(app, e));
  app.root.addEventListener("change", (e) => onChange(app, e));
  app.root.addEventListener("compositionstart", (e) => startComposition(app, e));
  app.root.addEventListener("compositionend", (e) => finishComposition(app, e));
  app.root.addEventListener("input", (e) => onInput(app, e));
}
