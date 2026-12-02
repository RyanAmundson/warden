import { esc, href, plural } from "./dashboard-format.js";
import { tag } from "./run-outcome.js";
import { pageHeading } from "./dashboard-shell.js";

const catalogAnchor = (type, id) => `${type}-${id}`;

export const catalogLink = (type, id, name, path = "") => `<a href="${path}#${encodeURIComponent(catalogAnchor(type, id))}">${esc(name)}</a>`;

export const catalogVerdictTag = (text) => tag({ cls: "catalog-verdict", text });

const catalogActivities = {
  check: { label: "Rule", adapterType: "adapter" },
  review: { label: "Review capability", adapterType: "review-adapter", timing: "On demand from a review brief" },
  generation: { label: "Skill generation", adapterType: "skill-adapter", timing: "During warden compile or on demand with warden skill render" },
};

export const catalogTiers = { edit: "Edit", commit: "Commit", boundary: "Boundary" };

const catalogBucket = (pack, bucket, adaptersByGroup) => {
  const { behavior, count, entries } = bucket;
  const text = `${count} ${behavior}`;
  if (!entries?.length) return catalogVerdictTag(text);
  const bucketId = `pack-${pack}-verdict-${behavior.toLowerCase().replaceAll(" ", "-")}`;
  const rows = entries.map(({ id, activity, adapter, description, runs, when }) => {
    const { label, adapterType, timing } = catalogActivities[activity];
    const adapterName = adaptersByGroup.get(adapterType)?.get(adapter);
    const adapterText = adapter === undefined ? "No adapter" : adapterName === undefined
      ? `<code>${esc(adapter)}</code> (unregistered)` : catalogLink(adapterType, adapter, adapterName);
    const runsAt = timing ?? (runs?.map((tier) => catalogTiers[tier]).join(", ") || "Guidance only");
    return `<div class="catalog-entry" id="${esc(`${bucketId}-${activity}-${id}`)}">
<p><strong><code>${esc(id)}</code></strong> <span class="muted">· ${label}</span></p>
<p>${esc(description)}</p>
<dl><dt>Adapter</dt><dd>${adapterText}</dd><dt>Runs</dt><dd>${esc(runsAt)}</dd>
${when ? `<dt>Use when</dt><dd>${esc(when)}</dd>` : ""}</dl>
</div>`;
  }).join("");
  return `<details class="catalog-bucket" id="${esc(bucketId)}">
<summary class="tag catalog-verdict" id="${esc(bucketId)}-toggle">${esc(text)}</summary>
<div class="catalog-bucket-entries">${rows}</div></details>`;
};

export const packCatalogPage = ({ data: { catalog } }) => {
  const groups = [
    { type: "adapter", title: "Check execution", key: "adapters" },
    { type: "review-adapter", title: "Review workflows", key: "reviewAdapters" },
    { type: "skill-adapter", title: "Skill generation", key: "skillAdapters" },
  ].flatMap((group) => {
    const entries = catalog[group.key];
    return entries === undefined ? [] : [{ ...group, entries, registered: new Map(entries.map(({ id, name = id }) => [id, name])) }];
  });
  const adaptersByGroup = new Map(groups.map(({ type, registered }) => [type, registered]));
  const packNames = new Map(catalog.packs.map(({ id, name = id }) => [id, name]));
  const packRows = catalog.packs.map((pack) => {
    const { id, name = id, description, rules, verdictBreakdown = [] } = pack;
    const links = groups.flatMap(({ key, type, registered }) => (pack[key] ?? []).map((id) =>
      registered.has(id) ? catalogLink(type, id, registered.get(id)) : `<span><code>${esc(id)}</code> (unregistered)</span>`));
    return `<li id="${esc(catalogAnchor("pack", id))}" tabindex="-1">
<h3>${esc(name)}</h3>
<p class="muted"><code>${esc(id)}</code>${rules === 0 ? "" : ` · ${plural(rules, "rule")}`}</p>
${description ? `<p>${esc(description)}</p>` : ""}
${verdictBreakdown.length ? `<div class="catalog-verdicts" role="group" aria-label="Verdict behavior breakdown">
${verdictBreakdown.map((bucket) => catalogBucket(id, bucket, adaptersByGroup)).join("")}</div>` : ""}
<div class="catalog-links">${links.length ? links.join("") : '<span class="muted">No adapters declared</span>'}${rules ? `<a href="${href("rule-catalog", { pack: id })}">View rules</a>` : ""}</div></li>`;
  }).join("");
  const adapterGroups = groups.map(({ entries, type, title }) => {
    const list = entries.map(({ id, name = id, type: adapterType, description, packs, verdictBehavior }) => `<li id="${esc(catalogAnchor(type, id))}" tabindex="-1">
<h4>${esc(name)}</h4><p class="muted">${adapterType ? `${esc(adapterType)} · ` : ""}<code>${esc(id)}</code></p>
${verdictBehavior ? `<div class="catalog-verdicts">${catalogVerdictTag(verdictBehavior)}</div>` : ""}<p>${esc(description)}</p>
<div class="catalog-links">${packs.length ? packs.map((id) => catalogLink("pack", id, packNames.get(id))).join("") : '<span class="muted">No bundled packs use this adapter</span>'}</div></li>`).join("");
    return `<section aria-labelledby="catalog-${type}"><h3 class="catalog-group-heading" id="catalog-${type}" tabindex="-1">${title}</h3>
${list ? `<ul class="catalog-list">${list}</ul>` : '<p class="pad muted">This build has none registered.</p>'}</section>`;
  }).join("");
  return `${pageHeading("Pack catalog", "Find what each pack covers and how its rules or capabilities run.", '<a id="pack-rules-link" href="/rule-catalog">Rule catalog</a><a href="#catalog-adapters">Jump to adapters</a>')}
<div class="catalog-note muted"><p><strong>Verdict behavior</strong> describes bundled checks and adapter defaults. Deterministic checks repeat with the same inputs, configuration, and tool versions. Custom checks can vary. Select a pack count to see its rules, review workflows, and skill generation steps. <a id="catalog-check-timing" href="${href("about")}#check-timing">See when Warden runs each check tier</a>.</p>
<p><strong>Measured precision</strong> uses resolved findings and upheld disputes. Run <code>warden report --learning</code> in a project to see its evidence.</p></div>
<div class="catalog-grid">
<section class="mod" aria-labelledby="catalog-packs"><div class="modh"><h2 class="h2" id="catalog-packs">Packs</h2><span class="muted">${catalog.packs.length}</span></div>
${packRows ? `<ul class="catalog-list">${packRows}</ul>` : '<p class="pad muted">No bundled packs are available.</p>'}</section>
<section class="mod" aria-labelledby="catalog-adapters"><div class="modh"><h2 class="h2" id="catalog-adapters" tabindex="-1">Adapters</h2><span class="muted">${groups.reduce((count, { entries }) => count + entries.length, 0)}</span></div>
${adapterGroups}</section>
</div>`;
};
