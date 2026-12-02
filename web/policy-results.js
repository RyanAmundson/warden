import { BAND_TEXT, DETAIL_TEXT, DETERMINISTIC, KIND_TEXT, LOCK_KINDS, TRIGGERS, displayTime, esc, href, num, pathTail, plural, short } from "./dashboard-format.js";
import { outcome, tag } from "./run-outcome.js";
import { emptyState, pageHeading } from "./dashboard-shell.js";
import { checkoutPicker, weakest } from "./pack-settings.js";
import { nextBox } from "./render-mode.js";

export const titleCase = (value) => value[0].toUpperCase() + value.slice(1);

const ruleRows = (rules, context) => `<ul class="policy-rules">${rules.map((r) => `<li>
<div><strong>${esc(r.name ?? r.guardrail)}</strong>${context && r.statement ? `<p>${esc(r.statement)}</p>` : ""}</div>
<div class="rule-meta muted">${context ? `<span>${esc(r.pack)}</span>` : `<span title="${esc(KIND_TEXT[r.kind] ?? "")}">${esc(r.bandLabel)} · ${esc(r.kind)}</span>`}<code>${esc(r.guardrail)}</code>${r.adapter ? `<span>${esc(r.adapter)}</span>` : ""}${r.runs.length ? `<span>Runs at ${esc(r.runs.join(", "))}</span>` : ""}<span>Median ${esc(r.median)}</span>${r.promote ? tag({ cls: "err", text: "Promote" }) : ""}</div>
</li>`).join("")}</ul>`;

const bandLabel = (band) => band.replace(/^./, (first) => first.toUpperCase());

const rulesByStrength = (bands) => bands.map((band) => {
  const count = band.kinds.reduce((sum, kind) => sum + kind.rules.length, 0);
  return `<section class="mod policy-group"><div class="modh"><div><h2 class="h2">${esc(bandLabel(band.band))}</h2><span class="muted">${esc(BAND_TEXT[band.band] ?? "")}</span></div><span class="muted">${plural(count, "rule")}</span></div>
${count ? band.kinds.filter((kind) => kind.rules.length).map((kind) => `<h3 class="policy-subhead">${esc(bandLabel(kind.kind))}<span class="muted">${esc(KIND_TEXT[kind.kind])}</span></h3>${ruleRows(kind.rules, true)}`).join("") : '<p class="pad muted">No rules at this strength.</p>'}
</section>`;
}).join("");

const fileRuleByPractice = (packs, { band, rule }) => {
  if (!packs.has(rule.pack)) packs.set(rule.pack, new Map());
  const practices = packs.get(rule.pack);
  if (!practices.has(rule.practice)) practices.set(rule.practice, []);
  practices.get(rule.practice).push({ ...rule, bandLabel: bandLabel(band.band) });
};

const rulesByPurpose = (bands) => {
  const packs = new Map();
  for (const band of bands) {
    for (const { rules } of band.kinds) {
      for (const rule of rules) fileRuleByPractice(packs, { band, rule });
    }
  }
  return [...packs].sort(([a], [b]) => a.localeCompare(b)).map(([pack, practices]) => `<section class="mod policy-group"><div class="modh"><h2 class="h2">${esc(pack)}</h2></div>
${[...practices.values()].map((rules) => `<h3 class="policy-subhead">${esc(rules[0].statement || rules[0].practice)}</h3>${ruleRows(rules, false)}`).join("")}
</section>`).join("");
};

export const ruleStrengthPage = (state) => {
  const { data, view } = state;
  if (data.projects.length === 0) return emptyState(state.page);
  const l = data.layers;
  const w = weakest(l.practices);
  const rule = l.bands.flatMap((band) => band.kinds.flatMap((kind) => kind.rules)).find((entry) => entry.practice === w?.practice && entry.kind === w.strongestKind);
  const verdict = w === undefined ? "No configured rules." : DETERMINISTIC.has(w.strongestKind) ? "Every practice has a deterministic rule." : `${esc(rule?.statement || w.practice)} · strongest rule uses ${esc(w.strongestKind)}.`;
  const by = view.ruleGroup ?? "strength";
  const groups = [["strength", "By strength"], ["purpose", "By purpose"]].map(([id, label]) => `<button type="button" id="rule-group-${id}" data-rule-group="${id}" aria-pressed="${by === id}">${label}</button>`).join("");
  const checkout = l.root ? checkoutPicker(state, { project: l.project, selected: l.root, id: "strength-checkout" }) : "";
  return `${pageHeading(`Rule strength · ${esc(l.project)}`, "See what each configured rule checks and how it’s evaluated.")}
<div class="controls policy-controls">${checkout}<div class="seg" role="group" aria-label="Group rules">${groups}</div></div>
<div class="next"><span class="lbl">Weakest practice</span><span>${verdict}</span></div>
${by === "purpose" ? rulesByPurpose(l.bands) || '<p class="muted">No configured rules.</p>' : rulesByStrength(l.bands)}`;
};

