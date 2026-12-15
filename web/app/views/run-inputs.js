import { h } from "../h.js";
import { Section } from "./common.js";
import { num } from "../../dashboard-format.js";

const Settings = ({ rows }) => (rows.length === 0 ? null : h("dl", { className: "facts" }, rows.map((row) => [
  h("dt", { key: `${row.name}-t` }, row.name),
  h("dd", { key: `${row.name}-d` }, h("code", null, JSON.stringify(row.value)), ` · ${row.source} · schema ${row.validation}`, h("div", { className: "mono muted" }, row.sourcePath)),
])));

const Access = ({ file }) => h("div", null,
  `${file.source} · ${file.access} · ${file.outcome}`,
  file.originPath ? h("div", { className: "mono muted" }, file.originPath) : null,
  file.sha256 ? h("div", null, h("code", { title: file.access === "load" ? "SHA-256 of serialized exports" : "SHA-256 of text read" }, file.sha256)) : null,
  file.detail ? h("div", null, file.detail) : null);

const FileRows = ({ rule }) => {
  const reads = Map.groupBy(rule.files, ({ path }) => path);
  const checks = Map.groupBy(rule.validation, ({ path }) => path);
  const paths = [...new Set([...reads.keys(), ...checks.keys()])];
  return paths.map((path) => h("tr", { key: path },
    h("th", { scope: "row" }, h("code", null, path)),
    h("td", { className: "wrap" }, (reads.get(path) ?? []).map((file, i) => h(Access, { key: i, file })), reads.has(path) ? null : "No read recorded"),
    h("td", { className: "wrap" }, (checks.get(path) ?? []).map((check, i) => h("div", { key: i }, `${check.check} · `, h("strong", null, check.outcome))), checks.has(path) ? null : "Unreported")));
};

const RuleInputs = ({ rule }) => h("details", { className: "pad" },
  h("summary", null, h("strong", null, rule.rule), ` · ${num(rule.files.length)} recorded ${rule.files.length === 1 ? "access" : "accesses"}`),
  h(Settings, { rows: rule.settings }),
  rule.files.length || rule.validation.length ? h("div", { className: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null, ["Path", "Source and access", "Validation"].map((label) => h("th", { key: label, scope: "col" }, label)))),
    h("tbody", null, h(FileRows, { rule })))) : null);

export const RunInputs = ({ inputs, recorded }) => {
  if (recorded && !inputs) return h(Section, { id: "inputs", title: "Inputs" }, h("p", null, "The input receipt is unavailable."));
  if (!inputs?.length) return null;
  const packs = [...Map.groupBy(inputs, (rule) => rule.pack)];
  return h(Section, { id: "inputs", title: "Inputs", aside: "Partial coverage" },
    h("p", null, "Includes settings and adapter-observed reads and loads for completed rules. Module dependencies can make additional reads."),
    packs.map(([pack, rules]) => h("div", { key: pack }, h("h3", { className: "subhead" }, pack), rules.map((rule) => h(RuleInputs, { key: rule.rule, rule })))));
};
