import { currentTime } from "./heartbeat.js";
import { MODE, checkout, displayTime, esc, href, ms, num, pathTail, plural, shortRef, runFileLabel, trigger } from "./dashboard-format.js";
import { quiet } from "./render-mode.js";
import { notPassing, outcome, passed, tag } from "./run-outcome.js";
import { alertCards, durationBar, emptyState, pageHeading, projectGallery, selectedProject, stepLegend, unwiredBanner } from "./dashboard-shell.js";

const runSource = (run) => {
  const ref = shortRef(run.ref);
  const root = checkout(run);
  return { ref, root, source: ref ?? (root && pathTail(root)) };
};

const runLocation = (run) => {
  const first = run.failures?.[0];
  return first?.file ? `${first.file}${first.line > 0 ? `:${first.line}` : ""}` : "";
};

const nextCell = (run) => {
  if (quiet) return '<td class="muted">–</td>';
  if (!run.next) return `<td class="muted">${notPassing(run) ? "–" : "Nothing to do"}</td>`;
  return `<td class="mono clip" title="${esc(run.next)}">${esc(run.next)}</td>`;
};

const runCells = (run) => {
  const { root, source } = runSource(run);
  const location = runLocation(run);
  return {
    timeLink: `<td>${run.run ? `<a class="run-link" href="${href("run", { project: run.project, run: run.run })}" aria-label="${esc(`Open ${trigger(run)} run at ${displayTime(run.at)}`)}">${esc(displayTime(run.at))}</a>` : esc(displayTime(run.at))}</td>`,
    project: `<td style="font-weight:600">${esc(run.project)}</td>`,
    trigger: `<td>${esc(trigger(run))}${source ? `<div class="mono muted run-source" title="${esc(run.ref ?? root)}">${esc(source)}</div>` : ""}</td>`,
    tier: `<td>${esc(run.tier ?? "–")}</td>`,
    changed: `<td>${esc(runFileLabel(run))}</td>`,
    outcome: `<td>${tag(outcome(run))}${location ? `<div class="mono muted run-location" title="${esc(location)}">${esc(location.split("/").at(-1))}</div>` : ""}</td>`,
    bar: `<td>${durationBar(run)}</td>`,
    ms: `<td class="r">${ms(run.ms)}</td>`,
    ratchet: `<td class="r">${run.ratchet ? num(run.ratchet[1]) : "–"}</td>`,
    next: nextCell(run),
  };
};

const runRow = (run, cols, view) => {
  const cells = runCells(run);
  const cls = [notPassing(run) ? "held" : "", view?.fresh?.has(run.run) ? "arrived" : ""].filter(Boolean).join(" ");
  return `<tr${run.run ? " data-run-row" : ""}${cls === "" ? "" : ` class="${cls}"`}>${cols.map((c) => cells[c]).join("")}</tr>`;
};

export const overviewPage = (state) => {
  const { data, view = {} } = state;
  const all = data.projects.flatMap((p) => (data.runs?.[p.project] ?? []).map((r) => ({ ...r, project: p.project })));
  const stream = all.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
  const now = new Date(state.loadedAt ?? state.now ?? currentTime());
  const auditOnlyCount = data.projects.filter((p) => p.auditOnly).length;
  const coverage = `${plural(data.projects.length - auditOnlyCount, "project")} watched${auditOnlyCount ? ` · ${plural(auditOnlyCount, "published audit")}` : ""}`;
  const controls = `<button class="btn" type="button" data-action="pause" aria-pressed="${view.paused ? "true" : "false"}">${view.paused ? "Resume live" : "Pause live"}</button>`;
  const cols = ["timeLink", "project", "trigger", "tier", "changed", "outcome", "bar", "ms", "ratchet"];
  return `${pageHeading("Overview", `${coverage} · updated ${esc(displayTime(now.toISOString()))} · ${esc(now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }))}${view.paused ? " · live updates paused" : ""}`, controls)}
${alertCards(state)}
<section aria-labelledby="ov-projects"><div class="overview-section"><h2 class="h2" id="ov-projects">Projects</h2><a href="/projects">See more</a></div>${data.projects.length ? projectGallery(data.projects.slice(0, 6)) : '<p class="muted">No projects are watched yet. <a href="/configuration">Add a project</a></p>'}</section>
<section class="mod" aria-labelledby="ov-stream"><div class="modh"><h2 class="h2" id="ov-stream">Recent runs</h2>${stepLegend()}</div>
<div class="scroll fit-table"><table class="recent-runs-table"><thead><tr><th scope="col">Time</th><th scope="col">Project</th><th scope="col">Trigger</th><th scope="col">Tier</th><th scope="col">Changed</th><th scope="col">Outcome</th><th scope="col">Duration</th><th scope="col" class="r">ms</th><th scope="col" class="r">Ratchet left</th></tr></thead>
<tbody>${stream.length === 0 ? '<tr><td colspan="9" class="muted">No check has run yet. Runs appear here as agents edit and commit.</td></tr>' : stream.map((r) => runRow({ ...r, project: r.project }, cols, { fresh: view.fresh })).join("")}</tbody></table></div></section>`;
};