const violationsLastRun = (v) => v.packs.map((p) => p.lastRun).filter(Boolean).sort((a, b) => b.at.localeCompare(a.at))[0];

const violationsSubtitle = (last) => last ? `Counted at the last run that reached rules: ${esc(displayTime(last.at))}, ${esc(TRIGGERS[last.trigger] ?? last.trigger ?? "")}` : "No run has reached rules yet";

const violationBar = (max, old, neu) => `<div class="bar" role="img" aria-label="${esc(`${num(old)} baselined, ${neu === null ? "not counted" : `${num(neu)} new`}`)}"><span class="old" style="width:${((old / max) * 100).toFixed(2)}%${old > 0 ? ";min-width:2px" : ""}"></span><span class="new" style="width:${(((neu ?? 0) / max) * 100).toFixed(2)}%${neu > 0 ? ";min-width:2px" : ""}"></span></div>`;

const violationPackRows = (max, p) => `<tr><td style="font-weight:700">${esc(p.pack)}</td><td>${violationBar(max, p.baselined, p.new)}</td><td class="r" style="font-weight:700">${num(p.baselined)}</td><td class="r">${p.new === null ? "not counted yet" : num(p.new)}</td><td>${p.lastRun ? `${esc(short(p.lastRun.at))} ${esc(TRIGGERS[p.lastRun.trigger] ?? p.lastRun.trigger ?? "")}` : "no run yet"}</td></tr>${p.guardrails
  .map((g) => `<tr class="sub"><td class="mono" style="padding-left:28px">${esc(g.guardrail)}</td><td>${violationBar(max, g.baselined, g.new)}</td><td class="r">${num(g.baselined)}</td><td class="r">${g.new === null ? "–" : num(g.new)}</td><td></td></tr>`)
  .join("")}`;

const violationSummary = ({ ratchetRun, counted, fresh, baselined }) => `<div class="mod summary"><span><span class="lbl">Ratchet</span> <strong>${ratchetRun ? `${num(ratchetRun.ratchet[0])} → ${num(ratchetRun.ratchet[1])}` : "–"}</strong> <span class="muted">at the last run; it may only go down</span></span><span><span class="lbl">New</span> <strong>${counted.length === 0 ? "–" : num(fresh)}</strong> <span class="muted">${counted.length === 0 ? "not counted yet" : fresh === 0 ? "nothing is blocking" : "blocking until fixed"}</span></span><span><span class="lbl">Baselined</span> <strong>${num(baselined)}</strong> <span class="muted">in .warden/baseline.json</span></span></div>`;

const violationOffRows = (layers) => (layers?.packs ?? []).filter((p) => !p.on).map((p) => `<tr><td class="muted" style="font-weight:700">${esc(p.id)}</td><td class="muted">Off in this project · ${plural(p.rules, "rule")}</td><td class="r muted">–</td><td class="r muted">–</td><td></td></tr>`).join("");

