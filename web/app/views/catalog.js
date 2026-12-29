import { useState } from "react";
import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { navigate, pathFor } from "../store/route.js";
import { Empty, Held, Link, PageHead, Section } from "./common.js";
import { num, plural, titleCase } from "../../dashboard-format.js";

const TIERS = { edit: "Edit", commit: "Commit", boundary: "Boundary", command: "Agent command" };

const ACTIVITIES = {
  check: { label: "Rule", adapterType: "adapter" },
  review: { label: "Review capability", adapterType: "review-adapter", timing: "On demand from a review brief" },
  generation: { label: "Skill generation", adapterType: "skill-adapter", timing: "During warden compile or on demand with warden skill render" },
};

const GROUPS = [
  { type: "adapter", title: "Check execution", key: "adapters" },
  { type: "review-adapter", title: "Review workflows", key: "reviewAdapters" },
  { type: "skill-adapter", title: "Skill generation", key: "skillAdapters" },
];

const anchorOf = (type, id) => `${type}-${id}`;

const plainClick = (event) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

export const Anchor = ({ page, hash, children }) => {
  const to = `${page ? pathFor(page) : ""}#${encodeURIComponent(hash)}`;
  const open = (event) => {
    if (!page || !plainClick(event)) return;
    event.preventDefault();
    navigate(to);
  };
  return h("a", { href: to, onClick: open }, children);
};

const Verdict = ({ text }) => h("span", { className: "tag tag-verdict" }, text);

const catalogGroups = (catalog) => GROUPS.flatMap((group) => {
  const entries = catalog[group.key];
  return entries === undefined ? [] : [{ ...group, entries, registered: new Map(entries.map(({ id, name = id }) => [id, name])) }];
});

const AdapterRef = ({ type, id, registered, page }) => {
  if (id === undefined) return "No adapter";
  const name = registered.get(type)?.get(id);
  return name === undefined ? h("span", null, h("code", null, id), " (unregistered)") : h(Anchor, { page, hash: anchorOf(type, id) }, name);
};

const BucketEntry = ({ entry, registered }) => {
  const { label, adapterType, timing } = ACTIVITIES[entry.activity];
  const runsAt = timing ?? (entry.runs?.map((tier) => TIERS[tier]).join(", ") || "Guidance only");
  return h("div", { className: "catalog-entry" },
    h("p", null, h("strong", null, h("code", null, entry.id)), h("span", { className: "muted" }, ` · ${label}`)),
    h("p", null, entry.description),
    h("dl", { className: "facts" },
      h("dt", null, "Adapter"), h("dd", null, h(AdapterRef, { type: adapterType, id: entry.adapter, registered })),
      h("dt", null, "Runs"), h("dd", null, runsAt),
      entry.when ? [h("dt", { key: "t" }, "Use when"), h("dd", { key: "d" }, entry.when)] : null));
};

const Bucket = ({ bucket, registered }) => {
  const text = `${bucket.count} ${bucket.behavior}`;
  if (!bucket.entries?.length) return h(Verdict, { text });
  return h("details", { className: "catalog-bucket" },
    h("summary", { className: "tag tag-verdict" }, text),
    h("div", { className: "catalog-bucket-entries" }, bucket.entries.map((entry) => h(BucketEntry, { key: `${entry.activity}-${entry.id}`, entry, registered }))));
};

const PackLinks = ({ pack, groups }) => {
  const links = groups.flatMap(({ key, type, registered }) => (pack[key] ?? []).map((id) => registered.has(id)
    ? h(Anchor, { key: `${type}-${id}`, hash: anchorOf(type, id) }, registered.get(id))
    : h("span", { key: `${type}-${id}` }, h("code", null, id), " (unregistered)")));
  return h("div", { className: "catalog-links" },
    links.length ? links : h("span", { className: "muted" }, "No adapters declared"),
    pack.rules ? h(Link, { page: "rule-catalog", params: { pack: pack.id } }, "View rules") : null);
};

