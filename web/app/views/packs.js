import { useState } from "react";
import { Fragment, h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { useResources } from "../bridges/use-resources.js";
import { useLeaveGuard } from "../bridges/leave-guard.js";
import { refreshResource, refreshProject, send } from "../store/resources.js";
import { navigate, pathFor } from "../store/route.js";
import { Empty, Held, PageHead, Pending, Problem, Section, Tag } from "./common.js";
import { useDirectory } from "./ring.js";
import { WatchPanel, useWatch } from "./settings.js";
import { pathTail, plural } from "../../dashboard-format.js";

export const query = (params) => new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined)).toString();

const READINESS = { Ready: "pass", "Needs setup": "err", Unavailable: "block" };

const Readiness = ({ status }) => h(Tag, { cls: READINESS[status] ?? "idle", text: status });

const toggled = (held, pack) => {
  const next = new Set(held);
  if (!next.delete(pack)) next.add(pack);
  return next;
};

export const useSetups = ({ project, root }) => {
  const [open, setOpen] = useState(() => new Set());
  const ids = [...open];
  const states = useResources(ids.map((pack) => `/api/project-pack-setup?${query({ project, pack, root })}`));
  return {
    open,
    toggle: (pack) => setOpen((held) => toggled(held, pack)),
    of: (pack) => (open.has(pack) ? states[ids.indexOf(pack)] : undefined),
  };
};

const SetupText = ({ detail }) => h(Fragment, null,
  detail.setup ? h("p", null, detail.setup) : null,
  detail.adapters.length === 0 ? h("p", { className: "muted" }, "No execution adapters required.") : h("ul", { className: "detail-list" }, detail.adapters.map((adapter) => h("li", { key: adapter.id },
    h("div", { className: "detail-meta" }, h("code", null, adapter.id), h(Readiness, { status: adapter.status })),
    h("p", null, adapter.setup)))));

const byStatement = (checks) => Map.groupBy(checks, (check) => check.statement);

const checkMeta = (check) => (check.adapter === null ? "Instruction" : [check.adapter, check.model, ...check.runs].filter(Boolean).join(" · "));

const CheckGroups = ({ checks }) => h("ul", { className: "detail-list" }, [...byStatement(checks)].map(([statement, group]) => h("li", { key: statement },
  h("strong", null, statement),
  group.map((check) => h("div", { key: check.id, className: "detail-meta muted" }, h("code", null, check.id), h("span", null, checkMeta(check)))))));

const PackDetails = ({ detail }) => h("div", { className: "pack-detail-body" },
  h("div", null, h("h4", null, "Checks"), detail.checks.length ? h(CheckGroups, { checks: detail.checks }) : h("p", { className: "muted" }, "This pack has no checks.")),
  h("div", null, h("h4", null, "Setup"), h(SetupText, { detail })));

export const SetupDisclosure = ({ pack, setups, includeChecks = false }) => {
  const open = setups.open.has(pack);
  const id = `setup-${encodeURIComponent(pack)}`;
  const action = open ? "Hide" : "Show";
  return h("div", { className: "pack-setup" },
    h("button", { type: "button", className: "btn btn-quiet", "aria-expanded": open, "aria-controls": id, "aria-label": `${action} setup for ${pack}`, onClick: () => setups.toggle(pack) }, `${action} setup`),
    h("div", { id, className: "pack-setup-body", hidden: !open }, open ? h(Held, { state: setups.of(pack), what: "setup" }, (detail) => (includeChecks ? h(PackDetails, { detail }) : h(SetupText, { detail }))) : null));
};

const EMPTY = { target: undefined, changes: new Map() };

const drafted = (held, { settings, pack, enabled }) => {
  const saved = settings.packs.find((entry) => entry.id === pack);
  const changes = new Map(held.changes);
  if (enabled === saved.on) changes.delete(pack);
  else changes.set(pack, enabled);
  if (changes.size === 0) return EMPTY;
  return { target: held.target ?? { root: settings.root, revision: settings.revision }, changes };
};

const savedNotice = (saved) => {
  const text = saved.changed ? "Pack settings saved. Run warden compile and sign the policy commit in the project repository." : "No changes to save.";
  const missing = [...new Set(Object.values(saved.waiting ?? {}))];
  return { text: missing.length ? `${text} Missing inputs: ${missing.join("; ")}.` : text };
};