export const violationsPage = (state) => {
  const { data } = state;
  if (data.projects.length === 0) return emptyState(state.page);
  const v = data.violations;
  const last = violationsLastRun(v);
  const ratchetRun = data.runs.runs.find((r) => r.ratchet !== undefined);
  const counted = v.packs.filter((p) => p.new !== null);
  const fresh = counted.reduce((n, p) => n + p.new, 0);
  const baselined = v.packs.reduce((n, p) => n + p.baselined, 0);
  const max = Math.max(1, ...v.packs.map((p) => p.baselined + (p.new ?? 0)));
  const rows = v.packs.map((p) => violationPackRows(max, p)).join("");
  const off = violationOffRows(data.layers);
  return `${pageHeading(`Violations · ${esc(v.project)}`, violationsSubtitle(last))}
${violationSummary({ ratchetRun, counted, fresh, baselined })}
<section class="mod" aria-labelledby="vi-packs"><div class="modh"><h2 class="h2" id="vi-packs">Violations by pack</h2><div class="legend"><span><i class="sw old" aria-hidden="true"></i>baselined, allowed until touched</span><span><i class="sw new" aria-hidden="true"></i>new in the last run, blocking</span></div></div>
<div class="scroll"><table><thead><tr><th scope="col" style="width:260px">Pack or Guardrail</th><th scope="col">Share of the largest pack</th><th scope="col" class="r">Baselined</th><th scope="col" class="r">New</th><th scope="col">Last run</th></tr></thead><tbody>${rows}${off}</tbody></table></div></section>`;
};

export const share = (c) => {
  const known = c.deterministic + c.judgment + c.prose;
  if (known === 0) return "–";
  return `${Math.min(Math.round((c.deterministic / known) * 100), c.deterministic === known ? 100 : 99)}%`;
};

export const determinismPage = (state) => {
  const { data } = state;
  if (data.projects.length === 0) return emptyState(state.page);
  const rows = data.determinism.projects
    .map((p) => {
      const c = p.counts;
      if (c === null) return `<tr><td style="font-weight:700">${esc(p.project)}</td><td colspan="5" class="muted">No run has reached rules yet</td></tr>`;
      const total = c.deterministic + c.judgment + c.prose + c.unknown;
      if (total === 0) return `<tr><td style="font-weight:700">${esc(p.project)}<div class="muted" style="font-weight:400">run at ${esc(displayTime(p.at))}</div></td><td colspan="4" class="muted">No rule failed at that run</td><td class="r">–</td></tr>`;
      const seg = (cls, n) => (n > 0 ? `<span class="${cls}" style="width:${((n / total) * 100).toFixed(2)}%"></span>` : "");
      return `<tr><td style="font-weight:700">${esc(p.project)}<div class="muted" style="font-weight:400">run at ${esc(displayTime(p.at))}</div></td><td><div class="sbar" role="img" aria-label="${esc(`${c.deterministic} deterministic, ${c.judgment} judgment, ${c.prose} prose${c.unknown ? `, ${c.unknown} unknown` : ""}`)}">${seg("det", c.deterministic)}${seg("jud", c.judgment)}${seg("pro", c.prose)}${seg("unk", c.unknown)}</div></td><td class="r">${num(c.deterministic)}</td><td class="r">${num(c.judgment)}</td><td class="r">${num(c.prose)}</td><td class="r" style="font-weight:750;font-size:15px">${share(c)}</td></tr>`;
    })
    .join("");
  const unknown = data.determinism.projects.some((p) => (p.counts?.unknown ?? 0) > 0);
  const stops = data.projects
    .map((p) => {
      const runs = data.runs[p.project] ?? [];
      const count = (o) => runs.filter((r) => r.outcome === o).length;
      const recent = runs.find((r) => ["tampered", "error", "unstaged", "refused"].includes(r.outcome));
      return `<tr><td style="font-weight:700">${esc(p.project)}</td><td class="r">${num(count("tampered"))}</td><td class="r">${num(count("refused"))}</td><td class="r">${num(count("error"))}</td><td class="r">${num(count("unstaged"))}</td><td class="wrap" style="min-width:260px">${recent ? `<a href="${href("run", { project: p.project, run: recent.run })}">${esc(displayTime(recent.at))}</a> · ${esc(outcome(recent).text)}${recent.next ? ` · <span class="mono">${esc(recent.next)}</span>` : ""}` : '<span class="muted">none</span>'}</td></tr>`;
    })
    .join("");
  const depth = Math.max(0, ...data.projects.map((p) => (data.runs[p.project] ?? []).length));
  return `${pageHeading("Determinism", "Which strength of rule caught each failure, at each project's last run that reached rules. A deterministic catch is proof; a prose catch is a promise.")}
<section class="mod" aria-labelledby="dt-proj"><div class="modh"><h2 class="h2" id="dt-proj">Rule failures by strength</h2><div class="legend"><span><i class="sw det" aria-hidden="true"></i>deterministic: type, lint, runtime</span><span><i class="sw jud" aria-hidden="true"></i>judgment: model, review</span><span><i class="sw pro" aria-hidden="true"></i>prose: instruction, legacy</span>${unknown ? '<span><i class="sw unk" aria-hidden="true"></i>unknown: recorded before kinds were kept</span>' : ""}</div></div>
<div class="scroll fit-table"><table class="strength-table"><thead><tr><th scope="col" class="strength-project">Project</th><th scope="col">Failures</th><th scope="col" class="r">Deterministic</th><th scope="col" class="r">Judgment</th><th scope="col" class="r">Prose</th><th scope="col" class="r">Deterministic share</th></tr></thead><tbody>${rows}</tbody></table></div></section>
<section class="mod" aria-labelledby="dt-stops"><div class="modh"><h2 class="h2" id="dt-stops">Stops before any rule ran</h2><span class="muted">Not counted above: Warden itself refused the run · last ${plural(depth, "run")} per project</span></div>
<div class="scroll"><table><thead><tr><th scope="col" style="width:200px">Project</th><th scope="col" class="r">Tampered</th><th scope="col" class="r">Refused</th><th scope="col" class="r">Error</th><th scope="col" class="r">Unstaged</th><th scope="col">Most recent</th></tr></thead><tbody>${stops}</tbody></table></div></section>`;
};

