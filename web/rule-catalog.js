import { catalogLink, catalogTiers, catalogVerdictTag } from "./pack-catalog.js";
import { titleCase } from "./policy-results.js";
import { esc, num, plural } from "./dashboard-format.js";
import { pageHeading } from "./dashboard-shell.js";

export const ruleExample = `id: warden-no-comments
kind: lint
runs: [edit, commit]
budgetMs: 5000
version: 1
implementation: "eslint:warden/no-comments"
mustFail: |
  // A greeting
  export const greeting = "Hello";
mustPass: |
  export const greeting = "Hello";`;

const ruleAdapter = (rule) => rule.adapter?.name ?? rule.adapter?.id ?? "No adapter";

const ruleAdapterType = (rule) => rule.adapter?.type ?? (rule.adapter ? "Unregistered" : "None");

const ruleRuns = (rule) => rule.kind === "instruction" ? [] : rule.runs;

const ruleTiming = (rule) => ruleRuns(rule).map((tier) => catalogTiers[tier]).join(", ") || "Guidance only";

const ruleCheckRuns = (rule) => rule.adapter?.name ? ruleRuns(rule) : [];

const ruleEditHooks = (rule) => ruleCheckRuns(rule).includes("edit") ? "Claude Code edit hook, Codex patch hook" : "";

const ruleLocations = (rule) => {
  if (rule.kind === "instruction") return "Agent guidance";
  const runs = ruleCheckRuns(rule);
  if (!runs.length) return "No executable check";
  const edit = runs.includes("edit");
  return [
    ...(edit ? ["Agent edit hooks"] : []),
    ...(runs.includes("commit") ? ["Git pre-commit hook"] : []),
    ...(edit || runs.includes("boundary") ? ["Published branch audit"] : []),
  ].join(", ");
};

const ruleOtherEntryPoints = (rule) => {
  const runs = ruleCheckRuns(rule);
  if (!runs.length) return "";
  return [
    "Manual CLI check",
    ...(runs.includes("boundary") ? ["Signed candidate check"] : []),
    ...(rule.activationCheck ? ["Pack activation in Project Checks"] : []),
  ].join(", ");
};

const ruleScope = (rule) => rule.scope === "project" ? "Project" : "Matching files";

const ruleColumns = [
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

const ruleCatalogFilters = [
  ["pack", "Pack", (rule) => [[rule.pack.id, rule.pack.name]]],
  ["adapter", "Adapter", (rule) => [[rule.adapter?.id ?? "none", ruleAdapter(rule)]]],
  ["type", "Adapter type", (rule) => [[ruleAdapterType(rule), ruleAdapterType(rule)]]],
  ["kind", "Rule kind", (rule) => [[rule.kind, titleCase(rule.kind)]]],
  ["runs", "Runs", (rule) => {
    const runs = ruleRuns(rule);
    return runs.length ? runs.map((tier) => [tier, catalogTiers[tier]]) : [["none", "Guidance only"]];
  }],
  ["behavior", "Verdict behavior", (rule) => [[rule.behavior, rule.behavior]]],
];

const catalogRuleKey = (rule) => `catalog-rule-${rule.pack.id}:${rule.id}`;

const ruleTestExamples = (rule) => [
  rule.mustPass === undefined ? "" : "Must pass",
  rule.mustFail === undefined ? "" : "Must fail",
  ...Object.keys(rule.mutations ?? {}),
].filter(Boolean).map(esc).join(", ");

const ruleCatalogDetail = (rule) => {
  const code = (value) => `<code>${esc(value)}</code>`;
  const list = (values) => values.map(code).join(", ");
  const fields = [
    ["Practice", code(rule.practice)],
    ["Implementation", rule.implementation && code(rule.implementation)],
    ["Agent edit hooks", esc(ruleEditHooks(rule))],
    ["Other entry points", esc(ruleOtherEntryPoints(rule))],
    ["Paths", rule.paths.length && list(rule.paths)],
    ["Sources", rule.sources?.length && list(rule.sources)],
    ["Benchmark", rule.benchmark && code(rule.benchmark)],
    ["Unit example", rule.unitExample && code(JSON.stringify(rule.unitExample))],
    ["Test examples", ruleTestExamples(rule)],
  ];
  const options = rule.options === undefined ? "" : `<div class="rule-record-options"><dt>Options</dt><dd><pre>${esc(JSON.stringify(rule.options, null, 2))}</pre></dd></div>`;
  return `<div class="rule-record-body"><p>${esc(rule.description)}</p><dl>${fields.filter(([, value]) => value)
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join("")}${options}</dl></div>`;
};

const catalogFilters = (rules, ruleFilters) => ruleCatalogFilters.map(([key, label, values]) => {
  const options = [...new Map(rules.flatMap(values))].sort(([, a], [, b]) => a.localeCompare(b));
  const selected = options.some(([value]) => value === ruleFilters[key]) ? ruleFilters[key] : "";
  return { key, label, values, options, selected };
});

const filterMatches = (filters, rule) => filters.every(({ selected, values }) => !selected || values(rule).some(([value]) => value === selected));

const ruleSearchText = (rule) => [rule.id, rule.pack.id, rule.adapter?.id, rule.practice, rule.description, rule.implementation,
  rule.benchmark, JSON.stringify(rule.options), JSON.stringify(rule.unitExample), ruleEditHooks(rule), ruleOtherEntryPoints(rule),
  ...rule.paths, ...(rule.sources ?? []), ...ruleColumns.map(([, , value]) => value(rule))].join(" ").toLowerCase();

const matchingRules = (rules, { filters, words, sort, sortValue }) => rules.filter((rule) => {
  if (!filterMatches(filters, rule)) return false;
  if (!words.length) return true;
  const text = ruleSearchText(rule);
  return words.every((word) => text.includes(word));
}).sort((a, b) => {
  const x = sortValue(a);
  const y = sortValue(b);
  const order = typeof x === "number" ? x - y : x.localeCompare(y);
  return (sort.direction === "ascending" ? order : -order) || a.pack.id.localeCompare(b.pack.id) || a.id.localeCompare(b.id);
});

const ruleFilterControl = ({ key, label, options, selected }) => `<label for="rule-filter-${key}"><span>${label}</span>
<select id="rule-filter-${key}" data-rule-filter="${key}"${selected ? ` title="${esc(options.find(([value]) => value === selected)[1])}"` : ""}><option value="">All</option>${options.map(([value, name]) => `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(name)}</option>`).join("")}</select></label>`;

