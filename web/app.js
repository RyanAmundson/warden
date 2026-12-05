import { afterDelay, clockTicks, computed, currentTime, dashboardEvents, heartbeatClock, signalFields } from "./heartbeat.js";
import { api, pageLoaders, pageProjects } from "./dashboard-data.js";
import { bindDashboardControls } from "./dashboard-controls.js";
import { dashboardRoot, drawDashboard, drawHeartbeat, focusPage } from "./bridges/dashboard.js";
import { checkoutPageUnavailable } from "./dashboard-format.js";
import { frozenHtml, renderApp } from "./render.js";

let params;
let page;
let project;
let at;
// Keep the history position so a cancelled Back or Forward can restore the visible page.
const position = () => history.state?.n ?? 0;
let shownAt;
const pageOf = (path) => path.replace(/^\/+|\/+$/g, "") || "overview";
const legacyStrength = (url) => pageOf(url.pathname) === "layers" && url.hash === "#rule-strength";
const routeAddress = (url) => `${url.pathname}${url.search}${legacyStrength(url) || url.hash === "#pack-config" ? url.hash : ""}`;
const routedPage = (url) => {
  const path = pageOf(url.pathname);
  if (path === "configuration" && url.hash === "#pack-config" && params.has("project")) {
    params.set("tab", "checks");
    return "project";
  }
  if (path === "layers") return legacyStrength(url) ? "rule-strength" : "packs";
  if (path === "runs" && params.has("run")) return "run";
  return path;
};
const routedView = (url) => ({ tab: params.get("tab"), alertIndex: 0, root: params.get("root") ?? undefined, run: params.get("run") ?? undefined, outcome: "all", tier: "", file: "", packShortcut: page === "packs" && (url.hash === "#pack-config" || pageOf(url.pathname) === "packs"), paused: false, ruleGroup: "strength", packMessage: undefined, ruleFilters: { pack: params.get("pack") ?? "" }, ruleSort: undefined, ruleSearchComposing: false, expandedRules: new Set() });
const route = (url) => {
  params = new URLSearchParams(url.search);
  page = routedPage(url);
  project = params.get("project") ?? undefined;
  at = routeAddress(url);
  return routedView(url);
};
const root = dashboardRoot();
const view = signalFields({
  ...route(location), packDraft: new Map(), fresh: new Set(), packSaving: false, watchSaving: false,
  packTarget: undefined, watchMessage: undefined, activationError: undefined, activationWork: undefined,
  signingNotice: undefined, signingProject: undefined,
});
if (typeof history.state?.n !== "number") history.replaceState({ n: 0 }, "", location.href);
shownAt = position();
let last = shownAt;
const heartbeat = heartbeatClock(currentTime());
const state = signalFields({
  page, project, health: null, projects: [], data: null, error: null, frozen: "", frozenAt: null,
  now: currentTime(), loadedAt: undefined, streamClosed: false, directoryLoaded: false, view,
});
Object.defineProperty(state, "lost", { enumerable: true, get: heartbeat.lost });
const pageHtml = computed(() => renderApp(state));
const seen = new Set();
let events;
let pending;
let activeLoad;
let refreshQueued = false;
const wantsAnchor = () => location.hash !== "" || view.packShortcut;
let pendingAnchor = wantsAnchor();

const LOAD = pageLoaders(state);

const runIds = (data) => (data.runs?.runs ?? Object.values(data.runs ?? {}).flat()).map((r) => r.run);

const render = (options) => drawDashboard(root, state, false, { ...options, pageHtml });

const goLost = () => {
  if (state.lost) return;
  try {
    state.frozen = state.data || state.error ? frozenHtml(state) : "";
  } catch {
    state.frozen = "";
  }
  state.frozenAt = new Date(currentTime()).toISOString();
  heartbeat.disconnected();
  render();
};

