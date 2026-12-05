import { KIND_RANK, esc, href, pathTail, plural } from "./dashboard-format.js";
import { tag } from "./run-outcome.js";
import { apiError, pageHeading, selectedProject } from "./dashboard-shell.js";

export const weakest = (practices) => [...practices].sort((a, b) => (KIND_RANK[b.strongestKind] ?? 9) - (KIND_RANK[a.strongestKind] ?? 9))[0];

const readinessTag = (status) => tag({ text: status, cls: ({ Ready: "pass", "Needs setup": "err", Unavailable: "block" })[status] ?? "idle" });

const packChecks = (checks) => {
  const byStatement = new Map();
  for (const check of checks) {
    if (!byStatement.has(check.statement)) byStatement.set(check.statement, []);
    byStatement.get(check.statement).push(check);
  }
  return `<ul class="pack-detail-list">${[...byStatement].map(([statement, group]) => `<li><strong>${esc(statement)}</strong>${group.map((check) => `<div class="pack-check-meta muted"><code>${esc(check.id)}</code><span>${check.adapter === null ? "Instruction" : esc([check.adapter, check.model, ...check.runs].filter(Boolean).join(" · "))}</span></div>`).join("")}</li>`).join("")}</ul>`;
};

const setupDescription = (detail) => `${detail.setup ? `<p>${esc(detail.setup)}</p>` : ""}
${detail.adapters.length ? `<ul class="pack-detail-list">${detail.adapters.map((adapter) => `<li><div class="pack-adapter"><code>${esc(adapter.id)}</code> ${readinessTag(adapter.status)}</div><p>${esc(adapter.setup)}</p></li>`).join("")}</ul>` : '<p class="muted">No execution adapters required.</p>'}`;

const packDetailsPanel = (detail) => `<div class="pack-detail-body">
<div>
<h4>Checks</h4>
${detail.checks.length ? packChecks(detail.checks) : '<p class="muted">This pack has no checks.</p>'}
</div>
<div>
<h4>Setup</h4>
${setupDescription(detail)}
</div>
</div>`;

const setupContent = ({ detail, error }, includeChecks) => {
  if (detail) return includeChecks ? packDetailsPanel(detail) : setupDescription(detail);
  if (error) return `<p class="muted" role="alert">${esc(error)}</p>`;
  return '<p class="muted" role="status">Loading setup…</p>';
};

export const packSetupDisclosure = (view, pack, includeChecks = false) => {
  const setup = view.packSetup?.get(pack) ?? {};
  const open = setup.open === true;
  const action = open ? "Hide" : "Show";
  const id = `setup-${esc(encodeURIComponent(pack))}`;
  return `<div class="pad project-setup"><button type="button" class="btn" id="${id}-toggle" data-pack-setup="${esc(pack)}" aria-label="${action} setup for ${esc(pack)}" aria-controls="${id}" aria-expanded="${open}">${action} setup</button><div id="${id}"${open ? "" : " hidden"}>${open ? setupContent(setup, includeChecks) : ""}</div></div>`;
};

export const checkoutPicker = (state, { project, selected, id, disabled = false }) => {
  const roots = state.projects.find((entry) => entry.project === project)?.roots ?? [];
  const labels = roots.map(pathTail);
  return roots.length > 1
    ? `<label for="${id}" class="lbl">Checkout</label><select id="${id}" data-nav="checkout" title="${esc(selected)}"${disabled ? " disabled" : ""}>${roots.map((root, i) => `<option value="${esc(root)}"${root === selected ? " selected" : ""}>${esc(labels.indexOf(labels[i]) === labels.lastIndexOf(labels[i]) ? labels[i] : root)}</option>`).join("")}</select>`
    : `<span class="lbl">Checkout</span><span class="mono">${esc(selected)}</span>`;
};

const packGroups = (packs) => [
  { id: "enabled-packs", title: "Enabled in this checkout", packs: packs.filter((pack) => pack.on) },
  { id: "disabled-packs", title: "Disabled in this checkout", packs: packs.filter((pack) => !pack.on) },
];

const packCheckbox = (pack, { checked, busy, unsaved }) => `<label class="pack-toggle"><input type="checkbox" id="pack-${esc(pack.id)}" data-pack="${esc(pack.id)}" aria-label="${esc(pack.id)} pack"${checked ? " checked" : ""}${busy ? " disabled" : ""}>${checked ? "On" : "Off"}${unsaved ? " (unsaved)" : ""}</label>`;

const packState = (pack, saved) => pack.on ? `<span class="on"><i aria-hidden="true"></i>${saved?.required ? "On · Required" : "On"}</span>` : '<span class="muted">Off</span>';

