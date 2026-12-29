// PQ-workspace.1, ported from Context Manager's `workspace.addsListed` (addsToWorkspaceGaps in
// [services]/plugin-service/compliance/main/checks/addsToWorkspace.ts, and the Registry Service rules
// it calls in contributions/contribution-part-admission.ts). Everything a plugin adds is listed under
// Settings > Plugins > Adds to workspace with its own switch, or the row says why it has none.
// It compares each plugin with the slots every plugin and `hostSlots` declare, so it loads every plugin first.
import { definitionOf, plugins } from "./rules.js";

const RENDERER_ROLES = ["activity", "panel", "right-context-panel", "workspace-tab", "dialog", "overlay"];
const unversioned = (id) => (id.includes("@") ? id.slice(0, id.lastIndexOf("@")) : id);
const key = (slot, id) => `${slot}\0${id}`;
const features = (manifest) => manifest?.features ?? [];
const all = (manifest, field) => features(manifest).flatMap((f) => f[field] ?? []);

const slotIsPart = (slot) => {
  const presentation = slot.purpose === "effect" ? "nonvisual" : slot.presentation ?? (slot.purpose === "container" ? "visual" : "nonvisual");
  return presentation === "visual" || presentation === "mixed";
};

// The namespaces whose `.activity` slot comes with a slot for every other renderer role, among one owner's slots.
const rendererLayouts = (slots) => slots.flatMap((slot) => {
  if (!slot.id.endsWith(".activity")) return [];
  const namespace = slot.id.slice(0, -".activity".length);
  return RENDERER_ROLES.every((role) => slots.some((s) => s.id === `${namespace}.${role}`)) ? [namespace] : [];
});

const namesPanel = (data, panels) => typeof data?.panel === "string" && panels.has(data.panel);

const switchedPanelIds = (data) => new Set([...(data?.panelIds ?? []),
  ...(data?.contributes ?? []).flatMap((entry) => (typeof entry.visibility?.legacy?.panelId === "string" ? [entry.visibility.legacy.panelId] : []))]);

const isLayoutOwn = (slot, layout) => layout !== undefined && (slot === `${layout}.notice-related@1` || slot === `${layout}.workspace-tab@1`);

const namesTab = (entry) => entry.slot.endsWith(".workspace-tab@1") && typeof entry.data?.viewId === "string" && typeof entry.data?.label === "string";

// Whether an SDK entry gets a Show switch of its own (sdkEntryOwnVisibility).
const sdkOwnSwitch = (entry, layout, slot, panels) => {
  if (isLayoutOwn(entry.slot, layout)) return false;
  if (entry.slot.endsWith(".notice-related@1") || namesTab(entry)) return true;
  return slot !== undefined && slotIsPart(slot) && !namesPanel(entry.data, panels);
};

// One plugin folder's plugin.json and loaded manifest, or the finding that says why they cannot be read.
const loadOwner = (input, p) => {
  const entry = p.has.has("plugin.ts") ? p.path("plugin.ts") : p.has.has("plugin.json") ? p.path("plugin.json") : p.anchor;
  const at = (message, doThis) => ({ file: entry, line: 1, message: `${p.folder}: ${message}`, doThis });
  let data;
  try {
    if (p.has.has("plugin.json")) data = JSON.parse(input.read(p.path("plugin.json")));
  } catch (cause) {
    return { problem: at(`plugin.json does not parse, so what it adds cannot be checked: ${cause.message}`, `Fix the JSON in ${p.path("plugin.json")}.`) };
  }
  try {
    const manifest = p.has.has("plugin.ts") ? definitionOf(input.load(entry))?.manifest : undefined;
    if (!manifest && !data) return { problem: at("No plugin declaration was available to check workspace additions.", `Export the result of definePlugin from ${p.path("plugin.ts")}.`) };
    return { entry, at, data, manifest };
  } catch (cause) {
    return { problem: at(`plugin.ts does not load, so what it adds cannot be checked: ${cause.message}`, `Make ${entry} load with Node: install the project's dependencies and fix the error.`) };
  }
};

