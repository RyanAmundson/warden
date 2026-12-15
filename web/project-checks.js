import { BAND_TEXT, alertLabel, auditRefLabel, esc, href, mainAuditRuns, plural } from "./dashboard-format.js";
import { outcome, tag } from "./run-outcome.js";
import { titleCase } from "./policy-results.js";
import { packSetupDisclosure, signingPanel } from "./pack-settings.js";
import { apiError, emptyState, pageHeading, selectedProject } from "./dashboard-shell.js";

const waitingNote = (needs) => needs ? `<p class="rule-needs">Needs ${esc(needs)}</p>` : "";

const checkStatusText = ({ automated, result, needs, rule }) => automated ? needs ? "Waiting" : result?.status ?? "No run recorded" : rule.kind === "instruction" ? "Written guidance" : "No automated check";

const checkStatusClass = ({ automated, result, needs }) => automated && needs ? "err" : !automated || !result ? "idle" : result.status === "Passed" ? "pass" : "err";

const FAILING = new Set(["Findings", "Could not run", "Timed out"]);
const failing = (result) => FAILING.has(result?.status);

export const versusMain = (here, main) => failing(here) ? failing(main) ? "Also failing on main" : "Only in this worktree" : failing(main) && here ? "Fixed here, not on main yet" : undefined;

const comparisonTag = (here, main) => {
  const text = versusMain(here, main);
  return text ? tag({ cls: text === "Only in this worktree" ? "block" : "idle", text }) : "";
};

const isAutomated = (rule) => rule.kind !== "instruction" && rule.runs.length > 0;

const comparedWithMain = (rule, result, mainResults) => mainResults && isAutomated(rule) ? comparisonTag(result, mainResults[rule.id]) : "";

const projectCheckRow = (rule, { result, project, needs, compared }) => {
  const automated = isAutomated(rule);
  const text = checkStatusText({ automated, result, needs, rule });
  const status = checkStatusClass({ automated, result, needs });
  return `<li><div><strong title="${esc(rule.id)}">${esc(rule.name)}</strong><p class="muted">${esc(rule.statement)}</p>${automated ? waitingNote(needs) : ""}${!needs && result?.reason ? `<p class="muted">${esc(result.reason)}</p>` : ""}</div><div class="project-check-result">${tag({ cls: status, text })}${compared}${automated ? `<span class="muted">Runs on ${esc(rule.runs.join(", "))}</span>` : ""}${automated && result?.run ? `<a href="${href("run", { project, run: result.run })}" title="${esc(result.at)}">Last result</a>` : ""}</div></li>`;
};

const enabledPackSections = (checks, project, view) => checks.packs.filter((pack) => pack.on).map(({ id }) => {
  const details = checks.details.find((entry) => entry.id === id);
  const setup = view.packSetup?.get(id);
  const waiting = setup?.detail?.waiting ?? checks.waiting;
  const rows = details.checks.map((rule) => {
    const result = Object.hasOwn(checks.results, rule.id) ? checks.results[rule.id] : undefined;
    return projectCheckRow(rule, { result, project, needs: waiting?.[rule.id], compared: comparedWithMain(rule, result, checks.mainResults) });
  }).join("");
  return `<section class="mod" aria-label="${esc(id)}"><div class="modh"><h2 class="h2">${esc(id)}</h2>${tag({ cls: "pass", text: "Enabled" })}</div>${rows ? `<ul class="project-check-list">${rows}</ul>` : '<p class="pad muted">This pack has no checks.</p>'}${packSetupDisclosure(view, id)}</section>`;
}).join("");

const latestAuditSection = (audits, project) => audits.length ? `<section class="mod" aria-label="Latest scheduled audit"><div class="modh"><h2 class="h2">Latest scheduled audit</h2><span class="muted" title="${esc(audits[0].ref)}">${auditRefLabel(audits[0])}</span></div><ul class="audit-results pad">${audits.map((run) => `<li>${run.run ? `<a href="${href("run", { project, run: run.run })}">${esc(run.tier ? `${titleCase(run.tier)} audit` : "Audit run")}</a>` : "Audit run"} ${tag(outcome(run))}</li>`).join("")}</ul></section>` : "";

const projectAlertBody = (data, alerts) => data.alerts?.error ? `<p class="pad" role="alert">${esc(data.alerts.error)}</p>` : alerts.length ? `<ul class="project-alert-list">${alerts.map((alert) => `<li><strong>${esc(alertLabel(alert.detail))}</strong><div class="muted wrap">${esc(alert.file)}</div><p>${esc(alert.next)}</p></li>`).join("")}</ul>` : data.alerts ? '<p class="pad muted">No open tamper detections.</p>' : '<p class="pad muted" role="status">Loading project alerts…</p>';

const projectAlertsSection = (data, { alerts, project }) => `<section class="mod" id="project-alerts" tabindex="-1" aria-labelledby="project-alert-heading"><div class="modh"><h2 class="h2" id="project-alert-heading">Project alerts</h2><a href="${href("failures", { project })}">Current failures</a></div>${projectAlertBody(data, alerts)}</section>`;

