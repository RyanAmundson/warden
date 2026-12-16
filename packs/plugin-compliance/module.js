// The manifest checks. An SDK manifest is composed from
// features when plugin.ts runs, so these rows run through Warden's module
// adapter, whose `load` hands the check plugin.ts's exports as data.
import { createHash } from "node:crypto";
import { lineOf, plugins } from "./rules.js";

const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const PEER_ID = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.([a-z0-9][a-z0-9-]*)(?:@(\d+))?$/;
const VERSIONED_ID = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.([a-z0-9][a-z0-9-]*)@(\d+)$/;

// True when `text` names `id` whole, so `x.y@1` is not found in `x.y@10` or `ax.y@1`.
const namesId = (text, id) => new RegExp(`(?<![\\w.-])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d)`).test(text);

// A schema's fingerprint: sha256 of its JSON with sorted keys, so key order never counts as a change.
// The adapter hands functions over as { $function }; they hash as JSON.stringify leaves them, so a
// fingerprint matches one taken from the live manifest.
const isFunction = (v) => typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 && typeof v.$function === "string";
const fingerprint = (value) => {
  const sorted = (v) => (Array.isArray(v) ? v.map((item) => (isFunction(item) ? null : sorted(item)))
    : typeof v === "object" && v !== null ? Object.fromEntries(Object.keys(v).filter((k) => !isFunction(v[k])).sort().map((k) => [k, sorted(v[k])]))
      : v);
  return createHash("sha256").update(JSON.stringify(sorted(value))).digest("hex").slice(0, 16);
};

const serviceLock = (service) => Object.fromEntries(Object.entries(service.methods ?? {})
  .map(([name, method]) => [name, fingerprint({ side: service.side, input: method.input ?? null, result: method.result })]));

const slotLock = (slot) => ({ slot: fingerprint({ entry: slot.entry, instance: slot.instance ?? null, cardinality: slot.cardinality, contract: slot.contract ?? null, kinds: slot.kinds ?? null }) });

const accept = (accepted, id, majors) => {
  for (const major of majors ?? []) accepted.add(`${id}@${major}`);
};

// Every contract the manifest publishes, as `<id>@<major>` to each part's fingerprint, and the older majors it still accepts.
const publishedContracts = (manifest) => {
  const lock = {};
  const accepted = new Set();
  for (const feature of manifest.features ?? []) {
    for (const service of feature.services ?? []) {
      lock[`${service.id}@${service.version}`] = serviceLock(service);
      accept(accepted, service.id, service.accepts);
    }
    for (const slot of feature.ownedSlots ?? []) {
      lock[slot.id] = slotLock(slot);
      accept(accepted, slot.id.slice(0, slot.id.lastIndexOf("@")), slot.accepts);
    }
  }
  return { lock, accepted };
};

const isRegistry = (ts, receiver) => (ts.isIdentifier(receiver) && receiver.text === "registry")
  || (ts.isPropertyAccessExpression(receiver) && receiver.name.text === "registry");

const requestedId = (ts, node, consts) => {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== "request") return undefined;
  const [target] = node.arguments;
  if (!isRegistry(ts, node.expression.expression) || !target) return undefined;
  if (ts.isStringLiteralLike(target)) return target.text;
  return ts.isIdentifier(target) ? consts.get(target.text) : undefined;
};

// The peer services the plugin's production code requests: each `registry.request(target, …)`
// whose target is a string literal, or a `const` in the same file set to one, outside the plugin's own
// namespaces and `host`.
// ponytail: a target held in a variable or read from slot data is not followed; the slot's entry schema is that link's contract.
const peerRequests = (ts, files, own) => {
  const found = [];
  for (const file of files) {
    const consts = new Map();
    const collect = (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isStringLiteralLike(node.initializer)
        && ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const) !== 0) consts.set(node.name.text, node.initializer.text);
      ts.forEachChild(node, collect);
    };
    collect(file.source);
    const visit = (node) => {
      const id = requestedId(ts, node, consts);
      const match = id === undefined ? null : PEER_ID.exec(id);
      if (match && match[1] !== "host" && !own.has(match[1])) found.push({ id, file: file.file, line: lineOf(file, node), versioned: match[3] !== undefined });
      ts.forEachChild(node, visit);
    };
    visit(file.source);
  }
  return found;
};

// Whether some test file in the plugin carries `tag`, such as `[contract:dispatch.runs@1]`, in its text.
const testsCarry = (files, tag) => files.some((file) => TEST.test(file.rel) && file.source.text.includes(tag));

