import { afterDelay, clockTicks, computed, currentTime, heartbeatClock, signalFields } from "./heartbeat.js";
import { acceptsProjectUpdate, api, pageContents, pageLoaders } from "./dashboard-data.js";
import { dashboardLive } from "./dashboard-live.js";
import { dashboardRoute, pageOf, routeAddress } from "./dashboard-route.js";
import { packSetupRequests } from "./pack-setup.js";
import { bindDashboardControls } from "./dashboard-controls.js";
import { dashboardRoot, drawDashboard, drawHeartbeat, focusPage } from "./bridges/dashboard.js";
import { checkoutPageUnavailable } from "./dashboard-format.js";
import { frozenHtml, renderApp } from "./render.js";

let params;
let page;
let project;
let at;
const position = () => history.state?.n ?? 0;
let shownAt;
const route = (url) => {
  const next = dashboardRoute(url);
  ({ params, page, project, address: at } = next);
  return next.view;
};
const root = dashboardRoot();
const view = signalFields({
  ...route(location), packDraft: new Map(), fresh: new Set(), packSaving: false, watchSaving: false,
  packTarget: undefined, watchMessage: undefined, activationError: undefined, activationWork: undefined,
  signingNotice: undefined, signingProject: undefined, packSetup: new Map(),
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
let pending;
let activeLoad;
let refreshQueued = false;
let directoryQueued = false;
const wantsAnchor = () => location.hash !== "" || view.packShortcut;
let pendingAnchor = wantsAnchor();

const LOAD = pageLoaders(state);

const runIds = (data) => (data.runs?.runs ?? Object.values(data.runs ?? {}).flat()).map((r) => r.run);

const render = (options) => drawDashboard(root, state, false, { ...options, pageHtml });
const setup = packSetupRequests(state, render);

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
  const root = loaded.checks?.root ?? loaded.layers?.packSettings?.root;
  if (view.packDraft.size && !view.packSaving && (view.packTarget.project !== project || view.packTarget.root !== root)) {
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

const publishPage = (directory, signal) => {
  const initial = state.data === null && !state.lost;
  return (value) => {
    if (!initial || signal.aborted) return;
    state.data = { projects: directory, ...state.data, ...value };
    render();
    if (pendingAnchor && focusPage(root, state, false)) pendingAnchor = false;
  };
};

const completePage = (projects, loaded) => {
  const data = { projects, ...loaded };
  dropStalePackDraft(loaded);
  setup.invalidate(loaded);
  markFresh(data);
  state.data = data;
  state.error = null;
  heartbeat.recovered();
  state.streamClosed = false;
  state.loadedAt = currentTime();
  heartbeat.received(currentTime());
  render();
  if (pendingAnchor) focusPage(root, state, false);
  pendingAnchor = false;
};

const loadSelectedPage = async (read, signal, readDirectory) => {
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
  const destination = { page, project, params };
  const publish = publishPage(directory, signal);
  const [projects, loaded] = pageUnavailable(directory, needsProject) ? [directory, {}]
    : await pageContents(read, directory, destination, { publish, loaders: LOAD });
  if (!signal.aborted) completePage(projects, loaded);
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
    await loadSelectedPage(read, signal, readDirectory);
  } catch (cause) {
    if (signal.aborted) return;
    if (cause.network) return goLost();
    heartbeat.recovered();
    state.error = loadFailure(cause);
    render();
  } finally {
    if (activeLoad === current) {
      activeLoad = undefined;
      schedule();
    }
  }
};

// Open a page of this app without reloading, so the event stream stays open.
// Unsaved pack changes are discarded only after the same question beforeunload asks.
const canLeavePage = (push) => {
  if (view.packDraft.size || view.packSaving) {
    if (!confirm("Leave this page? Your unsaved pack changes will be lost.")) {
      if (!push) history.go(shownAt - position());
      return false;
    }
    view.packDraft = new Map();
  }
  return true;
};
const rememberPage = (url, push) => {
  if (push && url.href === location.href) history.replaceState(history.state, "", url.href);
  else if (push) history.pushState({ n: position() + 1 }, "", url.href);
  shownAt = last = position();
};
const go = (url, push = true) => {
  if (!canLeavePage(push)) return;
  rememberPage(url, push);
  Object.assign(view, route(url));
  state.page = page;
  state.project = project;
  state.data = null;
  state.error = null;
  state.frozen = "";
  setup.reset();
  seen.clear();
  pending?.unsubscribe();
  refreshQueued = false;
  if (state.directoryLoaded && activeLoad?.readingDirectory) directoryQueued = true;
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

const canRefresh = () => !activeLoad && !document.hidden && !view.paused && !view.packDraft.size && !view.packSaving && !view.watchSaving;
const schedule = () => {
  if (!(refreshQueued || directoryQueued) || !canRefresh()) return;
  pending?.unsubscribe();
  pending = afterDelay(250).subscribe(() => {
    if (!canRefresh()) return;
    const directory = directoryQueued;
    refreshQueued = false;
    directoryQueued = false;
    void load(directory);
  });
};

const refreshFor = (event) => {
  if (event.type === "projects") directoryQueued = true;
  else if (acceptsProjectUpdate(event, { page, params, project, data: state.data })) refreshQueued = true;
  schedule();
};

const live = dashboardLive(state, heartbeat, {
  recover: () => { if (!activeLoad) void load(); },
  refresh: refreshFor,
  disconnected: (event) => {
    state.streamClosed = event.closed;
    if (event.open) return;
    if (state.lost) render();
    else goLost();
  },
});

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
  state, view, root, render, load, go, connect: live.connect, leavesToBrowser, togglePackSetup: setup.toggle,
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
document.addEventListener?.("visibilitychange", schedule);
window.addEventListener("pagehide", () => {
  invalidateLoad();
  refreshQueued = false;
  directoryQueued = false;
  setup.reset();
  pending?.unsubscribe();
  live.close();
  ticks.unsubscribe();
});
window.addEventListener("pageshow", (event) => {
  if (!event.persisted || !ticks.closed) return;
  ticks = monitorHeartbeat();
  live.connect();
  load();
});

live.connect();
render();
void load();