// The slots in view and the renderer layout's namespace. The first declaration of a slot id wins, as in the
// renderer catalog; an SDK slot counts only with a purpose or presentation.
const catalog = (owners, hostSlots) => {
  const slots = new Map();
  const sdk = owners.flatMap((o) => all(o.manifest, "ownedSlots")).filter((s) => s.purpose !== undefined || s.presentation !== undefined);
  for (const slot of [...hostSlots, ...owners.flatMap((o) => o.data?.slots ?? []), ...sdk]) {
    if (!slots.has(unversioned(slot.id))) slots.set(unversioned(slot.id), slot);
  }
  const layouts = [...rendererLayouts(hostSlots), ...owners.flatMap((o) => rendererLayouts(o.data?.slots ?? []))];
  return { slots, layout: layouts.length === 1 ? layouts[0] : undefined };
};

// Whether a contribution that no part groups and no plugin.json visibility covers still has a switch.
const switched = ({ id, slot: ref, data }, slot, owner, view) =>
  !slotIsPart(slot) || owner.declared.has(key(ref, id)) || namesPanel(data, owner.panels)
  || sdkOwnSwitch({ id, slot: ref, data }, view.layout, slot, owner.panels);

const contributionGaps = ({ data, manifest, at }, view, unknown) => {
  const parts = [...(data?.contributionParts ?? []), ...(manifest?.parts ?? [])];
  const grouped = new Set(parts.flatMap((part) => (part.members ?? []).filter((m) => "slot" in m)).map((m) => key(m.slot, m.contributionId)));
  const owner = { declared: new Map((data?.contributes ?? []).map((e) => [key(e.slot, e.id), e])), panels: switchedPanelIds(data) };
  const seen = new Set();
  return [...(data?.contributes ?? []), ...all(manifest, "contributions")].flatMap((entry) => {
    const k = key(entry.slot, entry.id);
    const repeat = seen.has(k);
    seen.add(k);
    if (repeat || grouped.has(k) || owner.declared.get(k)?.visibility) return [];
    const slot = view.slots.get(unversioned(entry.slot));
    if (!slot) unknown.set(entry.slot, (unknown.get(entry.slot) ?? 0) + 1);
    return !slot || switched(entry, slot, owner, view) ? []
      : [at(`contribution '${entry.id}' on '${entry.slot}' has no Show switch.`, `Name contribution '${entry.id}' in a part, or declare it in plugin.json with visibility.`)];
  });
};

const automationGaps = ({ manifest, at }) => all(manifest, "automations")
  .filter((a) => a.activation !== undefined && a.activation !== "automatic" && a.activation !== "user-started")
  .map((a) => at(`automation '${a.id}' has no switch and is not user-started.`, `Make automation '${a.id}' automatic or user-started.`));

// What the row cannot judge yet: named in the record, never a pass or a failure.
const notCovered = ({ manifest }, unknown) => {
  const providedInPart = new Set((manifest?.parts ?? []).flatMap((part) => (part.members ?? []).flatMap((m) => ("contract" in m ? [m.contributionId] : []))));
  const count = (n, what) => (n ? [`${n} ${what}`] : []);
  return [
    ...[...unknown].map(([ref, n]) => `${n} contribution${n === 1 ? "" : "s"} on '${ref}', whose owner declares no presentation`),
    ...count(all(manifest, "services").length, "services"),
    ...count(all(manifest, "cliCommands").length, "CLI commands"),
    ...count(all(manifest, "provides").filter((row) => !providedInPart.has(row.id)).length, "provides rows outside a part"),
  ];
};

export const addsListed = (input) => {
  const owners = plugins(input).map((p) => loadOwner(input, p));
  const judged = owners.filter((o) => o.problem === undefined && (o.data !== undefined || o.manifest !== undefined));
  const view = catalog(judged, input.settings.hostSlots);
  return [...owners.flatMap((o) => (o.problem ? [o.problem] : [])), ...judged.flatMap((owner) => {
    const unknown = new Map();
    const gaps = [...contributionGaps(owner, view, unknown), ...automationGaps(owner)];
    const open = notCovered(owner, unknown);
    input.recordValidation?.({ path: owner.entry, check: "Adds to workspace", outcome: gaps.length ? "failed" : "passed", ...(open.length ? { detail: `Not judged: ${open.join("; ")}` } : {}) });
    return gaps;
  })];
};