const PackItem = ({ pack, groups, registered }) => {
  const { id, name = id, description, rules, verdictBreakdown = [] } = pack;
  return h("li", { id: anchorOf("pack", id), tabIndex: -1 },
    h("h3", null, name),
    h("p", { className: "muted" }, h("code", null, id), rules === 0 ? null : ` · ${plural(rules, "rule")}`),
    description ? h("p", null, description) : null,
    verdictBreakdown.length ? h("div", { className: "catalog-verdicts", role: "group", "aria-label": "Verdict behavior breakdown" },
      verdictBreakdown.map((bucket) => h(Bucket, { key: bucket.behavior, bucket, registered }))) : null,
    h(PackLinks, { pack, groups }));
};

const AdapterItem = ({ adapter, type, packNames }) => {
  const { id, name = id, type: kind, description, packs, verdictBehavior } = adapter;
  return h("li", { id: anchorOf(type, id), tabIndex: -1 },
    h("h4", null, name),
    h("p", { className: "muted" }, kind ? `${kind} · ` : null, h("code", null, id)),
    verdictBehavior ? h("div", { className: "catalog-verdicts" }, h(Verdict, { text: verdictBehavior })) : null,
    h("p", null, description),
    h("div", { className: "catalog-links" }, packs.length
      ? packs.map((pack) => h(Anchor, { key: pack, hash: anchorOf("pack", pack) }, packNames.get(pack) ?? pack))
      : h("span", { className: "muted" }, "No bundled packs use this adapter")));
};

const AdapterGroup = ({ group, packNames }) => h("section", { "aria-labelledby": `catalog-${group.type}` },
  h("h3", { className: "catalog-group-heading", id: `catalog-${group.type}`, tabIndex: -1 }, group.title),
  group.entries.length ? h("ul", { className: "catalog-list" }, group.entries.map((adapter) => h(AdapterItem, { key: adapter.id, adapter, type: group.type, packNames })))
    : h(Empty, null, "This build has none registered."));

const CatalogNote = () => h("div", { className: "catalog-note" },
  h("p", null, h("strong", null, "Verdict behavior"), " describes bundled checks and adapter defaults. Deterministic checks repeat with the same inputs, configuration, and tool versions. Custom checks can vary. Select a pack count to see its rules, review workflows, and skill generation steps. ",
    h(Anchor, { page: "about", hash: "check-timing" }, "See when Warden runs each check tier"), "."),
  h("p", null, h("strong", null, "Measured precision"), " uses resolved findings and upheld disputes. Run ", h("code", null, "warden report --learning"), " in a project to see its evidence."));

const PackCatalog = ({ catalog }) => {
  const groups = catalogGroups(catalog);
  const registered = new Map(groups.map(({ type, registered: names }) => [type, names]));
  const packNames = new Map(catalog.packs.map(({ id, name = id }) => [id, name]));
  const adapters = groups.reduce((count, { entries }) => count + entries.length, 0);
  return h("div", { className: "catalog-grid" },
    h(Section, { id: "catalog-packs", title: "Packs", aside: num(catalog.packs.length) },
      catalog.packs.length ? h("ul", { className: "catalog-list" }, catalog.packs.map((pack) => h(PackItem, { key: pack.id, pack, groups, registered })))
        : h(Empty, null, "No bundled packs are available.")),
    h(Section, { id: "catalog-adapters", title: "Adapters", aside: num(adapters) },
      groups.map((group) => h(AdapterGroup, { key: group.type, group, packNames }))));
};

export const PackCatalogPage = () => {
  const state = useResource("/api/pack-catalog");
  return h("div", { className: "page ref" },
    h(PageHead, { title: "Pack catalog", sub: "Find what each pack covers and how its rules or capabilities run." },
      h(Link, { page: "rule-catalog" }, "Rule catalog"), h(Anchor, { hash: "catalog-adapters" }, "Jump to adapters")),
    h(CatalogNote),
    h(Held, { state, what: "the pack catalog" }, (catalog) => h(PackCatalog, { catalog })));
};

