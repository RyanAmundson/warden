import { alertLabel, checkout, esc, href, num, pathTail, short, shortRef, tierTitle, trigger } from "./dashboard-format.js";
import { ruleDetail, ruleName } from "./run-checks.js";
import { emptyState, pageHeading, slot } from "./dashboard-shell.js";
import { outcome, tag } from "./run-outcome.js";
import { quiet } from "./render-mode.js";

const findingLocation = (file, line) => (file ? `${file}${line > 0 ? `:${line}` : ""}` : "Project-wide");

const sourceCell = (source, project) => {
  const label = `${new Date(source.at).toLocaleDateString()} ${short(source.at)} · ${source.tier ?? "Run"}`;
  const run = source.run ? `<a class="run-link" href="${href("run", { project, run: source.run })}">${esc(label)}</a>` : esc(label);
  return `<div>${run}<div class="muted">${esc([trigger(source), shortRef(source.ref)].filter(Boolean).join(" · "))}</div>${source.root ? `<div class="mono muted" title="${esc(source.root)}">${esc(pathTail(source.root))}</div>` : ""}</div>`;
};

const findingRow = ({ source, file, guardrail, line, practice, doThis }, project, details) => {
  const detail = ruleDetail(details, guardrail);
  return `<li class="finding-row">
<div class="finding-location"><div class="mono">${esc(findingLocation(file, line))}</div>${doThis ? `<div class="muted finding-note">${esc(doThis)}</div>` : ""}</div>
<div>${ruleName(guardrail, detail)}${practice && !detail ? `<div class="muted">${esc(practice)}</div>` : ""}</div>
${source ? sourceCell(source, project) : ""}
</li>`;
};

export const findingsList = (list, project, details = {}) => `<div class="findings${project ? " has-source" : ""}">
<div class="finding-row finding-labels lbl" aria-hidden="true"><span>Location</span><span>Guardrail</span>${project ? "<span>Source run</span>" : ""}</div>
<ul aria-label="Rule findings">${list.map((finding) => findingRow(finding, project, details)).join("")}</ul></div>`;

export const failuresPage = (state) => {
  const { data } = state;
  if (data.projects.length === 0) return emptyState(state.page);
  const { project, checked, findings, problems, alerts } = data.failures;
  const section = (id, label, count, body) => `<section class="mod" aria-labelledby="${id}"><div class="modh"><h2 class="h2" id="${id}">${label}</h2><span class="muted">${num(count)}</span></div>${body}</section>`;
  const notice = (message) => `<div class="pad muted">${message}</div>`;
  const current = findings.filter((finding) => !finding.unverified);
  const unverified = findings.filter((finding) => finding.unverified);
  const recorded = current.length ? findingsList(current, project) : notice(checked ? "No unresolved tracked failures or audit findings in the retained records." : "No check has run for a watched checkout yet.");
  const issues = problems.map((run) => `<div class="alert">${slot(tag(outcome(run)))}<div><strong>${esc(tierTitle(run))}</strong><div class="muted">${esc(trigger(run))}${checkout(run) ? ` · <span class="mono" title="${esc(checkout(run))}">${esc(pathTail(checkout(run)))}</span>` : ""}</div>${run.next && !quiet ? `<div class="mono finding-note">${esc(run.next)}</div>` : ""}</div>${run.run ? `<a href="${href("run", { project, run: run.run })}">Open run</a>` : ""}</div>`).join("");
  const detections = alerts.map((alert) => `<div class="alert"><div><strong>${esc(alertLabel(alert.detail))}</strong><div class="mono finding-note">${esc(alert.file)} · ${esc(alert.root)}</div>${alert.next && !quiet ? `<div class="muted finding-note">${esc(alert.next)}</div>` : ""}</div></div>`).join("");
  return `${pageHeading(`Current failures · ${esc(project)}`, "Check failures with no recorded resolution, plus the latest findings from each audit.")}
${section("fl-findings", "Rule findings", current.length, recorded)}
${unverified.length ? section("fl-unverified", "Findings with unverified status", unverified.length, notice("Warden recorded these findings without evidence that tracks when they clear.") + findingsList(unverified, project)) : ""}
${section("fl-problems", "Latest run problems", problems.length, issues || notice("No run problems in the latest recorded attempts."))}
${section("fl-alerts", "Open tamper detections", alerts.length, detections || notice("No open tamper detections."))}`;
};