const repeats = (ids) => ids.filter((id, i) => ids.indexOf(id) !== i);
const namespaceOf = (id) => id.slice(0, id.indexOf("."));

// The definePlugin result among plugin.ts's exports: an object with a manifest and a main function.
const definitionOf = (exported) => Object.values(exported).find((value) => typeof value === "object" && value !== null
  && typeof value.manifest === "object" && value.manifest !== null && typeof value.main?.$function === "string");

// Runs `row` for each plugin that has a plugin.ts, with its loaded manifest. A plugin without one
// passes these rows; PQ-sdk.1 reports it.
const byManifest = (row) => (input) => plugins(input).flatMap((p) => {
  if (!p.has.has("plugin.ts")) return [];
  const entry = p.path("plugin.ts");
  let exported;
  try {
    exported = input.load(entry);
  } catch (cause) {
    return [{ file: entry, line: 1, message: `${p.folder}: plugin.ts does not load, so its manifest cannot be checked: ${cause.message}`, doThis: `Make ${entry} load with Node: install the project's dependencies and fix the error.` }];
  }
  const definition = definitionOf(exported);
  input.recordValidation?.({ path: entry, check: "Plugin definition", outcome: definition === undefined ? "failed" : "passed" });
  if (definition === undefined) return [{ file: entry, line: 1, message: `${p.folder}: plugin.ts exports no definePlugin result.`, doThis: `Export the result of definePlugin from ${entry}.` }];
  const manifest = definition.manifest;
  const features = manifest.features ?? [];
  const namespaces = new Set([manifest.id, ...(manifest.role ? [manifest.role] : []), ...(manifest.replaces ? [manifest.replaces] : [])]);
  const contract = p.has.has("CONTRACT.md") ? input.read(p.path("CONTRACT.md")) : "";
  const at = (message, doThis, file = entry, line = 1) => ({ file, line, message: `${p.folder}: ${message}`, doThis });
  return row({ ...input, plugin: p, manifest, features, namespaces, contract, at });
});

// Keep missing document findings even when the plugin entry cannot load.
const documentVersion = byManifest(({ manifest, plugin, read, at }) => {
  const { version } = manifest;
  if (typeof version !== "string" || !version.trim()) {
    return [at("the plugin manifest declares no version.", "Declare a version in the plugin manifest.")];
  }
  const changelog = plugin.path("CHANGELOG.md");
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (plugin.has.has("CHANGELOG.md") && !new RegExp(`^## \\[?${escaped}\\]?(?:\\s|$)`, "m").test(read(changelog))) {
    return [at(`CHANGELOG.md has no heading for version ${version}.`, `Add a "## ${version}" heading to ${changelog}.`, changelog)];
  }
  return [];
});

const documents = (input) => [
  ...plugins(input).flatMap((p) => ["README.md", "CONTRACT.md", "CHANGELOG.md"]
    .filter((name) => !p.has.has(name))
    .map((name) => ({ file: p.anchor, message: `${p.folder}: ${name} is missing.`, doThis: `Add ${p.path(name)}.` }))),
  ...documentVersion(input),
];

const services = (features) => features.flatMap((f) => f.services ?? []);
const slots = (features) => features.flatMap((f) => f.ownedSlots ?? []);
const collections = (features) => features.flatMap((f) => f.collections ?? []);
const peers = ({ ts, plugin, namespaces }) => {
  const found = peerRequests(ts, plugin.sources.filter((file) => file.production), namespaces);
  return [...new Map(found.map((peer) => [peer.id, peer])).values()];
};

const namespaced = ({ manifest, features, namespaces, at }) => {
  const doThis = `Name each slot, service, and collection once, as ${manifest.id}.<name>.`;
  return [
    ...slots(features).filter((s) => namespaceOf(s.id) !== manifest.id).map((s) => at(`slot ${s.id} is not in the ${manifest.id} namespace.`, doThis)),
    ...services(features).filter((s) => !namespaces.has(namespaceOf(s.id))).map((s) => at(`service ${s.id} is in neither the ${manifest.id} namespace nor a role it fills.`, doThis)),
    ...collections(features).filter((c) => namespaceOf(c.id) !== manifest.id).map((c) => at(`collection ${c.id} is not in the ${manifest.id} namespace.`, doThis)),
    ...repeats([...slots(features).map((s) => s.id), ...services(features).map((s) => `${s.id}@${s.version}`), ...collections(features).map((c) => c.id)]).map((id) => at(`${id} is declared twice.`, doThis)),
  ];
};