const packOption = (pack, { settings, packDraft, busy }) => {
  const saved = settings?.packs.find((entry) => entry.id === pack.id);
  const checked = packDraft?.get(pack.id) ?? saved?.on ?? pack.on;
  const status = saved && !saved.required
    ? packCheckbox(pack, { checked, busy, unsaved: packDraft?.has(pack.id) })
    : packState(pack, saved);
  return `<li><a href="#pack-info-${encodeURIComponent(pack.id)}">${esc(pack.id)}</a>${status}</li>`;
};

const packOptions = (groups, { settings, packDraft, packSaving, watchSaving }) => groups.map((group) => `<section aria-labelledby="${group.id}"><h3 id="${group.id}">${group.title} <span class="muted">${group.packs.length}</span></h3>${group.packs.length ? `<ul>${group.packs.map((pack) => packOption(pack, { settings, packDraft, busy: packSaving || watchSaving })).join("")}</ul>` : '<p class="muted">None</p>'}</section>`).join("");

const packArticle = (detailById, pack, view, settings) => {
  const detail = detailById.get(pack.id);
  return `<article class="pack-entry" id="pack-info-${esc(pack.id)}" aria-labelledby="pack-title-${esc(pack.id)}" tabindex="-1">
<header class="pack-entry-head"><div><h3 id="pack-title-${esc(pack.id)}">${esc(pack.id)}</h3><p class="muted">${esc(pack.source)} · ${plural(pack.rules, "rule")}</p></div></header>
${detail ? packDetailsPanel(detail) : settings?.packList ? packSetupDisclosure(view, pack.id, true) : '<p class="pack-no-details muted">Check and setup details are unavailable.</p>'}
</article>`;
};

const packToolbar = (state, { project, root, saving, count }) => `<div class="pack-toolbar"><div class="controls">${checkoutPicker(state, { project, selected: root, id: "pack-checkout", disabled: saving || count })}</div><p>Changes apply to this checkout. New packs cover all paths. After saving, run <code>warden compile</code> with this Warden build and sign the commit.</p></div>`;

const packActions = ({ packCount, packSaving, packMessage }) => `<div class="pack-toolbar pack-actions controls${packCount || packSaving ? " pending" : ""}"><button type="submit" class="btn"${!packCount || packSaving ? " disabled" : ""}>${packSaving ? "Saving…" : "Save pack changes"}</button><button type="button" class="btn" data-action="discard-packs"${!packCount || packSaving ? " disabled" : ""}>Discard changes</button><span role="status">${esc(packMessage ?? (packCount ? plural(packCount, "unsaved change") : ""))}</span></div>`;

const evaluatorSection = (jev) => `<section class="pack-evaluator" aria-labelledby="jev-evaluator"><div class="pack-adapter"><h3 id="jev-evaluator">Jev live calls (TypeSafe)</h3>${readinessTag(jev.status)}</div><p>${jev.packIds.length ? `Declared in ${esc(jev.packIds.join(", "))}.` : "Optional evaluator. No pack in this checkout declares a Jev check."}</p><p>${esc(jev.setup)}</p></section>`;

const packDetailsSection = ({ detailById, groups, settings, view }) => `<section class="mod pack-catalog" aria-labelledby="pack-details"><div class="modh"><div><h2 class="h2" id="pack-details">Checks and setup</h2><span class="muted">Readiness is measured in this checkout and dashboard process.</span></div></div>${groups.flatMap((group) => group.packs.map((pack) => packArticle(detailById, pack, view, settings))).join("")}
${settings?.jev ? evaluatorSection(settings.jev) : ""}
</section>`;

const packCatalog = (state, l) => {
  const settings = l.packSettings;
  const { packDraft, packSaving, packMessage, watchSaving } = state.view;
  const packCount = packDraft?.size ?? 0;
  const detailById = new Map(settings?.details?.map((detail) => [detail.id, detail]));
  const groups = packGroups(l.packs);
  const options = packOptions(groups, { settings, packDraft, packSaving, watchSaving });
  return `<section class="mod pack-catalog" aria-labelledby="pack-config"><form id="pack-settings">
<div class="modh"><h2 class="h2" id="pack-config" tabindex="-1">Packs · ${esc(l.project)}</h2></div>
${settings ? packToolbar(state, { project: l.project, root: settings.root, saving: packSaving, count: packCount }) : ""}
${l.packs.length ? `<div class="pack-options">${options}</div>` : '<p class="pad muted">No packs available for this checkout.</p>'}
${settings ? packActions({ packCount, packSaving, packMessage }) : ""}
</form></section>
${l.packs.length ? packDetailsSection({ detailById, groups, settings, view: state.view }) : ""}`;
};