const ruleAdapter = (rule) => rule.adapter?.name ?? rule.adapter?.id ?? "No adapter";

const ruleAdapterType = (rule) => rule.adapter?.type ?? (rule.adapter ? "Unregistered" : "None");

const ruleRuns = (rule) => (rule.kind === "instruction" ? [] : rule.runs);

const ruleTiming = (rule) => ruleRuns(rule).map((tier) => TIERS[tier]).join(", ") || "Guidance only";

const ruleCheckRuns = (rule) => (rule.adapter?.name ? ruleRuns(rule) : []);

const ruleEditHooks = (rule) => (ruleCheckRuns(rule).includes("edit") ? "Claude Code edit hook, Codex patch hook" : "");

export const ruleLocations = (rule) => {
  if (rule.kind === "instruction") return "Agent guidance";
  const runs = ruleCheckRuns(rule);
  if (!runs.length) return "No executable check";
  const edit = runs.includes("edit");
  return [
    ...(runs.includes("command") ? ["Agent command hooks in selected projects"] : []), ...(edit ? ["Agent edit hooks"] : []),
    ...(runs.includes("commit") ? ["Git pre-commit hook"] : []),
    ...(edit || runs.includes("boundary") ? ["Published branch audit"] : []),
  ].join(", ");
};

const ruleOtherEntryPoints = (rule) => {
  const runs = ruleCheckRuns(rule);
  if (!runs.length) return "";
  return [...(runs.some((tier) => tier !== "command") ? ["Manual CLI check"] : []), ...(runs.includes("boundary") ? ["Signed candidate check"] : []), ...(rule.activationCheck ? ["Pack activation in Project Checks"] : [])].join(", ");
};

const ruleScope = (rule) => (rule.scope === "project" ? "Project" : "Matching files");

const COLUMNS = [
  ["name", "Rule", (rule) => rule.name],
  ["locations", "Automatic checks", ruleLocations],
  ["pack", "Pack", (rule) => rule.pack.name],
  ["adapter", "Adapter", ruleAdapter],
  ["type", "Adapter type", ruleAdapterType],
  ["kind", "Rule kind", (rule) => titleCase(rule.kind)],
  ["runs", "Runs", ruleTiming],
  ["behavior", "Verdict behavior", (rule) => rule.behavior],
  ["scope", "Scope", ruleScope],
  ["budgetMs", "Budget (ms)", (rule) => rule.budgetMs],
  ["version", "Version", (rule) => rule.version],
];

const FILTERS = [
  ["pack", "Pack", (rule) => [[rule.pack.id, rule.pack.name]]],
  ["adapter", "Adapter", (rule) => [[rule.adapter?.id ?? "none", ruleAdapter(rule)]]],
  ["type", "Adapter type", (rule) => [[ruleAdapterType(rule), ruleAdapterType(rule)]]],
  ["kind", "Rule kind", (rule) => [[rule.kind, titleCase(rule.kind)]]],
  ["runs", "Runs", (rule) => (ruleRuns(rule).length ? ruleRuns(rule).map((tier) => [tier, TIERS[tier]]) : [["none", "Guidance only"]])],
  ["behavior", "Verdict behavior", (rule) => [[rule.behavior, rule.behavior]]],
];

export const ruleKey = (rule) => `${rule.pack.id}:${rule.id}`;

const testExamples = (rule) => [rule.mustPass === undefined ? "" : "Must pass", rule.mustFail === undefined ? "" : "Must fail", ...Object.keys(rule.mutations ?? {})].filter(Boolean).join(", ");

const codeList = (values) => values.flatMap((value, i) => [i ? ", " : null, h("code", { key: value }, value)]);