const presented = ({ features, at }) => features.flatMap((f) => f.entityKinds ?? []).flatMap((kind) => {
  const shown = features.flatMap((f) => f.kindPresentation ?? []).filter((k) => k.kind === kind);
  if (shown.length !== 1) return [at(`entity kind ${kind} has ${shown.length} presentations; it needs exactly one.`, `Present entity kind ${kind} exactly once.`)];
  return collections(features).some((c) => c.id === shown[0].entities) ? [] : [at(`entity kind ${kind} names entities ${shown[0].entities}, which the plugin does not declare.`, `Declare the collection ${shown[0].entities}, or present ${kind} with one the plugin declares.`)];
});

// ponytail: reads CONTRACT.md until the SDK's requires.services is the record of peer services, then reads that field.
const peersListed = (input) => peers(input).filter((peer) => !peer.versioned || !namesId(input.contract, peer.id))
  .map((peer) => !peer.versioned
    ? input.at(`requests ${peer.id} without a version.`, `Request ${peer.id}@<major>, and name it in ${input.plugin.path("CONTRACT.md")}.`, peer.file, peer.line)
    : input.at(`requests ${peer.id}; CONTRACT.md does not name it.`, `Name ${peer.id} in ${input.plugin.path("CONTRACT.md")}.`, peer.file, peer.line));

const peersAbsent = (input) => peers(input).filter((peer) => peer.versioned && !testsCarry(input.plugin.sources, `[absent:${peer.id}]`))
  .map((peer) => input.at(`no test is titled [absent:${peer.id}].`, `Add a test titled [absent:${peer.id}] that drives the plugin with that provider absent.`, peer.file, peer.line));

const commands = ({ features, at }) => {
  const all = features.flatMap((f) => f.cliCommands ?? []);
  const own = services(features);
  return all.flatMap((command) => {
    const name = `command ${command.namespace} ${command.name}`;
    const target = own.find((s) => `${s.id}@${s.version}` === command.service || (s.accepts ?? []).some((m) => `${s.id}@${m}` === command.service));
    const doThis = `Point ${name} at a method of one of the plugin's own main-side services, and describe it.`;
    return [
      ...(!target ? [at(`${name} calls ${command.service}, which the plugin does not declare.`, doThis)]
        : target.side !== "main" ? [at(`${name} calls ${command.service}, a ${target.side}-side service.`, doThis)]
          : !Object.hasOwn(target.methods ?? {}, command.method) ? [at(`${name} calls ${command.service} ${command.method}, which the service does not declare.`, doThis)] : []),
      ...(command.description?.trim() ? [] : [at(`${name} has no description.`, doThis)]),
    ];
  }).concat(repeats(all.map((c) => `command ${c.namespace} ${c.name}`)).map((name) => at(`${name} is declared twice.`, `Give ${name} a name no other command of the plugin uses.`)));
};

const keyed = ({ features, at }) => collections(features).flatMap((c) => {
  const field = c.schema?.type === "object" ? c.schema.properties?.[c.key] : undefined;
  return [
    ...(Number.isInteger(c.version) && c.version >= 1 ? [] : [at(`collection ${c.id} has version ${c.version}; it needs an integer from 1.`, `Give collection ${c.id} an integer version from 1.`)]),
    ...(field && field.type === "string" && !field.optional && !field.nullable ? [] : [at(`collection ${c.id} keys by ${c.key}, which is not a required string field of its schema.`, `Key collection ${c.id} by a required string field of its schema.`)]),
  ];
});

const documented = ({ manifest, plugin, contract, at }) => Object.keys(publishedContracts(manifest).lock).flatMap((id) => [
  ...(namesId(contract, id) ? [] : [at(`CONTRACT.md does not name ${id}.`, `Name ${id} in ${plugin.path("CONTRACT.md")}.`)]),
  ...(testsCarry(plugin.sources, `[contract:${id}]`) ? [] : [at(`no test is titled [contract:${id}].`, `Add a test titled [contract:${id}] that exercises the contract.`)]),
]);