const savePacks = async (project, { target, changes }) => savedNotice(await send(`/api/packs?${query({ project, root: target.root })}`, {
  revision: target.revision,
  changes: [...changes].map(([id, enabled]) => ({ id, enabled })),
}));

export const usePackDraft = ({ project, source, blocked = false }) => {
  const [draft, setDraft] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(undefined);
  useLeaveGuard(draft.changes.size > 0 || saving);
  const reload = () => refreshResource(source).then(() => refreshProject(project));
  const save = async () => {
    if (draft.changes.size === 0 || saving || blocked) return;
    setSaving(true);
    setNotice(undefined);
    try {
      setNotice(await savePacks(project, draft));
      setDraft(EMPTY);
      await reload();
    } catch (error) {
      setNotice({ error: error.reply ?? { error: error.message } });
    } finally {
      setSaving(false);
    }
  };
  const toggle = (settings, pack, enabled) => {
    setDraft((held) => drafted(held, { settings, pack, enabled }));
    setNotice(undefined);
  };
  const discard = () => {
    setDraft(EMPTY);
    setNotice(undefined);
    void reload();
  };
  return { changes: draft.changes, saving, notice, save, toggle, discard };
};

export const onSubmit = (action) => (event) => {
  event.preventDefault();
  void action();
};

const draftStatus = (draft) => draft.notice?.text ?? (draft.changes.size ? plural(draft.changes.size, "unsaved change") : "");

export const PackActions = ({ draft, blocked = false, place = "bottom" }) => {
  const idle = draft.changes.size === 0 || draft.saving;
  const pending = draft.changes.size > 0 || draft.saving;
  return h("div", { className: `pack-bar pack-bar-${place}${pending ? " pack-bar-pending" : ""}` },
    h("div", { className: "pack-bar-actions" },
      h("button", { type: "submit", className: "btn btn-primary", disabled: idle || blocked }, draft.saving ? "Saving…" : "Save pack changes"),
      h("button", { type: "button", className: "btn", disabled: idle, onClick: draft.discard }, "Discard changes"),
      h("span", { role: "status" }, draftStatus(draft))),
    h(Problem, { error: draft.notice?.error }));
};

export const PackCheckbox = ({ pack, checked, disabled, unsaved, onChange }) => h("label", { className: "pack-toggle" },
  h("input", { type: "checkbox", role: "switch", checked, disabled, "aria-label": `${pack} pack`, onChange: (event) => onChange(event.target.checked) }),
  checked ? "On" : "Off",
  unsaved ? h("span", { className: "unsaved" }, "Unsaved") : null);

const rootLabels = (roots) => {
  const tails = roots.map(pathTail);
  return roots.map((root, i) => (tails.indexOf(tails[i]) === tails.lastIndexOf(tails[i]) ? tails[i] : root));
};

const useRoots = (project) => useResource("/api/projects").data?.projects?.find((entry) => entry.project === project)?.roots ?? [];

export const CheckoutPicker = ({ project, selected, page, disabled = false }) => {
  const roots = useRoots(project);
  if (roots.length < 2) return h("div", { className: "checkout" }, h("span", { className: "field-label" }, "Checkout"), h("span", { className: "mono", title: selected }, selected));
  const labels = rootLabels(roots);
  const choose = (event) => navigate(pathFor(page, { project, root: event.target.value }));
  return h("label", { className: "checkout" }, h("span", { className: "field-label" }, "Checkout"),
    h("select", { value: selected, disabled, title: selected, onChange: choose }, roots.map((root, i) => h("option", { key: root, value: root }, labels[i]))));
};

const GROUPS = [["enabled-packs", "Enabled in this checkout", true], ["disabled-packs", "Disabled in this checkout", false]];

const PackState = ({ on, required }) => (on
  ? h("span", { className: "pack-on" }, h("i", { "aria-hidden": true }), required ? "On · Required" : "On")
  : h("span", { className: "muted" }, "Off"));

const PackOption = ({ pack, settings, draft, busy }) => {
  const saved = settings.packs.find((entry) => entry.id === pack.id);
  const checked = draft.changes.get(pack.id) ?? saved?.on ?? pack.on;
  return h("li", null,
    h("a", { href: `#pack-info-${pack.id}` }, pack.id),
    saved && !saved.required
      ? h(PackCheckbox, { pack: pack.id, checked, disabled: busy, unsaved: draft.changes.has(pack.id), onChange: (on) => draft.toggle(settings, pack.id, on) })
      : h(PackState, { on: pack.on, required: saved?.required }));
};