const ruleCatalogHeadings = (sort) => ruleColumns.map(([key, label]) => {
  const sorted = sort.key === key;
  return `<th scope="col"${sorted ? ` aria-sort="${sort.direction}"` : ""}><button type="button" id="rule-sort-${key}" data-rule-sort="${key}">${label}<span class="rule-sort-mark" aria-hidden="true"></span></button></th>`;
}).join("");

const ruleCatalogRow = (rule, expandedRules) => {
  const adapter = rule.adapter?.name ? catalogLink("adapter", rule.adapter.id, ruleAdapter(rule), "/pack-catalog") : esc(ruleAdapter(rule));
  const key = catalogRuleKey(rule);
  const expanded = expandedRules?.has(key) ?? false;
  return `<tr class="rule-catalog-row" id="${esc(key)}-row"><th scope="row"><button class="rule-record-toggle" type="button" id="${esc(key)}-toggle" data-rule-expand="${esc(key)}" aria-expanded="${expanded}" aria-controls="${esc(key)}-detail">
<span class="rule-record-chevron" aria-hidden="true"></span><span><strong>${esc(rule.name)}</strong><code class="muted">${esc(rule.id)}</code></span></button></th>
<td class="rule-locations">${esc(ruleLocations(rule))}</td>
<td>${catalogLink("pack", rule.pack.id, rule.pack.name, "/pack-catalog")}</td><td>${adapter}</td>
<td>${esc(ruleAdapterType(rule))}</td><td>${esc(titleCase(rule.kind))}</td><td>${esc(ruleTiming(rule))}</td>
<td>${catalogVerdictTag(rule.behavior)}</td><td>${esc(ruleScope(rule))}</td><td class="r">${num(rule.budgetMs)}</td><td class="r">${num(rule.version)}</td></tr>
<tr class="rule-record-detail" id="${esc(key)}-detail"${expanded ? "" : " hidden"}><td colspan="${ruleColumns.length}">${ruleCatalogDetail(rule)}</td></tr>`;
};

const ruleCatalogStatus = ({ matches, rules }) => matches.length === rules.length ? plural(rules.length, "rule") : `${num(matches.length)} of ${plural(rules.length, "rule")}`;

const ruleCatalogResult = ({ filters, matches, rules, query }) => `<div class="rule-catalog-result"><span id="rule-count" role="status">${ruleCatalogStatus({ matches, rules })}</span>${matches.length ? '<span class="rule-scroll-hint muted">Scroll for more columns</span>' : ""}<button type="button" class="btn" id="rule-clear" data-action="clear-rule-filters"${!query && !filters.some(({ selected }) => selected) ? " disabled" : ""}>Clear filters</button></div>`;

const ruleCatalogTable = ({ matches, rules, headings, rows }) => matches.length ? `<div class="scroll rule-catalog-table" id="rule-table-scroll" role="region" aria-label="Rule results" tabindex="0">
<div class="rule-catalog-viewport"><table aria-label="Bundled rules"><thead><tr>${headings}</tr></thead><tbody>${rows}</tbody></table></div></div>`
  : `<p class="pad muted">${rules.length ? "No rules match. Change the search or clear filters." : "This build contains no bundled rules."}</p>`;

export const ruleCatalogPage = ({ data: { ruleCatalog: { rules } }, view: { ruleFilters = {}, ruleSort, expandedRules } }) => {
  const sort = ruleSort ?? { key: "name", direction: "ascending" };
  const [, , sortValue] = ruleColumns.find(([key]) => key === sort.key) ?? ruleColumns[0];
  const words = (ruleFilters.query ?? "").toLowerCase().trim().split(/\s+/).filter(Boolean);
  const filters = catalogFilters(rules, ruleFilters);
  const matches = matchingRules(rules, { filters, words, sort, sortValue });
  const controls = filters.map(ruleFilterControl).join("");
  const headings = ruleCatalogHeadings(sort);
  const rows = matches.map((rule) => ruleCatalogRow(rule, expandedRules)).join("");
  return `${pageHeading("Rule catalog", "Automatic locations depend on project setup. Published-branch enrollments use the audit path. Warden reports advisory results.", '<a id="rule-pack-link" href="/pack-catalog">Pack catalog</a>')}
<section class="mod rule-catalog" aria-label="Browse rules">
<div class="rule-catalog-controls">
<div class="rule-search"><label for="rule-search">Search rules</label><input type="text" role="searchbox" id="rule-search" placeholder="Rule ID, description, pack, adapter…" value="${esc(ruleFilters.query)}"></div>
<div class="rule-filters">${controls}</div>
${ruleCatalogResult({ filters, matches, rules, query: ruleFilters.query })}
</div>
${ruleCatalogTable({ matches, rules, headings, rows })}
</section>`;
};