const recorded = ({ manifest, plugin, read, settings, at, recordValidation }) => {
  const lockPath = plugin.path(settings.contractLock);
  const record = (check, outcome) => recordValidation?.({ path: lockPath, check, outcome });
  let lock = {};
  if (plugin.has.has(settings.contractLock)) {
    try {
      lock = JSON.parse(read(lockPath));
      record("JSON parsing", "passed");
    } catch (cause) {
      record("JSON parsing", "failed");
      return [at(`${settings.contractLock} does not parse: ${cause.message}`, `Fix the JSON in ${lockPath}.`, lockPath)];
    }
    const valid = typeof lock === "object" && lock !== null && !Array.isArray(lock)
      && Object.values(lock).every((parts) => typeof parts === "object" && parts !== null && !Array.isArray(parts) && Object.values(parts).every((print) => typeof print === "string"));
    record("Contract lock structure", valid ? "passed" : "failed");
    if (!valid) return [at(`${settings.contractLock} must map <id>@<major> to part fingerprints.`, `Make ${lockPath} an object of "<id>@<major>": { "<part>": "<fingerprint>" }.`, lockPath)];
  } else {
    record("Contract lock presence", "missing");
  }
  const { lock: published, accepted } = publishedContracts(manifest);
  const major = "Publish the change as a new major, and keep the recorded major published or accepted.";
  const findings = [
    ...Object.entries(lock).flatMap(([id, parts]) => {
      const now = published[id];
      if (!now) return accepted.has(id) ? [] : [at(`${id} is recorded but no longer published or accepted: a removal needs a new major that drops it.`, major, lockPath)];
      return Object.entries(parts).flatMap(([part, print]) => (now[part] === undefined ? [at(`${id} ${part} was removed under the same major.`, major, lockPath)]
        : now[part] !== print ? [at(`${id} ${part} changed under the same major.`, major, lockPath)] : []));
    }),
    ...Object.entries(published).flatMap(([id, parts]) => Object.entries(parts).filter(([part]) => lock[id]?.[part] === undefined)
      .map(([part, print]) => at(`${id} ${part === "slot" ? "" : `${part} `}is not recorded.`, `Add "${part}": "${print}" under "${id}" in ${lockPath}.`))),
  ];
  record("Published contract fingerprints", findings.length === 0 ? "passed" : "failed");
  return findings;
};

const contributions = ({ manifest, features, at }) => {
  const { lock: published, accepted } = publishedContracts(manifest);
  return features.flatMap((f) => f.contributions ?? []).flatMap((c) => {
    const match = VERSIONED_ID.exec(c.slot);
    const doThis = `Point contribution ${c.id} at a versioned slot a plugin declares.`;
    if (!match) return [at(`contribution ${c.id} targets ${c.slot}, which is not <owner>.<name>@<major>.`, doThis)];
    if (match[1] === "shell") return [at(`contribution ${c.id} targets ${c.slot}; the SDK has no shell.* slots.`, doThis)];
    return match[1] !== manifest.id || Object.hasOwn(published, c.slot) || accepted.has(c.slot) ? [] : [at(`contribution ${c.id} targets ${c.slot}, which the plugin neither declares nor accepts.`, doThis)];
  });
};

// PQ-workspace.1, ported from Context Manager's `workspace.addsListed` (addsToWorkspaceGaps in
// [services]/plugin-service/compliance/main/checks/addsToWorkspace.ts, and the Registry Service rules
// it calls in contributions/contribution-part-admission.ts). Everything a plugin adds is listed under
// Settings > Plugins > Adds to workspace with its own switch, or the row says why it has none.
// It compares each plugin with the slots every plugin and `hostSlots` declare, so it loads every plugin first.
const RENDERER_ROLES = ["activity", "panel", "right-context-panel", "workspace-tab", "dialog", "overlay"];
const unversioned = (id) => (id.includes("@") ? id.slice(0, id.lastIndexOf("@")) : id);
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
// Whether an SDK entry gets a Show switch of its own (sdkEntryOwnVisibility).
const sdkOwnSwitch = (entry, layout, slot, panels) => {
  if (layout !== undefined && (entry.slot === `${layout}.notice-related@1` || entry.slot === `${layout}.workspace-tab@1`)) return false;
  if (entry.slot.endsWith(".notice-related@1")) return true;
  if (entry.slot.endsWith(".workspace-tab@1") && typeof entry.data?.viewId === "string" && typeof entry.data?.label === "string") return true;
  return slot !== undefined && slotIsPart(slot) && !namesPanel(entry.data, panels);
};