const watchPanel = (state) => {
  const { projects, watch = { added: [], paused: [] } } = state.data;
  const { watchSaving, watchMessage } = state.view ?? {};
  const disabled = watchSaving ? ' aria-disabled="true"' : "";
  const active = new Map(projects.map((entry) => [entry.project, entry]));
  const names = [...new Set([...active.keys(), ...watch.added.map(({ project }) => project), ...watch.paused])].sort();
  const rows = names.map((project) => {
    const entry = active.get(project);
    const paused = watch.paused.includes(project);
    const status = paused ? "Stopped" : entry?.auditOnly ? "Published audit" : entry ? "Watching" : "Project folder unavailable";
    return `<li><strong>${esc(project)}</strong><span class="muted">${status}</span><button type="button" class="btn" id="watch-toggle-${esc(encodeURIComponent(project))}" data-watch="${esc(project)}" data-watching="${paused}" aria-label="${paused ? "Resume watching" : "Stop watching"} ${esc(project)}"${disabled}>${paused ? "Resume watching" : "Stop watching"}</button></li>`;
  }).join("");
  return `<section class="mod" aria-labelledby="watch-heading">
<div class="modh"><h2 class="h2" id="watch-heading">Watched projects</h2></div>
<form id="watch-add" class="watch-form"><div><button id="watch-submit" class="btn" type="submit"${disabled}>Choose project folder</button></div><p class="muted">Choose the root folder of a Git project set up with <code>warden init</code>. Stopping a watch pauses daemon checks and scheduled audits. Git hooks and recorded runs stay in place.</p><p role="status">${esc(watchSaving ? "Updating watched projects…" : watchMessage ?? "")}</p></form>
${rows ? `<ul class="watch-list">${rows}</ul>` : '<p class="pad muted">No watched projects yet.</p>'}
</section>`;
};

const signingValue = (label, content, file) => content === undefined ? ""
  : `<div><strong>${label}${file && content.binary ? " (base64)" : ""}</strong><pre>${esc(file ? content.text : JSON.stringify(content, null, 2))}</pre></div>`;

const signingChanges = (items, empty, { ruleNames, file = false }) => items.length
  ? `<ul>${items.map(({ name, change, before, after }) => `<li><details><summary><strong>${esc(change)}</strong> ${ruleNames.has(name) ? `<span title="${esc(name)}">${esc(ruleNames.get(name))}</span>` : `<code>${esc(name)}</code>`}</summary>
<div class="signing-values">${signingValue("Current", before, file)}${signingValue("Staged", after, file)}</div></details></li>`).join("")}</ul>`
  : `<p class="muted">${empty}</p>`;

const activationNotice = (view, project) => {
  const { activationWork, activationError } = view ?? {};
  const pending = activationWork?.project === project;
  const message = pending ? activationWork.message : activationError?.project === project ? activationError.message : undefined;
  return { pending, message };
};

const enrollmentNotice = (view, project) => {
  const { signingProject, signingNotice } = view ?? {};
  const pending = signingProject === project;
  const status = signingNotice?.project === project ? signingNotice.message : "";
  return { pending, status };
};

const activatableRuleNames = (checks) => new Map(checks.details.find(({ id }) => id === checks.activatablePack)?.checks.map(({ id, name }) => [id, name]));

const firstRunNote = (project, { receipt, packOn }) => receipt && packOn ? `<p><strong>First run</strong> · ${receipt.result === "fail" ? `Findings in ${plural(receipt.failedRules?.length ?? 0, "rule")}` : "4 rules passed"} ·
<a href="${href("run", { project, run: receipt.run })}">View rule results</a></p>` : "";

const signingFacts = (state, { signing, pending, project }) => {
  const stage = signing?.stage;
  const canApply = stage && !pending && (stage.verified || stage.canSign) && !signing.stale;
  const receipt = signing?.receipt;
  const packOn = state.data.checks?.packs.find(({ id }) => id === state.data.checks.activatablePack)?.on;
  const firstRun = firstRunNote(project, { receipt, packOn });
  return { stage, canApply, firstRun };
};

const activationStatusLine = (activation) => activation.message ? `<p role="${activation.pending ? "status" : "alert"}">${esc(activation.message)}</p>` : "";

const unstagedNote = (pack, firstRun) => pack ? (firstRun ? "" : '<p class="muted">Turn on Collection Folders to prepare four filesystem checks for the published branch.</p>') : '<p class="muted">No policy is staged for signing.</p>';