const PackOptions = ({ layers, draft, busy }) => h("div", { className: "pack-options" }, GROUPS.map(([id, title, on]) => {
  const packs = layers.packs.filter((pack) => pack.on === on);
  return h("section", { key: id, "aria-labelledby": id },
    h("h3", { id }, title, h("span", { className: "muted" }, packs.length)),
    packs.length ? h("ul", null, packs.map((pack) => h(PackOption, { key: pack.id, pack, settings: layers.packSettings, draft, busy }))) : h("p", { className: "muted" }, "None"));
}));

const PackToolbar = ({ layers, draft }) => h("div", { className: "pack-toolbar" },
  h(CheckoutPicker, { project: layers.project, selected: layers.packSettings.root, page: "packs", disabled: draft.saving || draft.changes.size > 0 }),
  h("p", null, "Changes apply to this checkout. New packs cover all paths. After saving, run ", h("code", null, "warden compile"), " with this Warden build and sign the commit."));

const PackArticle = ({ pack, setups }) => h("article", { className: "pack-entry", id: `pack-info-${pack.id}`, "aria-labelledby": `pack-title-${pack.id}`, tabIndex: -1 },
  h("header", null, h("h3", { id: `pack-title-${pack.id}` }, pack.id), h("p", { className: "muted" }, `${pack.source} · ${plural(pack.rules, "rule")}`)),
  h(SetupDisclosure, { pack: pack.id, setups, includeChecks: true }));

const ordered = (packs) => [...packs.filter((pack) => pack.on), ...packs.filter((pack) => !pack.on)];

const PackCatalog = ({ layers, draft, watch }) => {
  const setups = useSetups({ project: layers.project, root: layers.root });
  const busy = draft.saving || watch.saving;
  return h(Fragment, null,
    h(Section, { id: "pack-config", title: `Packs · ${layers.project}` },
      h("form", { onSubmit: onSubmit(draft.save) },
        h(PackToolbar, { layers, draft }),
        layers.packs.length ? h(PackOptions, { layers, draft, busy }) : h(Empty, null, "No packs available for this checkout."),
        h(PackActions, { draft, blocked: watch.saving }))),
    layers.packs.length ? h(Section, { id: "pack-details", title: "Checks and setup", aside: "Readiness is measured in this checkout and dashboard process." },
      ordered(layers.packs).map((pack) => h(PackArticle, { key: pack.id, pack, setups }))) : null);
};

const layersPath = (project, root) => `/api/layers?${query({ project, view: "settings", root })}`;

const PackSettings = ({ project, root, draft, watch }) => {
  const state = useResource(layersPath(project, root));
  return h(Held, { state, what: "pack settings" }, (layers) => h(PackCatalog, { layers, draft, watch }));
};

const PacksUnavailable = ({ project, auditOnly }) => h(Section, { id: "pack-config", title: `Packs · ${project}` },
  h(Empty, null, auditOnly ? "Pack settings require a watched checkout. This project uses a published audit." : "Add a project with a watched checkout to manage its packs."));

const PackContent = ({ project, root, draft, watch }) => {
  const directory = useDirectory();
  if (directory.data === undefined) return h(Pending, { what: "projects" });
  const entry = directory.data.projects.find((p) => p.project === project);
  if (!entry || entry.auditOnly) return h(PacksUnavailable, { project, auditOnly: Boolean(entry?.auditOnly) });
  return h(PackSettings, { project, root, draft, watch });
};

const PacksBody = ({ project, root }) => {
  const watch = useWatch();
  const draft = usePackDraft({ project, source: layersPath(project, root), blocked: watch.saving });
  return h("div", { className: "page" },
    h(PageHead, { title: "Packs", sub: "Turn packs on or off and see what each one needs." }),
    h(WatchPanel, { watch, blocked: draft.changes.size > 0 || draft.saving }),
    h(PackContent, { project, root, draft, watch }));
};

export const PacksPage = ({ project, at }) => {
  const root = at.params.get("root") ?? undefined;
  return h(PacksBody, { key: root ?? "", project, root });
};