const addsListed = (input) => {
  const { read, settings, recordValidation } = input;
  const owners = plugins(input).map((p) => {
    const entry = p.has.has("plugin.ts") ? p.path("plugin.ts") : p.path("plugin.json");
    const at = (message, doThis) => ({ file: entry, line: 1, message: `${p.folder}: ${message}`, doThis });
    let data;
    let manifest;
    try {
      if (p.has.has("plugin.json")) data = JSON.parse(read(p.path("plugin.json")));
    } catch (cause) {
      return { p, problem: at(`plugin.json does not parse, so what it adds cannot be checked: ${cause.message}`, `Fix the JSON in ${p.path("plugin.json")}.`) };
    }
    if (p.has.has("plugin.ts")) {
      try {
        manifest = definitionOf(input.load(entry))?.manifest;
      } catch (cause) {
        return { p, problem: at(`plugin.ts does not load, so what it adds cannot be checked: ${cause.message}`, `Make ${entry} load with Node: install the project's dependencies and fix the error.`) };
      }
    }
    return { p, entry, at, data, manifest };
  });
  const judged = owners.filter((o) => o.problem === undefined && (o.data !== undefined || o.manifest !== undefined));
  const features = (manifest) => manifest?.features ?? [];
  // The first declaration of a slot id wins, as in the renderer catalog. SDK slots count only with a purpose or presentation.
  const slots = new Map();
  for (const slot of [...settings.hostSlots, ...judged.flatMap((o) => o.data?.slots ?? []),
    ...judged.flatMap((o) => features(o.manifest).flatMap((f) => f.ownedSlots ?? [])).filter((s) => s.purpose !== undefined || s.presentation !== undefined)]) {
    if (!slots.has(unversioned(slot.id))) slots.set(unversioned(slot.id), slot);
  }
  const layouts = [...rendererLayouts(settings.hostSlots), ...judged.flatMap((o) => rendererLayouts(o.data?.slots ?? []))];
  const layout = layouts.length === 1 ? layouts[0] : undefined;
  return [...owners.filter((o) => o.problem !== undefined).map((o) => o.problem), ...judged.flatMap(({ entry, at, data, manifest }) => {
    const all = features(manifest);
    const key = (slot, id) => `${slot}\0${id}`;
    const grouped = new Set([...(data?.contributionParts ?? []), ...(manifest?.parts ?? [])]
      .flatMap((part) => (part.members ?? []).filter((m) => "slot" in m)).map((m) => key(m.slot, m.contributionId)));
    const declared = new Map((data?.contributes ?? []).map((e) => [key(e.slot, e.id), e]));
    const panels = switchedPanelIds(data);
    const gaps = [];
    const unknown = new Map();
    const seen = new Set();
    for (const { id, slot: ref, data: entryData } of [...(data?.contributes ?? []), ...all.flatMap((f) => f.contributions ?? [])]) {
      const k = key(ref, id);
      if (seen.has(k)) continue;
      seen.add(k);
      if (grouped.has(k) || declared.get(k)?.visibility) continue;
      const slot = slots.get(unversioned(ref));
      if (!slot) unknown.set(ref, (unknown.get(ref) ?? 0) + 1);
      else if (slotIsPart(slot) && !declared.has(k) && !namesPanel(entryData, panels) && !sdkOwnSwitch({ id, slot: ref, data: entryData }, layout, slot, panels)) {
        gaps.push(at(`contribution '${id}' on '${ref}' has no Show switch.`, `Name contribution '${id}' in a part, or declare it in plugin.json with visibility.`));
      }
    }
    for (const automation of all.flatMap((f) => f.automations ?? [])) {
      if (automation.activation !== undefined && automation.activation !== "automatic" && automation.activation !== "user-started") {
        gaps.push(at(`automation '${automation.id}' has no switch and is not user-started.`, `Make automation '${automation.id}' automatic or user-started.`));
      }
    }
    const providedInPart = new Set((manifest?.parts ?? []).flatMap((part) => (part.members ?? []).flatMap((m) => ("contract" in m ? [m.contributionId] : []))));
    const count = (n, what) => (n ? [`${n} ${what}`] : []);
    const notCovered = [
      ...[...unknown].map(([ref, n]) => `${n} contribution${n === 1 ? "" : "s"} on '${ref}', whose owner declares no presentation`),
      ...count(all.flatMap((f) => f.services ?? []).length, "services"),
      ...count(all.flatMap((f) => f.cliCommands ?? []).length, "CLI commands"),
      ...count(all.flatMap((f) => f.provides ?? []).filter((row) => !providedInPart.has(row.id)).length, "provides rows outside a part"),
    ];
    recordValidation?.({ path: entry, check: "Adds to workspace", outcome: gaps.length ? "failed" : "passed", ...(notCovered.length ? { detail: `Not judged: ${notCovered.join("; ")}` } : {}) });
    return gaps;
  })];
};

export default {
  documents,
  namespaced: byManifest(namespaced),
  presented: byManifest(presented),
  "peers-listed": byManifest(peersListed),
  "peers-absent": byManifest(peersAbsent),
  commands: byManifest(commands),
  keyed: byManifest(keyed),
  documented: byManifest(documented),
  recorded: byManifest(recorded),
  contributions: byManifest(contributions),
  "adds-listed": addsListed,
};