export const filterRuns = (runs, view = {}) =>
  runs.filter((r) => (view.outcome === "pass" ? passed(r) : view.outcome === "not" ? notPassing(r) : true) && (!view.tier || r.tier === view.tier) && (!view.file || [r.file ?? "", ...(r.searchFiles ?? (r.failures ?? []).map((f) => f.file))].some((f) => f?.includes(view.file))));

export const runsPage = (state) => {
  const { data, view = {} } = state;
  if (data.projects.length === 0) return emptyState(state.page);
  const runs = data.runs.runs;
  const shown = filterRuns(runs, view);
  const counts = { all: runs.length, pass: runs.filter(passed).length, not: runs.filter(notPassing).length };
  const seg = [["all", "All"], ["pass", "Passed"], ["not", "Not passing"]].map(([id, label]) => `<button type="button" data-outcome="${id}" aria-pressed="${(view.outcome ?? "all") === id ? "true" : "false"}">${label} ${num(counts[id])}</button>`).join("");
  const tiers = ["edit", "commit", "boundary"].map((t) => `<option value="${t}"${view.tier === t ? " selected" : ""}>${t}</option>`).join("");
  const label = { all: "All runs", pass: "Passed", not: "Not passing" }[view.outcome ?? "all"];
  const cols = ["timeLink", "trigger", "tier", "outcome", "bar", "ms", "next"];
  const mode = selectedProject(state)?.mode;
  return `${pageHeading(`Runs · ${esc(data.runs.project)}`, `${plural(runs.length, "recent run")} · ${num(counts.not)} not passing${MODE[mode] ? ` · ${MODE[mode][0]}: ${MODE[mode][1]}` : ""}`, `<a class="run-link" href="${href("failures", { project: data.runs.project })}">Current failures</a>`)}
${unwiredBanner(selectedProject(state))}
<div class="filters"><div class="seg" role="group" aria-label="Outcome">${seg}</div><label><span class="lbl">Tier</span><select id="rn-tier" data-action="tier"><option value="">Every tier</option>${tiers}</select></label><label><span class="lbl">File</span><input id="rn-file" type="search" data-action="file" placeholder="Filter by changed file" value="${esc(view.file ?? "")}"></label></div>
<section class="mod run-list" aria-labelledby="rn-list"><div class="modh"><h2 class="h2" id="rn-list">${label} · newest first</h2><span class="muted bar-note">Duration bars show up to 3 s</span></div>
<div class="scroll"><table><thead><tr><th scope="col">Time</th><th scope="col">Trigger</th><th scope="col">Tier</th><th scope="col">Outcome</th><th scope="col">Duration</th><th scope="col" class="r" aria-label="Duration in milliseconds">ms</th><th scope="col">Next action</th></tr></thead>
<tbody>${shown.length === 0 ? '<tr><td colspan="7" class="muted">No run matches these filters.</td></tr>' : shown.map((r) => runRow({ ...r, project: data.runs.project }, cols, { fresh: view.fresh })).join("")}</tbody></table></div></section>`;
};
