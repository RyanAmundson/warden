import { useState } from "react";
import { Fragment, h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { refreshResource, refreshProject, send } from "../store/resources.js";
import { Empty, Held, Link, Problem, Section, Tag } from "./common.js";
import { ProjectFrame } from "./project.js";
import { PackActions, PackCheckbox, SetupDisclosure, onSubmit, usePackDraft, useSetups } from "./packs.js";
import { BAND_TEXT, plural, titleCase } from "../../dashboard-format.js";

const q = encodeURIComponent;

const checksPath = (project) => `/api/project-checks?project=${q(project)}&view=checks`;

const activationPath = (project) => `/api/pack-activation?project=${q(project)}`;

const enrollmentPath = (project) => `/api/enrollment-signing?project=${q(project)}`;

const failureOf = (error) => error.reply ?? { error: error.message };

const RECORDED = { pass: "Passed", fail: "Finding", killed: "Timed out", error: "Could not run" };

const receiptResult = (receipt, id) => {
  const recorded = receipt?.ruleOutcomes?.[id];
  if (recorded) return recorded.reason ?? RECORDED[recorded.status];
  if (!receipt?.ruleDetails?.[id]) return undefined;
  return receipt.failedRules?.includes(id) ? "Finding" : "Passed";
};

const bandSections = (checks) => {
  const seen = new Set();
  const place = ([pack, rules]) => {
    const first = !seen.has(pack.id);
    seen.add(pack.id);
    return { pack, rules, first };
  };
  const bands = checks.bands.map((band) => ({
    label: titleCase(band.name.toLowerCase()),
    sections: checks.details.map((pack) => [pack, pack.checks.filter((rule) => band.kinds.includes(rule.kind))]).filter(([, rules]) => rules.length).map(place),
  })).filter((band) => band.sections.length);
  const bare = checks.details.filter((pack) => pack.checks.length === 0).map((pack) => place([pack, []]));
  return { bands, bare };
};

const packRuleState = (id, { checks, draft, activation, setups }) => {
  const setting = checks.packs.find((entry) => entry.id === id);
  const enabled = draft?.changes.get(id) ?? setting.on;
  const activatable = checks.activatablePack === id;
  const receipt = enabled && activatable ? activation?.data?.receipt : undefined;
  const waiting = setups.of(id)?.data?.waiting ?? checks.waiting;
  return { setting, enabled, activatable, receipt, waiting };
};

const RuleState = ({ automated, on, needs, ready }) => {
  if (!automated) return null;
  if (!on) return h(Tag, { cls: "idle", text: "Off" });
  if (needs) return h(Tag, { cls: "err", text: "Waiting" });
  return h(Tag, { cls: "pass", text: ready ? "Active" : "Enabled" });
};

const RuleRow = ({ rule, state }) => {
  const automated = rule.kind !== "instruction";
  const on = state.setting.on;
  const needs = automated && on ? state.waiting?.[rule.id] : undefined;
  const result = receiptResult(state.receipt, rule.id) ?? (automated ? rule.runs.join(" · ") : "Written guidance");
  return h("li", { className: "check-row" },
    h("div", null, h("strong", { title: rule.id }, rule.name), h("p", null, rule.statement), needs ? h("p", { className: "needs-note" }, `Needs ${needs}`) : null),
    h("div", { className: "check-result" }, h(RuleState, { automated, on, needs, ready: state.waiting !== undefined }), h("span", { className: "muted" }, result)));
};

const PackToggle = ({ pack, state, first, ctx }) => {
  const editable = !ctx.checks.needsSignature || state.activatable;
  if (first && !state.setting.required && editable) {
    return h(PackCheckbox, { pack, checked: state.enabled, disabled: ctx.locked, unsaved: ctx.draft?.changes.has(pack), onChange: (on) => ctx.onToggle(pack, on) });
  }
  const text = state.setting.required ? "Required" : "On";
  return h(Tag, { cls: state.enabled ? "pass" : "idle", text: state.enabled ? text : "Off" });
};

const PackPanel = ({ band, pack, rules, first, ctx }) => {
  const state = packRuleState(pack.id, ctx);
  const id = `pack-${band}-${pack.id}`;
  return h("section", { className: "panel pack-panel", "aria-labelledby": id },
    h("div", { className: "panel-head" }, h("h3", { id }, state.activatable ? "Collection Folders" : pack.id), h(PackToggle, { pack: pack.id, state, first, ctx })),
    first && state.activatable ? h(ActivationPanel, { ctx }) : null,
    rules.length ? h("ul", { className: "check-list" }, rules.map((rule) => h(RuleRow, { key: rule.id, rule, state }))) : null,
    first ? h(SetupDisclosure, { pack: pack.id, setups: ctx.setups }) : null);
};

const Band = ({ title, note, sections, ctx }) => h("section", { className: "check-band", "aria-label": title },
  h("header", { className: "band-head" }, h("h2", null, title), note ? h("p", null, note) : null),
  sections.map((section) => h(PackPanel, { key: section.pack.id, band: title, ...section, ctx })));

const CheckBands = ({ ctx }) => {
  const { bands, bare } = bandSections(ctx.checks);
  if (bands.length + bare.length === 0) return h(Empty, null, "No packs are available.");
  return h(Fragment, null,
    bands.map((band) => h(Band, { key: band.label, title: band.label, note: BAND_TEXT[band.label.toLowerCase()], sections: band.sections, ctx })),
    bare.length ? h(Band, { title: "Packs without checks", sections: bare, ctx }) : null);
};

const SignedValue = ({ label, content, file }) => {
  if (content === undefined) return null;
  return h("div", null,
    h("strong", null, `${label}${file && content.binary ? " (base64)" : ""}`),
    h("pre", null, file ? content.text : JSON.stringify(content, null, 2)));
};

const ChangeName = ({ name, ruleNames }) => (ruleNames.has(name) ? h("span", { title: name }, ruleNames.get(name)) : h("code", null, name));

const Changes = ({ items, empty, ruleNames, file = false }) => {
  if (items.length === 0) return h("p", { className: "muted" }, empty);
  return h("ul", { className: "signing-changes" }, items.map(({ name, change, before, after }) => h("li", { key: `${change}-${name}` },
    h("details", null,
      h("summary", null, h("strong", null, change), " ", h(ChangeName, { name, ruleNames })),
      h("div", { className: "signing-values" }, h(SignedValue, { label: "Current", content: before, file }), h(SignedValue, { label: "Staged", content: after, file }))))));
};

const StagedReview = ({ signing, ruleNames }) => {
  const { stage } = signing;
  return h("div", { className: "signing-review" },
    h("p", null, "Published audit branch ", h("code", null, signing.ref)),
    h("h4", null, "Rule changes"),
    h(Changes, { items: stage.rules, empty: "No rule changes.", ruleNames }),
    h("details", { open: stage.settings.length > 0 }, h("summary", null, `Enrollment settings (${stage.settings.length})`), h(Changes, { items: stage.settings, empty: "No enrollment setting changes.", ruleNames })),
    h("details", null, h("summary", null, `Changed policy files (${stage.files.length})`), h(Changes, { items: stage.files, empty: "No file changes.", ruleNames, file: true })),
    h("p", null, "Policy revision ", h("code", null, stage.revision)));
};

const usePublishedChange = (project) => {
  const [pending, setPending] = useState(undefined);
  const [failure, setFailure] = useState(undefined);
  const run = async (endpoint, body, message) => {
    if (pending) return;
    setPending(message);
    setFailure(undefined);
    try {
      await send(`/api/${endpoint}?project=${q(project)}`, body);
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setPending(undefined);
      await Promise.all([refreshResource(checksPath(project)), refreshResource(activationPath(project))]);
      refreshProject(project);
    }
  };
  return { pending, failure, run };
};

const activationBlocked = (stage, { discard, stale }) => !stage || (!discard && (stale || (!stage.verified && !stage.canSign)));

const activationMessage = (stage, discard) => {
  if (discard) return "Discarding the pending change…";
  return stage.verified ? "Applying the signed policy…" : "Approve the policy change in the local prompt.";
};

const submitActivation = (work, signing, discard) => {
  const { stage, change, stale } = signing;
  if (activationBlocked(stage, { discard, stale })) return;
  const message = activationMessage(stage, discard);
  const body = { revision: stage.revision, ...(discard ? { discard } : {}) };
  void work.run("pack-activation", body, !discard && change.enabled ? `${message} Warden will run all rules in the pack on the published branch.` : message);
};

const stageNote = (signing) => {
  if (signing.stale) return "The active policy changed. Discard this review and prepare the pack again.";
  return signing.change.enabled ? "Ready to enable. Warden will run all rules in the pack after approval." : "Ready to disable.";
};

const applyLabel = (signing) => {
  if (signing.stage.verified) return "Apply signed change";
  return signing.change.enabled ? "Sign and start first run" : "Sign and disable pack";
};

const ActivationForm = ({ signing, work }) => {
  const { stage, stale } = signing;
  const canApply = !work.pending && (stage.verified || stage.canSign) && !stale;
  return h("div", { className: "signing-actions" },
    h("button", { type: "button", className: "btn btn-primary", disabled: !canApply, onClick: () => submitActivation(work, signing, false) }, applyLabel(signing)),
    h("button", { type: "button", className: "btn", disabled: Boolean(work.pending), onClick: () => submitActivation(work, signing, true) }, "Discard review"));
};

const firstRunOf = ({ checks, activation }) => {
  const receipt = activation.data?.receipt;
  const packOn = checks.packs.find(({ id }) => id === checks.activatablePack)?.on;
  return receipt && packOn ? receipt : undefined;
};

const FirstRun = ({ receipt, project }) => h("p", null,
  h("strong", null, "First run"),
  ` · ${receipt.result === "fail" ? `Findings in ${plural(receipt.failedRules?.length ?? 0, "rule")}` : "All rules passed"} · `,
  h(Link, { page: "run", params: { project, run: receipt.run } }, "View rule results"));

const activatableNames = (checks) => new Map(checks.details.find(({ id }) => id === checks.activatablePack)?.checks.map(({ id, name }) => [id, name]));

const ActivationReview = ({ signing, ctx, firstRun }) => {
  if (!signing.stage) return firstRun ? null : h("p", { className: "muted" }, "Turn on Collection Folders to prepare four filesystem checks for the published branch.");
  return h(Fragment, null,
    h("p", null, stageNote(signing)),
    h(StagedReview, { signing, ruleNames: activatableNames(ctx.checks) }),
    h(ActivationForm, { signing, work: ctx.work }));
};

const ActivationPanel = ({ ctx }) => {
  const firstRun = firstRunOf(ctx);
  return h("div", { className: "signing pack-activation", role: "group", "aria-label": "Collection Folders activation" },
    ctx.work.pending ? h("p", { role: "status" }, ctx.work.pending) : h(Problem, { error: ctx.work.failure }),
    firstRun ? h(FirstRun, { receipt: firstRun, project: ctx.project }) : null,
    h(Held, { state: ctx.activation, what: "the activation review" }, (signing) => h(ActivationReview, { signing, ctx, firstRun })));
};

const enrollmentStatus = ({ stage, pending, notice }) => {
  if (notice) return notice;
  if (pending) return "Complete or cancel the local signing prompt.";
  if (stage.verified) return "The staged policy is signed. Activate it separately.";
  return stage.canSign ? "Unlock your owner key in the local prompt." : "Native policy signing is available on macOS.";
};

const signLabel = (stage, pending) => {
  if (stage.verified) return "Signature verified";
  return pending ? "Waiting for approval…" : "Sign reviewed policy";
};

const NO_NAMES = new Map();

const EnrollmentReview = ({ signing, pending, notice, sign }) => {
  const { stage } = signing;
  if (!stage) return h("p", { className: "muted" }, "No policy is staged for signing.");
  return h(Fragment, null,
    h(StagedReview, { signing, ruleNames: NO_NAMES }),
    h("div", { className: "signing-actions" }, h("button", { type: "button", className: "btn btn-primary", "aria-disabled": pending || stage.verified || !stage.canSign, onClick: () => sign(stage) }, signLabel(stage, pending))),
    h("p", { role: "status" }, enrollmentStatus({ stage, pending, notice })));
};

const EnrollmentPanel = ({ project }) => {
  const path = enrollmentPath(project);
  const state = useResource(path);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const sign = async (stage) => {
    if (!stage.canSign || stage.verified || pending) return;
    setPending(true);
    setNotice("");
    try {
      await send(path, { revision: stage.revision });
    } catch (error) {
      setNotice(error.message);
    } finally {
      setPending(false);
      await refreshResource(path);
    }
  };
  return h(Section, { id: "policy-signing", title: `Policy signing · ${project}` },
    h("div", { className: "signing" }, h(Held, { state, what: "the signing review" }, (signing) => h(EnrollmentReview, { signing, pending, notice, sign }))));
};

const DraftChecks = ({ project, checks }) => {
  const draft = usePackDraft({ project, source: checksPath(project) });
  const setups = useSetups({ project });
  const ctx = { checks, project, draft, setups, locked: draft.saving, onToggle: (pack, on) => draft.toggle(checks, pack, on) };
  return h("form", { className: "stack", onSubmit: onSubmit(draft.save) },
    h(CheckBands, { ctx }),
    h(PackActions, { draft, place: "float" }));
};

const SignedChecks = ({ project, checks }) => {
  const activation = useResource(activationPath(project));
  const work = usePublishedChange(project);
  const setups = useSetups({ project });
  const onToggle = (pack, enabled) => {
    if (pack !== checks.activatablePack || activation.data?.stage) return;
    void work.run("packs", { revision: checks.revision, changes: [{ id: pack, enabled }] }, "Preparing Collection Folders…");
  };
  const locked = Boolean(activation.data?.stage || work.pending || activation.error);
  const ctx = { checks, project, setups, activation, work, locked, onToggle };
  return h("div", { className: "stack" }, h(CheckBands, { ctx }), h(EnrollmentPanel, { project }));
};

const ChecksBody = ({ project }) => {
  const state = useResource(checksPath(project));
  return h(Held, { state, what: "checks" }, (checks) => h(checks.needsSignature ? SignedChecks : DraftChecks, { project, checks }));
};

export const ChecksPage = ({ project }) => h(ProjectFrame, { project, tab: "checks" }, () => h(ChecksBody, { project }));