const loadDirectory = async (read, signal) => {
  const [health, { projects }] = await Promise.all([read("/api/health"), read("/api/projects?view=directory")]);
  if (signal.aborted) return;
  state.health = health;
  state.projects = projects;
  state.directoryLoaded = true;
};

const unknownProject = (projects, needsProject) => needsProject && project !== undefined && (page === "project" || projects.length > 0) && !projects.some((p) => p.project === project);
const reportUnknownProject = () => {
  state.data = null;
  heartbeat.recovered();
  state.error = { status: 404, error: `The daemon has no project named ${project}`, next: "pick a project in the sidebar" };
};
const chooseProject = (projects) => {
  if (["overview", "projects", "configuration", "about", "pack-catalog", "rule-catalog"].includes(page)) project = undefined;
  else if (page !== "project" && (project === undefined || !projects.some((p) => p.project === project))) project = projects[0]?.project;
};
const pageUnavailable = (projects, needsProject) => {
  const selected = projects.find((p) => p.project === project);
  return (needsProject && project === undefined) || checkoutPageUnavailable(page, selected);
};
const dropStalePackDraft = (loaded) => {
  if (view.packDraft.size && !view.packSaving && (view.packTarget.project !== project || view.packTarget.root !== loaded.layers?.packSettings?.root)) {
    view.packDraft = new Map();
    view.packMessage = "The selected project policy is unavailable. Your unsaved pack changes were discarded.";
  }
};
const markFresh = (data) => {
  const ids = runIds(data);
  state.view.fresh = new Set(seen.size === 0 ? [] : ids.filter((id) => !seen.has(id)));
  for (const id of ids) seen.add(id);
};
const loadFailure = (cause) => cause.status === undefined ? { error: `This page could not load: ${cause.message}`, next: "reload this page" } : { status: cause.status, ...cause.body };
const invalidateLoad = () => {
  activeLoad?.controller.abort();
  activeLoad = undefined;
};

const load = async (refreshDirectory = true) => {
  invalidateLoad();
  const controller = new AbortController();
  const { signal } = controller;
  const readDirectory = refreshDirectory || !state.directoryLoaded || state.lost;
  const current = { controller, readingDirectory: readDirectory };
  activeLoad = current;
  const read = (path) => api(path, { signal });
  try {
    if (readDirectory) await loadDirectory(read, signal);
    current.readingDirectory = false;
    if (signal.aborted) return;
    const directory = state.projects;
    const needsProject = ["project", "runs", "run", "failures", "rule-strength", "violations"].includes(page);
    if (unknownProject(directory, needsProject)) {
      reportUnknownProject();
      return render();
    }
    chooseProject(directory);
    const projectChanged = state.project !== project;
    state.project = project;
    if (!state.data && !state.lost && (readDirectory || projectChanged)) render();
    const unavailable = pageUnavailable(directory, needsProject);
    const [projects, loaded] = unavailable ? [directory, {}] : await Promise.all([
      pageProjects(read, page, project, directory),
      (LOAD[page] ?? LOAD.overview)(read, directory, project, params),
    ]);
    if (signal.aborted) return;
    const data = { projects, ...loaded };
    dropStalePackDraft(loaded);
    markFresh(data);
    state.data = data;
    state.error = null;
    heartbeat.recovered();
    state.streamClosed = false;
    state.loadedAt = currentTime();
    heartbeat.received(currentTime());
    render();
    if (pendingAnchor) {
      pendingAnchor = false;
      focusPage(root, state, false);
    }
  } catch (cause) {
    if (signal.aborted) return;
    if (cause.network) return goLost();
    heartbeat.recovered();
    state.error = loadFailure(cause);
    render();
  } finally {
    if (activeLoad === current) {
      activeLoad = undefined;
      if (refreshQueued) schedule();
    }
  }
};