const enabledCheckIds = (checks) => new Set(checks.packs.filter((pack) => pack.on).flatMap(({ id }) => checks.details.find((entry) => entry.id === id)?.checks.map((rule) => rule.id) ?? []));

const checkoutState = (checkout, count) => count ? { cls: "err", text: plural(count, "failing check") } : checkout.checked ? { cls: "pass", text: "Passing" } : { cls: "idle", text: "No runs yet" };

const checkoutLink = (checkout, { project, selected, enabled }) => {
  const count = checkout.failing.filter((id) => enabled.has(id)).length;
  return `<li><a href="${href("project", { project, root: checkout.main ? undefined : checkout.root })}" title="${esc(checkout.root)}"${checkout.root === selected ? ' aria-current="true"' : ""}><strong>${esc(checkout.label)}</strong>${checkout.main ? tag({ cls: "idle", text: "Main checkout" }) : ""}${tag(checkoutState(checkout, count))}</a></li>`;
};

const comparisonSummary = (checks, enabled) => {
  if (!checks.mainResults) return "";
  const counts = new Map();
  for (const id of enabled) {
    const text = versusMain(checks.results[id], checks.mainResults[id]);
    if (text) counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  const parts = ["Only in this worktree", "Also failing on main", "Fixed here, not on main yet"].map((text) => `${counts.get(text) ?? 0} ${text.charAt(0).toLowerCase()}${text.slice(1)}`);
  return `<p class="pad muted checkout-compare">Compared with the main checkout: ${esc(parts.join(" · "))}.</p>`;
};

const checkoutSwitcher = (checks, project) => {
  if (!checks.checkouts?.length) return "";
  const enabled = enabledCheckIds(checks);
  const links = checks.checkouts.map((checkout) => checkoutLink(checkout, { project, selected: checks.checkout, enabled })).join("");
  return `<section class="mod" aria-labelledby="checkout-heading"><div class="modh"><h2 class="h2" id="checkout-heading">Watched checkouts</h2><span class="muted">${plural(checks.checkouts.length, "checkout")}</span></div><nav aria-label="Watched checkouts"><ul class="checkout-list">${links}</ul></nav>${comparisonSummary(checks, enabled)}</section>`;
};

const projectStatusPanel = ({ data, project, view = {} }, entry) => {
  const { checks } = data;
  const packs = checks ? enabledPackSections(checks, project, view) || '<p class="muted">No packs are enabled.</p>' : data.checksError ? "" : '<p class="muted" role="status">Loading enabled checks…</p>';
  const alerts = data.alerts?.alerts ?? [];
  const audits = mainAuditRuns(entry);
  return `${checks ? checkoutSwitcher(checks, project) : ""}${projectAlertsSection(data, { alerts, project })}${latestAuditSection(audits, project)}${packs}`;
};

const receiptResult = (receipt, id) => {
  const recorded = receipt?.ruleOutcomes?.[id];
  if (recorded) return recorded.reason ?? ({ pass: "Passed", fail: "Finding", killed: "Timed out", error: "Could not run" })[recorded.status];
  return receipt?.ruleDetails?.[id] ? (receipt.failedRules?.includes(id) ? "Finding" : "Passed") : undefined;
};

const checkStateTag = ({ automated, setting, needs, readiness }) => !automated ? "" : !setting.on ? tag({ cls: "idle", text: "Off" }) : needs ? tag({ cls: "err", text: "Waiting" }) : tag({ cls: "pass", text: readiness ? "Active" : "Enabled" });

const projectRuleRow = ({ receipt, setting, waiting }, rule) => {
  const result = receiptResult(receipt, rule.id);
  const automated = rule.kind !== "instruction";
  const needs = automated && setting.on ? waiting?.[rule.id] : undefined;
  const state = checkStateTag({ automated, setting, needs, readiness: waiting !== undefined });
  return `<li><div><strong title="${esc(rule.id)}">${esc(rule.name)}</strong><p class="muted">${esc(rule.statement)}</p>${waitingNote(needs)}</div><div class="project-check-result">${state}<span class="muted">${esc(result ?? (automated ? rule.runs.join(" · ") : "Written guidance"))}</span></div></li>`;
};

const packToggleLocked = ({ checks, view, data }) => view.packSaving || (checks.needsSignature && (data.activation?.stage || view.activationWork || data.activation?.error));

const packCheckboxToggle = (pack, { enabled, locked }) => `<label class="pack-toggle"><input id="pack-${esc(pack.id)}" data-pack="${esc(pack.id)}" type="checkbox" aria-label="${esc(pack.id)} pack"${enabled ? " checked" : ""}${locked ? " disabled" : ""}>${enabled ? "On" : "Off"}</label>`;

const packStateTag = ({ enabled, required }) => tag({ cls: enabled ? "pass" : "idle", text: enabled ? required ? "Required" : "On" : "Off" });

const projectPackToggle = (pack, { setting, enabled, first }, panel) => {
  const editable = !panel.checks.needsSignature || panel.checks.activatablePack === pack.id;
  return first && !setting.required && editable
    ? packCheckboxToggle(pack, { enabled, locked: packToggleLocked(panel) })
    : packStateTag({ enabled, required: setting.required });
};

const packRuleState = (pack, panel) => {
  const setting = panel.checks.packs.find((entry) => entry.id === pack.id);
  const enabled = panel.view.packDraft?.get(pack.id) ?? setting.on;
  const activatable = panel.checks.activatablePack === pack.id;
  const receipt = enabled && activatable ? panel.data.activation?.receipt : undefined;
  const waiting = panel.view.packSetup?.get(pack.id)?.detail?.waiting ?? panel.checks.waiting;
  return { setting, enabled, activatable, receipt, waiting };
};

const projectPackSection = (pack, rules, panel) => {
  const { setting, enabled, activatable, receipt, waiting } = packRuleState(pack, panel);
  const first = !panel.seen.has(pack.id);
  panel.seen.add(pack.id);
  const toggle = projectPackToggle(pack, { setting, enabled, first }, panel);
  const rows = rules.map((rule) => projectRuleRow({ receipt, setting, waiting }, rule)).join("");
  const setup = first ? packSetupDisclosure(panel.view, pack.id) : "";
  const name = activatable ? "Collection Folders" : esc(pack.id);
  const activation = first && activatable ? signingPanel(panel.state, panel.project, true) : "";
  return `<section class="mod project-pack"><div class="modh"><h3 class="h2">${name}</h3>${toggle}</div>${activation}${rows ? `<ul class="project-check-list">${rows}</ul>` : ""}${setup}</section>`;
};

const checkBands = (panel) => panel.checks.bands.map((band) => {
  const groups = panel.checks.details.map((pack) => {
    const rules = pack.checks.filter((rule) => band.kinds.includes(rule.kind));
    return rules.length ? projectPackSection(pack, rules, panel) : "";
  }).join("");
  const label = titleCase(band.name.toLowerCase());
  return groups ? `<section class="check-band"><div><h2>${esc(label)}</h2><div class="muted">${esc(BAND_TEXT[label.toLowerCase()])}</div></div>${groups}</section>` : "";
}).join("");

const packsWithoutChecks = (panel) => panel.checks.details.filter((pack) => pack.checks.length === 0).map((pack) => projectPackSection(pack, [], panel)).join("");

const packSaveBar = (view) => {
  const disabled = !view.packDraft?.size || view.packSaving ? " disabled" : "";
  const message = view.packMessage ?? (view.packDraft?.size ? plural(view.packDraft.size, "unsaved change") : "");
  return `<div class="mod pack-save controls"><button id="pack-save" class="btn" type="submit"${disabled}>Save pack changes</button><button class="btn" data-action="discard-packs" type="button"${disabled}>Discard changes</button><span role="status">${esc(message)}</span></div>`;
};

const projectChecksPanel = (state, project) => {
  const { data, view } = state;
  const { checks } = data;
  if (!checks) return "";
  const panel = { state, project, data, view, checks, seen: new Set() };
  const bands = checkBands(panel);
  const withoutChecks = packsWithoutChecks(panel);
  const element = checks.needsSignature ? "div" : "form";
  return `<${checks.needsSignature ? "div" : 'form id="pack-settings"'} class="project-check-form">
${checks.needsSignature ? "" : packSaveBar(view)}
${bands}${withoutChecks ? `<section class="check-band"><h2>Packs without checks</h2>${withoutChecks}</section>` : ""}${bands || withoutChecks ? "" : '<p class="muted">No packs are available.</p>'}</${element}>`;
};

export const projectHeader = (project, tab, entry) => {
  const tabs = ["status", "checks"].map((name) => `<a href="${href("project", { project, tab: name })}"${name === tab ? ' aria-current="page"' : ""}>${titleCase(name)}</a>`).join("");
  const description = entry?.auditOnly ? `Published audit · ${auditRefLabel(entry.auditOnly)}` : entry ? "Watched project" : "";
  return `${pageHeading(esc(project), description, `<a href="${href("runs", { project })}">Run history</a>`)}
<nav class="project-tabs" aria-label="Project tabs">${tabs}</nav>`;
};

export const projectPage = (state) => {
  const { data, project, view = {} } = state;
  const p = selectedProject(state);
  if (!p) return state.projects.length ? `${pageHeading("Project unavailable", "Choose a project in the sidebar.")}` : emptyState("project");
  const tab = view.tab === "checks" ? "checks" : "status";
  return `${projectHeader(project, tab, p)}
${data.checksError ? apiError(data.checksError) : ""}
${tab === "checks" ? projectChecksPanel(state, p) : projectStatusPanel(state, p)}
${tab === "checks" && p.auditOnly ? signingPanel(state, p) : ""}`;
};
