import { BRAND, DETAIL_TEXT, PAGES, PROJECT_PAGES, REST, SCALE_MS, STEPS, UNWIRED_EFFECT, alertLabel, auditRefLabel, displayTime, esc, href, ms, plural, trigger } from "./dashboard-format.js";
import { notPassing, outcome, tag } from "./run-outcome.js";
import { nextBox } from "./render-mode.js";

export const durationBar = (run) => {
  let sum = 0;
  const segs = STEPS.map((s) => {
    const v = run.steps?.[s.id] ?? 0;
    sum += v;
    return `<span style="width:${(v > 0 ? Math.max((v / SCALE_MS) * 100, 0.4) : 0).toFixed(2)}%;background:${s.color}"></span>`;
  });
  const rest = Math.max(0, (run.ms ?? 0) - sum);
  return `<div class="track" role="img" aria-label="${esc(`${ms(run.ms)} ms in all`)}">${segs.join("")}<span style="width:${((rest / SCALE_MS) * 100).toFixed(2)}%;background:${REST}"></span></div>`;
};

export const stepLegend = () =>
  `<div class="legend">${STEPS.map((s) => `<span><i class="sw" aria-hidden="true" style="background:${s.color}"></i>${s.label}</span>`).join("")}<span><i class="sw" aria-hidden="true" style="background:${REST}"></i>setup and records</span><span>Every bar shares one scale, 0 to 3 s</span></div>`;

export const projectStatus = (p) => {
  if (p.unwired?.length > 0) return { cls: "tamper", text: "Warden unwired", icon: true };
  if (p.openAlerts > 0) return { cls: "tamper", text: plural(p.openAlerts, "open alert"), icon: true };
  if (p.lastRun === null || p.lastRun === undefined) return { cls: "idle", text: "No runs yet" };
  return outcome(p.lastRun);
};

const ago = (at, now) => {
  if (!at) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : `${Math.floor(s / 3600)} h ago`;
};

export const beatText = (health, now) => `Heartbeat ${ago(health?.heartbeatAt, now)} · 127.0.0.1:${health?.port ?? "–"}`;

const homeOf = (file) => (file ? file.replace(/\/daemon\/heartbeat\.json$/, "") : "WARDEN_HOME");

const isMainCheckout = (entry, root) => entry.repositories?.some(({ repo }) => repo === `${root}/.git`);
const checkoutNav = (entry, selected) => {
  const roots = [...entry.roots].sort((a, b) => Number(isMainCheckout(entry, b)) - Number(isMainCheckout(entry, a)) || a.localeCompare(b));
  return `<ul class="checkout-nav" aria-label="${esc(entry.project)} checkouts">${roots.map((root) => {
    const main = isMainCheckout(entry, root);
    const current = main ? !selected : root === selected;
    return `<li><a href="${href("project", { project: entry.project, root: main ? undefined : root })}" title="${esc(root)}"${current ? ' aria-current="page"' : ""}>${esc(main ? "main checkout" : root.split("/").at(-1))}</a></li>`;
  }).join("")}</ul>`;
};

const projectNavItem = (p, current, root) => {
  const count = p.roots?.length ?? 0;
  return `<li><a href="${href("project", { project: p.project })}"${current && !root ? ' aria-current="page"' : ""}><span class="project-name">${esc(p.project)}</span>${count > 1 ? `<small class="none">${plural(count, "checkout")}</small>` : ""}</a>${current && count > 1 ? checkoutNav(p, root) : ""}</li>`;
};

export const sidebar = (state) => {
  const { health, projects = [], page, project, lost, now } = state;
  const nav = ["overview", "configuration", "pack-catalog", "rule-catalog", "about"].map((id) =>
    `<li><a href="${href(id)}"${id === page || id === "overview" && page === "projects" ? ' aria-current="page"' : ""}>${PAGES[id]}</a></li>`).join("");
  const watched = projects.map((p) => projectNavItem(p, PROJECT_PAGES.has(page) && p.project === project, state.view?.root)).join("");
  return `<nav class="side" aria-label="Warden">
<div class="brand">${BRAND}<span>WARDEN</span></div>
<div class="daemon${lost ? " lost" : ""}"><b><i aria-hidden="true"></i>${lost ? "Daemon not answering" : "Daemon live"}</b><span id="beat">${esc(beatText(health, now))}</span></div>
<div class="navs">
<ul class="nav" aria-label="Dashboard">${nav}</ul>
<div><div class="lbl">Projects</div><ul class="nav project-nav" aria-label="Projects">${watched || `<li class="empty-item">${state.directoryLoaded === false ? 'Loading…' : 'None yet'}</li>`}</ul></div></div>
<div class="foot">Warden ${esc(health?.version ?? "")} · evidence in ${esc(homeOf(health?.heartbeatFile))}</div>
</nav>`;
};

export const pageHeading = (title, sub, controls = "") => `<header class="head"><div><h1 class="h1">${title}</h1><div class="muted">${sub}</div></div>${controls === "" ? "" : `<div class="controls">${controls}</div>`}</header>`;