// Open a page of this app without reloading, so the event stream stays open.
// Unsaved pack changes are discarded only after the same question beforeunload asks.
const go = (url, push = true) => {
  const { view } = state;
  if (view.packDraft.size || view.packSaving) {
    if (!confirm("Leave this page? Your unsaved pack changes will be lost.")) {
      if (!push) history.go(shownAt - position());
      return;
    }
    view.packDraft = new Map();
  }
  if (push && url.href === location.href) history.replaceState(history.state, "", url.href);
  else if (push) history.pushState({ n: position() + 1 }, "", url.href);
  last = position();
  shownAt = last;
  Object.assign(view, route(url));
  state.page = page;
  state.project = project;
  state.data = null;
  state.error = null;
  state.frozen = "";
  seen.clear();
  pending?.unsubscribe();
  if (state.directoryLoaded && activeLoad?.readingDirectory) refreshQueued = true;
  drawDashboard(root, state, true, { pageHtml });
  const focusedAnchor = focusPage(root, state, true);
  pendingAnchor = wantsAnchor() && !focusedAnchor;
  void load(false);
};

// In-page anchors stay on the current page. The old Rule strength bookmark changes pages.
// Any other Back or Forward opens its address, even while a switch is still loading.
// The browser makes a new entry with no state for a "#" link, after the one it left, so it is numbered here.
window.addEventListener("popstate", () => {
  if (typeof history.state?.n !== "number") history.replaceState({ n: last + 1 }, "", location.href);
  last = position();
  if (routeAddress(location) !== at) go(new URL(location.href), false);
  else shownAt = last;
});

const schedule = () => {
  if (page === "project" && params.get("tab") === "checks" && state.projects.some((entry) => entry.project === project && entry.auditOnly)) {
    refreshQueued = false;
    return;
  }
  if (state.view.paused || state.view.packDraft.size || state.view.packSaving || state.view.watchSaving) return;
  refreshQueued = true;
  if (activeLoad) return;
  pending?.unsubscribe();
  pending = afterDelay(250).subscribe(() => {
    if (activeLoad) return;
    refreshQueued = false;
    void load();
  });
};

const connect = () => {
  events?.unsubscribe();
  events = dashboardEvents("/api/events").subscribe((event) => {
    if (event.type === "open" || event.type === "heartbeat") {
      heartbeat.received(currentTime());
      if (event.type === "heartbeat") {
        const beat = JSON.parse(event.data);
        if (beat && state.health) state.health = { ...state.health, heartbeatAt: beat.at };
      }
      if (state.lost && !activeLoad) void load();
    } else if (event.type === "error") {
      state.streamClosed = event.closed;
      if (event.open) return;
      if (state.lost) render();
      else goLost();
    } else schedule();
  });
};

window.addEventListener("beforeunload", (e) => {
  if (state.view.packDraft.size === 0) return;
  e.preventDefault();
  e.returnValue = "";
});

const leavesToBrowser = (url) => {
  const here = routeAddress(url) === routeAddress(location);
  return url.origin !== location.origin || !(pageOf(url.pathname) in LOAD || ["layers", "configuration"].includes(pageOf(url.pathname))) || (here && url.hash !== "");
};

bindDashboardControls({
  state, view, root, render, load, go, connect, leavesToBrowser,
  cancelRefresh: () => {
    pending?.unsubscribe();
    refreshQueued = false;
  },
  invalidateLoad,
});

const monitorHeartbeat = () => clockTicks(1000).subscribe(() => {
  const stale = state.health?.staleAfterMs ?? 30000;
  if (!state.lost && state.health && heartbeat.isStale(currentTime(), stale)) goLost();
  drawHeartbeat(state.health);
});

let ticks = monitorHeartbeat();
window.addEventListener("pagehide", () => {
  invalidateLoad();
  refreshQueued = false;
  pending?.unsubscribe();
  events?.unsubscribe();
  ticks.unsubscribe();
});
window.addEventListener("pageshow", (event) => {
  if (!event.persisted || !ticks.closed) return;
  ticks = monitorHeartbeat();
  connect();
  load();
});

connect();
render();
void load();