const detailFields = (rule) => [
  ["Practice", h("code", null, rule.practice)],
  ["Implementation", rule.implementation && h("code", null, rule.implementation)],
  ["Agent edit hooks", ruleEditHooks(rule)],
  ["Other entry points", ruleOtherEntryPoints(rule)],
  ["Paths", rule.paths.length > 0 && codeList(rule.paths)],
  ["Sources", rule.sources?.length > 0 && codeList(rule.sources)],
  ["Benchmark", rule.benchmark && h("code", null, rule.benchmark)],
  ["Unit example", rule.unitExample && h("code", null, JSON.stringify(rule.unitExample))],
  ["Test examples", testExamples(rule)],
].filter(([, value]) => value);

const RuleDetail = ({ rule }) => h("div", { className: "rule-detail" },
  h("p", null, rule.description),
  h("dl", { className: "facts" },
    detailFields(rule).flatMap(([label, value]) => [h("dt", { key: `t-${label}` }, label), h("dd", { key: `d-${label}` }, value)]),
    rule.options === undefined ? null : [h("dt", { key: "t-options" }, "Options"), h("dd", { key: "d-options" }, h("pre", null, JSON.stringify(rule.options, null, 2)))]));

const RuleRows = ({ rule, open, toggle }) => {
  const key = ruleKey(rule);
  const detail = `rule-${key}-detail`;
  return [
    h("tr", { key: "row", className: "rule-row" },
      h("th", { scope: "row" }, h("button", { type: "button", className: "rule-toggle", "aria-expanded": open, "aria-controls": detail, onClick: () => toggle(key) },
        h("span", { className: "rule-chevron", "aria-hidden": true }), h("span", null, h("strong", null, rule.name), h("code", { className: "muted" }, rule.id)))),
      h("td", { className: "wrap" }, ruleLocations(rule)),
      h("td", null, h(Anchor, { page: "pack-catalog", hash: anchorOf("pack", rule.pack.id) }, rule.pack.name)),
      h("td", null, rule.adapter?.name ? h(Anchor, { page: "pack-catalog", hash: anchorOf("adapter", rule.adapter.id) }, ruleAdapter(rule)) : ruleAdapter(rule)),
      h("td", null, ruleAdapterType(rule)),
      h("td", null, titleCase(rule.kind)),
      h("td", null, ruleTiming(rule)),
      h("td", null, h(Verdict, { text: rule.behavior })),
      h("td", null, ruleScope(rule)),
      h("td", { className: "num" }, num(rule.budgetMs)),
      h("td", { className: "num" }, num(rule.version))),
    h("tr", { key: "detail", id: detail, className: "rule-detail-row", hidden: !open }, h("td", { colSpan: COLUMNS.length }, open ? h(RuleDetail, { rule }) : null)),
  ];
};

const searchText = (rule) => [rule.id, rule.pack.id, rule.adapter?.id, rule.practice, rule.description, rule.implementation,
  rule.benchmark, JSON.stringify(rule.options), JSON.stringify(rule.unitExample), ruleEditHooks(rule), ruleOtherEntryPoints(rule),
  ...rule.paths, ...(rule.sources ?? []), ...COLUMNS.map(([, , value]) => value(rule))].join(" ").toLowerCase();

const filterOptions = (rules, values) => [...new Map(rules.flatMap(values))].sort(([, a], [, b]) => a.localeCompare(b));

const compareBy = (sort) => {
  const value = (COLUMNS.find(([key]) => key === sort.key) ?? COLUMNS[0])[2];
  return (a, b) => {
    const x = value(a);
    const y = value(b);
    const order = typeof x === "number" ? x - y : String(x).localeCompare(String(y));
    return (sort.direction === "ascending" ? order : -order) || a.pack.id.localeCompare(b.pack.id) || a.id.localeCompare(b.id);
  };
};

export const matchingRules = (rules, { selected, query, sort }) => {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const filters = FILTERS.filter(([key]) => selected[key]);
  return rules.filter((rule) => filters.every(([key, , values]) => values(rule).some(([value]) => value === selected[key])))
    .filter((rule) => words.length === 0 || words.every((word) => searchText(rule).includes(word)))
    .sort(compareBy(sort));
};