const LOCK_ART = `<svg class="lockart" viewBox="0 0 122 34" preserveAspectRatio="xMinYMid meet" role="img" aria-label="Illustration only: a key that no longer fits its lock"><rect x="1" y="4" width="26" height="24" rx="7" fill="#E1E5EA" stroke="#1C2A3F" stroke-width="0.5"/><circle cx="10" cy="16" r="3.5" fill="#F8F9FA" stroke="#1C2A3F" stroke-width="0.5"/><path d="M27 10 L112 10 L118 16.5 L112 23 L104 23 L100.5 12.75 L95.5 12.75 L88.5 24 L83.5 24 L76.5 16.5 L71.5 16.5 L64.5 14 L59.5 14 L52.5 21.5 L47.5 21.5 L40.5 21.5 L35.5 21.5 L32 24 L27 24 Z" fill="#B3261E" fill-opacity="0.22" stroke="#B3261E" stroke-width="0.5" stroke-dasharray="1.2 0.8"/><path d="M27 10 L112 10 L118 16.5 L112 23 L104 23 L100.5 20.25 L95.5 20.25 L88.5 24 L83.5 24 L76.5 24 L71.5 24 L64.5 14 L59.5 14 L52.5 21.5 L47.5 21.5 L40.5 21.5 L35.5 21.5 L32 24 L27 24 Z" fill="none" stroke="#1C2A3F" stroke-width="0.6"/><path d="M74 16.5 L74 24 M98 12.75 L98 20.25" stroke="#B3261E" stroke-width="1.1"/></svg>`;

const isRepositoryDetection = ({ detail, file }) => detail === "hook-unwired" || detail === "unchecked-commit" || detail === "untrusted-trust" || (detail === "scan-error" && file === "git history");

const detectionState = (open, e, reposByRoot) => {
  const repo = e.repo ?? reposByRoot.get(e.root);
  const repoWide = isRepositoryDetection(e);
  if (repoWide ? !repo : !e.root) return tag({ cls: "idle", text: "Unknown" });
  const active = open.some((d) => d.project === e.project && d.file === e.file && d.detail === e.detail &&
    (repoWide ? d.repo === repo : d.root === e.root && (!repo || !d.repo || d.repo === repo)));
  return active ? tag({ cls: "block", text: "Open" }) : tag({ cls: "pass", text: "Not open now" });
};

const detectionLocation = ({ root, repo }) => {
  const path = root ?? repo;
  if (!path) return '<div class="muted">Checkout unavailable</div>';
  const label = root ? `…/${pathTail(root)}` : `Repo …/${pathTail(repo.replace(/\/\.git$/, ""))}`;
  return `<div class="muted mono detection-location" title="${esc(path)}">${esc(label)}</div>`;
};