const packStageNote = (signing, pack) => pack ? `<p>${signing.stale ? "The active policy changed. Discard this review and prepare the pack again." : signing.change.enabled ? "Ready to enable. Warden will run all four rules after approval." : "Ready to disable."}</p>` : "";

const stagedReview = (ruleNames, { signing, stage, pack }) => `${packStageNote(signing, pack)}<p>Published audit branch <code>${esc(signing.ref)}</code></p>
<h3>Rule changes</h3>${signingChanges(stage.rules, "No rule changes.", { ruleNames })}
<details${stage.settings.length ? " open" : ""}><summary>Enrollment settings (${stage.settings.length})</summary>${signingChanges(stage.settings, "No enrollment setting changes.", { ruleNames })}</details>
<details><summary>Changed policy files (${stage.files.length})</summary>${signingChanges(stage.files, "No file changes.", { ruleNames, file: true })}</details>
<p>Policy revision <code>${esc(stage.revision)}</code></p>
`;

const packSigningForm = (signing, { stage, canApply, pending }) => `<form id="pack-signing" class="controls">
<button class="btn" type="submit"${canApply ? "" : " disabled"}>${stage.verified ? "Apply signed change" : signing.change.enabled ? "Sign and start first run" : "Sign and disable pack"}</button>
<button class="btn" type="submit" value="discard"${pending ? " disabled" : ""}>Discard review</button>
</form>`;

const enrollmentStatusText = ({ stage, pending, status }) => status || (pending ? "Complete or cancel the local signing prompt." : stage.verified ? "The staged policy is signed. Activate it separately." : stage.canSign ? "Unlock your owner key in the local prompt." : "Native policy signing is available on macOS.");

const signingForm = ({ pack, signing, stage, canApply, pending, status }) => pack ? packSigningForm(signing, { stage, canApply, pending }) : `<form id="enrollment-signing">
<button class="btn" type="submit" id="sign-policy"${pending || stage.verified || !stage.canSign ? ' aria-disabled="true"' : ""}>${stage.verified ? "Signature verified" : pending ? "Waiting for approval…" : "Sign reviewed policy"}</button>
</form>
<p role="status">${esc(enrollmentStatusText({ stage, pending, status }))}</p>`;

const stagedPanel = (ruleNames, panel) => `${stagedReview(ruleNames, panel)}${signingForm(panel)}`;

const signingReview = (ruleNames, panel) => panel.signing?.error ? `<p role="alert">${esc(panel.signing.error)}</p>`
  : !panel.stage ? unstagedNote(panel.pack, panel.firstRun)
  : stagedPanel(ruleNames, panel);

const signingPanelBody = (ruleNames, panel) => `<div class="watch-form signing-review">
${panel.pack ? activationStatusLine(panel.activation) : ""}
${panel.pack ? panel.firstRun : ""}
${signingReview(ruleNames, panel)}</div>`;

export const signingPanel = (state, selected, pack = false) => {
  const signing = pack ? state.data.activation : state.data.signing;
  const activation = activationNotice(state.view, selected.project);
  const ruleNames = pack ? activatableRuleNames(state.data.checks) : new Map();
  const enrollment = enrollmentNotice(state.view, selected.project);
  const pending = pack ? activation.pending : enrollment.pending;
  const facts = signingFacts(state, { signing, pending, project: selected.project });
  const panel = { pack, signing, activation, pending, status: enrollment.status, ...facts };
  return `<section ${pack ? 'class="pack-activation" aria-label="Collection Folders activation"' : 'class="mod" aria-labelledby="policy-signing"'}>
${pack ? "" : `<div class="modh"><h2 class="h2" id="policy-signing">Policy signing · ${esc(selected.project)}</h2></div>`}
${signingPanelBody(ruleNames, panel)}</section>`;
};

export const packsPage = (state) => {
  const { data } = state;
  const selected = selectedProject(state);
  const packContent = data.layersError ? apiError(data.layersError)
    : data.layers ? packCatalog(state, data.layers)
    : `<section class="mod" aria-labelledby="pack-config"><div class="modh"><h2 class="h2" id="pack-config" tabindex="-1">Packs${selected ? ` · ${esc(selected.project)}` : ""}</h2></div><p class="pad muted">${selected?.auditOnly ? "Pack settings require a watched checkout. This project uses a published audit." : "Add a project with a watched checkout to manage its packs."}</p></section>`;
  return `${pageHeading("Configuration", "Manage watched projects and packs.")}${watchPanel(state)}${packContent}`;
};

export const configurationPage = (state) => `${pageHeading("Configuration", "Manage the projects Warden watches.")}${watchPanel(state)}`;