export const emptyState = (page) => `${pageHeading(PAGES[page === "run" ? "runs" : page] ?? "Overview", "0 projects watched")}
<section class="mod empty" aria-labelledby="em-h">
<svg class="keyart" width="300" height="80" viewBox="0 0 120 32" role="img" aria-label="An empty key outline: no lock to fit yet"><rect x="1" y="4" width="26" height="24" rx="7" fill="none" stroke="#9AA3AE" stroke-width="0.8" stroke-dasharray="2 1.5"/><circle cx="10" cy="16" r="3.5" fill="none" stroke="#9AA3AE" stroke-width="0.8"/><path d="M27 10 L112 10 L118 16.5 L112 23 L27 23" fill="none" stroke="#9AA3AE" stroke-width="0.8" stroke-dasharray="2 1.5"/></svg>
<div><h2 id="em-h">No projects are watched yet</h2>
<p>The daemon watches every project that warden init registered, and every project whose checks wrote evidence. It has found none. Set Warden up in a project and it appears here, with its runs streaming as agents edit.</p>
${nextBox("run warden init in a project")}</div>
</section>`;

export const lostBanner = (state) => {
  const retry = Math.round((state.health?.intervalMs ?? 10000) / 1000);
  return `<section class="banner amber lost" role="alert" aria-labelledby="dl-h">
<div><h2 id="dl-h">The Warden daemon stopped answering</h2>
<p>No heartbeat since ${esc(displayTime(state.health?.heartbeatAt))}, so this page stopped updating at ${esc(displayTime(state.frozenAt))}. Commit checks refuse to run until the daemon is back; edit checks still run and still write evidence. ${state.streamClosed ? "The event stream closed, so the page no longer reconnects on its own." : `Reconnecting every ${retry} seconds.`}</p>
<div><button class="btn" type="button" data-action="reconnect">Reconnect now</button></div></div>
${nextBox("run warden daemon install")}
</section>`;
};

export const apiError = (err) => `<section class="banner amber" role="alert" aria-labelledby="ae-h">
<div class="top">${tag({ cls: "err", text: `Error ${err.status ?? ""}`.trim(), icon: true })}<h2 id="ae-h">The daemon could not load this page</h2></div>
<p class="mono">${esc(err.error)}</p>
${nextBox(err.next)}
</section>`;

export const unwiredBanner = (p) => {
  const first = p?.unwired?.[0];
  if (first === undefined) return "";
  const id = `uw-${p.project.replace(/[^a-z0-9]/gi, "-")}`;
  const effect = `${UNWIRED_EFFECT[first.detail] ?? ""} ${p.mode === "audit" ? "In audit mode, this alert does not block work." : "While this alert is open, Warden refuses checks that would otherwise pass."}`;
  return `<section class="banner red unwired" role="alert" aria-labelledby="${id}"><div class="top">${tag({ cls: "tamper", text: "Warden unwired", icon: true })}<h2 id="${id}">Warden is unwired in ${esc(p.project)}</h2></div><p>${esc(DETAIL_TEXT[first.detail] ?? first.detail)} ${esc(effect.trim())} This is a setup problem, not a rule failure.${p.openAlerts > p.unwired.length ? " Fix it first, then review the remaining open alerts on the Tamper page." : ""}</p>${nextBox(first.next)}</section>`;
};

export const selectedProject = ({ data, projects, project }) =>
  data?.projects?.find((entry) => entry.project === project) ?? projects?.find((entry) => entry.project === project);

export const slot = (html) => `<span class="slot">${html}</span>`;

export const alertCards = (state) => {
  const { data, view = {} } = state;
  const cards = [];
  for (const alert of data.tamper.open) {
    cards.push({ project: alert.project, title: alertLabel(alert.detail), detail: DETAIL_TEXT[alert.detail] ?? alert.file, target: href("project", { project: alert.project, tab: "status" }) + "#project-alerts", action: "Open project alerts" });
  }
  for (const { project, lastRun: run } of data.projects) {
    if (!run || !notPassing(run)) continue;
    cards.push({ project, title: outcome(run).text, detail: `${trigger(run)} · ${displayTime(run.at)}`, target: href("run", { project, run: run.run }), action: "Open run" });
  }
  const index = Math.max(0, Math.min(view.alertIndex ?? 0, cards.length - 1));
  const card = cards[index];
  return `<section class="mod" aria-labelledby="ov-alerts" aria-roledescription="carousel"><div class="modh"><h2 class="h2" id="ov-alerts">Alerts</h2>
${cards.length > 1 ? `<div class="carousel-controls"><button id="alert-prev" class="btn" type="button" data-alert="previous" data-index="${(index - 1 + cards.length) % cards.length}" aria-label="Previous alert">Previous</button><span>${index + 1} of ${cards.length}</span><button id="alert-next" class="btn" type="button" data-alert="next" data-index="${(index + 1) % cards.length}" aria-label="Next alert">Next</button></div>` : ""}</div>
<div class="carousel-card" aria-live="polite">${card ? `<div><strong>${esc(card.project)}</strong><div>${esc(card.title)}</div><p class="muted">${esc(card.detail)}</p></div><a href="${card.target}">${card.action}</a>` : '<p class="muted">No open alerts.</p>'}</div></section>`;
};

export const projectGallery = (projects) => `<ul class="project-gallery">${projects.map((p) =>
  `<li><a class="project-card" href="${href("project", { project: p.project })}"><strong>${esc(p.project)}</strong>${tag(projectStatus(p))}<span class="muted">${p.auditOnly ? `Published audit · ${auditRefLabel(p.auditOnly)}` : p.lastRun ? `Last run ${esc(displayTime(p.lastRun.at))}` : "Watching repository"}</span></a></li>`).join("")}</ul>`;

export const projectsPage = ({ data }) => `${pageHeading("Projects", plural(data.projects.length, "project"))}${data.projects.length ? projectGallery(data.projects) : '<p class="muted">No projects are watched yet.</p>'}`;