export const tamperPage = (state) => {
  const { data } = state;
  if (data.projects.length === 0) return emptyState(state.page);
  const { open, recent } = data.tamper;
  const projects = [...new Set(open.map((d) => d.project))];
  const kinds = [...new Set(open.map((d) => d.detail.split(" ")[0]))];
  const reposByRoot = new Map(data.projects.flatMap((p) => (p.repositories ?? []).flatMap((repository) => repository.roots.map((root) => [root, repository.repo]))));
  const history = `<section class="mod" aria-labelledby="tp-hist"><div class="modh"><h2 class="h2" id="tp-hist">Tamper records</h2><span class="muted">${plural(recent.length, "record")}, newest first, from checks and the daemon</span></div><div class="scroll fit-table"><table class="tamper-history-table"><thead><tr><th scope="col">Time</th><th scope="col">Project and checkout</th><th scope="col">Found by</th><th scope="col">File</th><th scope="col">Kind</th><th scope="col">Next action Warden gave</th><th scope="col">Now</th></tr></thead><tbody>${
    recent.length === 0
      ? '<tr><td colspan="7" class="muted">No tamper has been recorded.</td></tr>'
      : recent.map((e) => `<tr><td>${esc(displayTime(e.at))}</td><td>${esc(e.project)}${detectionLocation(e)}</td><td>${esc(TRIGGERS[e.trigger] ?? "a check")}</td><td class="mono">${esc(e.file ?? "–")}</td><td class="mono">${esc(e.detail ?? "–")}</td><td class="mono clip" title="${esc(e.next ?? "")}">${esc(e.next ?? "–")}</td><td>${detectionState(open, e, reposByRoot)}</td></tr>`).join("")
  }</tbody></table></div></section>`;
  if (open.length === 0) return `${pageHeading("Tamper", "The daemon compares each project's hooks, plugin, and records with its lock")}<section class="mod"><div class="alert">${tag({ cls: "pass", text: "Clear" })}<div>No open tamper detections in any watched project.</div></div></section>${history}`;
  const first = open[0];
  return `<section class="banner red" role="alert" aria-labelledby="tp-h"><div class="top" style="justify-content:space-between"><div style="display:flex;flex-direction:column;gap:4px;min-width:0"><h1 id="tp-h">Tamper detected in ${esc(projects.join(" and "))}</h1><p>${plural(open.length, "open detection")}. The first: ${esc(first.detail)} on ${esc(first.file)}. ${esc(DETAIL_TEXT[first.detail.split(" ")[0]] ?? "")}</p></div></div>${nextBox(first.next)}</section>
<div class="split">${kinds.some((k) => LOCK_KINDS.has(k)) ? `<section class="mod wide" aria-labelledby="tp-key"><div class="modh"><h2 class="h2" id="tp-key">The key no longer fits</h2><span class="muted">illustration; the files that changed are listed below</span></div><div class="pad">${LOCK_ART}</div></section>` : ""}
<section class="mod narrow" aria-labelledby="tp-kinds"><div class="modh"><h2 class="h2" id="tp-kinds">What was found</h2></div><dl class="kinds">${kinds.map((k) => `<dt class="mono">${esc(k)}</dt><dd>${esc(DETAIL_TEXT[k] ?? "Reported by the daemon.")}</dd>`).join("")}</dl></section></div>
<section class="mod" aria-labelledby="tp-open"><div class="modh"><h2 class="h2" id="tp-open">Open now · ${plural(open.length, "detection")}</h2><span class="muted">Each clears when the daemon's next scan no longer finds it</span></div><div class="scroll"><table><thead><tr><th scope="col">Project</th><th scope="col">File</th><th scope="col">Kind</th><th scope="col">Next action</th></tr></thead><tbody>${open.map((d) => `<tr class="held"><td>${esc(d.project)}${d.repo ? `<div class="muted mono" title="${esc(d.repo)}">…/${esc(d.repo.replace(/\/\.git$/, "").split("/").slice(-2).join("/"))}</div>` : ""}</td><td class="mono">${esc(d.file)}</td><td class="mono">${esc(d.detail)}</td><td class="mono wrap">${esc(d.next)}</td></tr>`).join("")}</tbody></table></div></section>
${history}`;
};
