import { useState } from "react";
import { Fragment, h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { Empty, Held, Section, Tag } from "./common.js";
import { ProjectFrame } from "./project.js";
import { CheckoutPicker, query } from "./packs.js";
import { BAND_TEXT, DETERMINISTIC, KIND_RANK, KIND_TEXT, TRIGGERS, displayTime, num, plural, short } from "../../dashboard-format.js";

const q = encodeURIComponent;

export const titleCase = (value) => value[0].toUpperCase() + value.slice(1);

const GROUPINGS = [["strength", "By strength"], ["purpose", "By purpose"]];

const rank = (practice) => KIND_RANK[practice.strongestKind] ?? 9;

const weakest = (practices) => [...practices].sort((a, b) => rank(b) - rank(a))[0];

const allRules = (bands) => bands.flatMap((band) => band.kinds.flatMap((kind) => kind.rules));

const verdict = (layers) => {
  const w = weakest(layers.practices);
  if (w === undefined) return "No configured rules.";
  if (DETERMINISTIC.has(w.strongestKind)) return "Every practice has a deterministic rule.";
  const rule = allRules(layers.bands).find((entry) => entry.practice === w.practice && entry.kind === w.strongestKind);
  return `${rule?.statement || w.practice} · strongest rule uses ${w.strongestKind}.`;
};

const RuleMeta = ({ rule, context }) => h("div", { className: "rule-meta" },
  context ? h("span", null, rule.pack) : h("span", { title: KIND_TEXT[rule.kind] ?? "" }, `${rule.bandLabel} · ${rule.kind}`),
  h("code", null, rule.guardrail),
  rule.adapter ? h("span", null, rule.adapter) : null,
  rule.runs.length ? h("span", null, `Runs at ${rule.runs.join(", ")}`) : null,
  h("span", null, `Median ${rule.median}`),
  rule.promote ? h(Tag, { cls: "err", text: "Promote" }) : null);

const RuleList = ({ rules, context }) => h("ul", { className: "rule-list" }, rules.map((rule) => h("li", { key: `${rule.pack}-${rule.guardrail}` },
  h("div", null, h("strong", null, rule.name ?? rule.guardrail), context && rule.statement ? h("p", null, rule.statement) : null),
  h(RuleMeta, { rule, context }))));

const Subhead = ({ title, note }) => h("h3", { className: "policy-subhead" }, title, note ? h("span", null, note) : null);

const StrengthBand = ({ band }) => {
  const count = band.kinds.reduce((sum, kind) => sum + kind.rules.length, 0);
  const kinds = band.kinds.filter((kind) => kind.rules.length);
  return h(Section, { id: `band-${band.band}`, title: titleCase(band.band), aside: plural(count, "rule") },
    BAND_TEXT[band.band] ? h("p", { className: "panel-note" }, BAND_TEXT[band.band]) : null,
    count ? kinds.map((kind) => h(Fragment, { key: kind.kind }, h(Subhead, { title: titleCase(kind.kind), note: KIND_TEXT[kind.kind] }), h(RuleList, { rules: kind.rules, context: true })))
      : h(Empty, null, "No rules at this strength."));
};

const byPurpose = (bands) => {
  const packs = new Map();
  for (const band of bands) {
    for (const rule of band.kinds.flatMap((kind) => kind.rules)) {
      const practices = packs.get(rule.pack) ?? new Map();
      packs.set(rule.pack, practices.set(rule.practice, [...(practices.get(rule.practice) ?? []), { ...rule, bandLabel: titleCase(band.band) }]));
    }
  }
  return [...packs].sort(([a], [b]) => a.localeCompare(b));
};

const ByPurpose = ({ bands }) => {
  const packs = byPurpose(bands);
  if (packs.length === 0) return h(Empty, null, "No configured rules.");
  return h(Fragment, null, packs.map(([pack, practices]) => h(Section, { key: pack, id: `purpose-${pack}`, title: pack },
    [...practices.values()].map((rules) => h(Fragment, { key: rules[0].practice }, h(Subhead, { title: rules[0].statement || rules[0].practice }), h(RuleList, { rules, context: false }))))));
};

const Grouping = ({ by, setBy }) => h("div", { className: "segmented", role: "group", "aria-label": "Group rules" },
  GROUPINGS.map(([id, label]) => h("button", { key: id, type: "button", "aria-pressed": by === id, onClick: () => setBy(id) }, label)));

const Strength = ({ layers, project }) => {
  const [by, setBy] = useState("strength");
  return h("div", { className: "stack" },
    h("div", { className: "filters" },
      layers.root ? h(CheckoutPicker, { project, selected: layers.root, page: "rule-strength" }) : null,
      h(Grouping, { by, setBy })),
    h("div", { className: "next weakest" }, h("span", { className: "label" }, "Weakest practice"), h("span", null, verdict(layers))),
    by === "purpose" ? h(ByPurpose, { bands: layers.bands }) : layers.bands.map((band) => h(StrengthBand, { key: band.band, band })));
};

export const RuleStrengthPage = ({ project, at }) => {
  const root = at.params.get("root") ?? undefined;
  const state = useResource(`/api/layers?${query({ project, root })}`);
  return h(ProjectFrame, { project, tab: "rule-strength" }, () => h(Held, { state, what: "rule strength" }, (layers) => h(Strength, { layers, project })));
};

const runLabel = (run) => TRIGGERS[run.trigger] ?? run.trigger ?? "";

const lastRunOf = (v) => v.packs.map((p) => p.lastRun).filter(Boolean).sort((a, b) => b.at.localeCompare(a.at))[0];

const countedLine = (last) => (last ? `Counted at the last run that reached rules: ${displayTime(last.at)}, ${runLabel(last)}` : "No run has reached rules yet");

const totals = (v) => {
  const counted = v.packs.filter((p) => p.new !== null);
  return {
    counted: counted.length,
    fresh: counted.reduce((n, p) => n + p.new, 0),
    baselined: v.packs.reduce((n, p) => n + p.baselined, 0),
    max: Math.max(1, ...v.packs.map((p) => p.baselined + (p.new ?? 0))),
  };
};

const freshNote = ({ counted, fresh }) => {
  if (counted === 0) return "not counted yet";
  return fresh === 0 ? "nothing new since the baseline" : "reported until fixed";
};

const Summary = ({ v, t }) => h("dl", { className: "violation-summary" },
  h("div", null, h("dt", null, "Ratchet"), h("dd", null, h("strong", null, v.ratchet ? `${num(v.ratchet[0])} → ${num(v.ratchet[1])}` : "–"), h("span", null, "at the last run; it may only go down"))),
  h("div", null, h("dt", null, "New"), h("dd", null, h("strong", null, t.counted === 0 ? "–" : num(t.fresh)), h("span", null, freshNote(t)))),
  h("div", null, h("dt", null, "Baselined"), h("dd", null, h("strong", null, num(t.baselined)), h("span", null, "in ", h("code", null, ".warden/baseline.json")))));

const width = (n, max) => `${((n / max) * 100).toFixed(2)}%`;

const Bar = ({ max, old, fresh }) => h("div", { className: "vbar", role: "img", "aria-label": `${num(old)} baselined, ${fresh === null ? "not counted" : `${num(fresh)} new`}` },
  h("span", { className: `old${old > 0 ? " some" : ""}`, style: { width: width(old, max) } }),
  h("span", { className: `new${fresh > 0 ? " some" : ""}`, style: { width: width(fresh ?? 0, max) } }));

const lastRunCell = (run) => (run ? `${short(run.at)} ${runLabel(run)}` : "no run yet");

const PackRows = ({ p, max }) => h(Fragment, null,
  h("tr", null,
    h("th", { scope: "row" }, p.pack),
    h("td", { className: "bar-cell" }, h(Bar, { max, old: p.baselined, fresh: p.new })),
    h("td", { className: "num strong" }, num(p.baselined)),
    h("td", { className: "num" }, p.new === null ? "not counted yet" : num(p.new)),
    h("td", null, lastRunCell(p.lastRun))),
  p.guardrails.map((g) => h("tr", { key: g.guardrail, className: "sub" },
    h("td", { className: "mono" }, g.guardrail),
    h("td", { className: "bar-cell" }, h(Bar, { max, old: g.baselined, fresh: g.new })),
    h("td", { className: "num" }, num(g.baselined)),
    h("td", { className: "num" }, g.new === null ? "–" : num(g.new)),
    h("td", null))));

const OffRow = ({ pack }) => h("tr", { className: "off" },
  h("th", { scope: "row" }, pack.id),
  h("td", null, `Off in this project · ${plural(pack.rules, "rule")}`),
  h("td", { className: "num" }, "–"),
  h("td", { className: "num" }, "–"),
  h("td", null));

const Legend = () => h("div", { className: "legend" },
  h("span", null, h("i", { className: "sw old", "aria-hidden": true }), "baselined, allowed until touched"),
  h("span", null, h("i", { className: "sw new", "aria-hidden": true }), "new in the last run, reported until fixed"));

const HEADINGS = [["Pack or guardrail", ""], ["Share of the largest pack", ""], ["Baselined", "num"], ["New", "num"], ["Last run", ""]];

const Violations = ({ v }) => {
  const t = totals(v);
  const off = (v.availablePacks ?? []).filter((p) => !p.on);
  return h("div", { className: "stack" },
    h("p", { className: "sub" }, countedLine(lastRunOf(v))),
    h(Summary, { v, t }),
    h(Section, { id: "vi-packs", title: "Violations by pack", aside: h(Legend) },
      h("div", { className: "table-wrap" }, h("table", { className: "violations" },
        h("thead", null, h("tr", null, HEADINGS.map(([label, cls]) => h("th", { key: label, scope: "col", className: cls || undefined }, label)))),
        h("tbody", null,
          v.packs.map((p) => h(PackRows, { key: p.pack, p, max: t.max })),
          off.map((pack) => h(OffRow, { key: pack.id, pack })))))));
};

export const ViolationsPage = ({ project }) => {
  const state = useResource(`/api/violations?project=${q(project)}`);
  return h(ProjectFrame, { project, tab: "violations" }, () => h(Held, { state, what: "violations" }, (v) => h(Violations, { v })));
};