const FilterControl = ({ filter, rules, selected, choose }) => {
  const [key, label, values] = filter;
  const options = filterOptions(rules, values);
  const value = options.some(([id]) => id === selected[key]) ? selected[key] : "";
  return h("label", null, h("span", null, label),
    h("select", { value, onChange: (e) => choose(key, e.target.value) },
      h("option", { value: "" }, "All"), options.map(([id, name]) => h("option", { key: id, value: id }, name))));
};

const SortHead = ({ column, sort, setSort }) => {
  const [key, label] = column;
  const on = sort.key === key;
  const flip = () => setSort({ key, direction: on && sort.direction === "ascending" ? "descending" : "ascending" });
  return h("th", { scope: "col", "aria-sort": on ? sort.direction : undefined, className: key === "budgetMs" || key === "version" ? "num" : undefined },
    h("button", { type: "button", className: "rule-sort", onClick: flip }, label, h("span", { className: "rule-sort-mark", "aria-hidden": true })));
};

const RuleTable = ({ matches, sort, setSort, expanded, toggle }) => h("div", { className: "table-wrap rule-table", role: "region", "aria-label": "Rule results", tabIndex: 0 },
  h("table", { "aria-label": "Bundled rules" },
    h("thead", null, h("tr", null, COLUMNS.map((column) => h(SortHead, { key: column[0], column, sort, setSort })))),
    h("tbody", null, matches.map((rule) => h(RuleRows, { key: ruleKey(rule), rule, open: expanded.has(ruleKey(rule)), toggle })))));

const toggled = (set, key) => {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
};

const countText = (shown, total) => (shown === total ? plural(total, "rule") : `${num(shown)} of ${plural(total, "rule")}`);

const Controls = ({ rules, view, set, shown }) => {
  const filtered = view.query !== "" || Object.values(view.selected).some(Boolean);
  const choose = (key, value) => set({ selected: { ...view.selected, [key]: value } });
  return h("div", { className: "rule-controls" },
    h("label", { className: "rule-search" }, h("span", null, "Search rules"),
      h("input", { type: "search", value: view.query, placeholder: "Rule ID, description, pack, adapter…", onChange: (e) => set({ query: e.target.value }) })),
    h("div", { className: "filters" }, FILTERS.map((filter) => h(FilterControl, { key: filter[0], filter, rules, selected: view.selected, choose }))),
    h("div", { className: "rule-result" },
      h("span", { role: "status" }, countText(shown, rules.length)),
      h("button", { type: "button", className: "btn", disabled: !filtered, onClick: () => set({ query: "", selected: {} }) }, "Clear filters")));
};

const RuleCatalog = ({ rules, pack }) => {
  const [view, setView] = useState({ query: "", selected: { pack }, sort: { key: "name", direction: "ascending" }, expanded: new Set() });
  const set = (change) => setView((held) => ({ ...held, ...change }));
  const matches = matchingRules(rules, view);
  const empty = rules.length ? "No rules match. Change the search or clear filters." : "This build contains no bundled rules.";
  return h("section", { className: "panel rule-catalog", "aria-label": "Browse rules" },
    h(Controls, { rules, view, set, shown: matches.length }),
    matches.length ? h(RuleTable, { matches, sort: view.sort, setSort: (sort) => set({ sort }), expanded: view.expanded, toggle: (key) => setView((held) => ({ ...held, expanded: toggled(held.expanded, key) })) })
      : h(Empty, null, empty));
};

export const RuleCatalogPage = ({ at }) => {
  const state = useResource("/api/rule-catalog");
  const pack = at.params.get("pack") ?? "";
  return h("div", { className: "page ref" },
    h(PageHead, { title: "Rule catalog", sub: "Automatic locations depend on project setup. Published-branch enrollments use the audit path. Warden reports advisory results." },
      h(Link, { page: "pack-catalog" }, "Pack catalog")),
    h(Held, { state, what: "the rule catalog" }, (data) => h(RuleCatalog, { key: pack, rules: data.rules, pack })));
};
