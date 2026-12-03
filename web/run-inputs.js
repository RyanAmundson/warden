import { esc, num } from "./dashboard-format.js";

const settings = (rows) => rows.length === 0 ? "" : `<dl class="facts">${rows.map(({ name, value, source, sourcePath, validation }) =>
  `<dt class="lbl">${esc(name)}</dt><dd><code class="mono">${esc(JSON.stringify(value))}</code> <span class="muted">· ${esc(source)} · schema ${esc(validation)}</span><div class="muted mono">${esc(sourcePath)}</div></dd>`).join("")}</dl>`;

const fileRows = ({ files, validation }) => {
  const accesses = Map.groupBy(files, ({ path }) => path);
  const results = Map.groupBy(validation, ({ path }) => path);
  const paths = new Set([...accesses.keys(), ...results.keys()]);
  return [...paths].map((path) => {
    const reads = accesses.get(path) ?? [];
    const checks = results.get(path) ?? [];
    return `<tr><th scope="row"><code class="mono">${esc(path)}</code></th><td>${reads.map((file) =>
      `<div>${esc(file.source)} · ${esc(file.access)} · ${esc(file.outcome)}</div>${file.originPath ? `<div class="muted mono">${esc(file.originPath)}</div>` : ""}${file.sha256 ? `<div><code class="mono" title="${esc(file.access === "load" ? "SHA-256 of serialized exports" : "SHA-256 of text read")}">${esc(file.sha256)}</code></div>` : ""}${file.detail ? `<div>${esc(file.detail)}</div>` : ""}`).join("") || "No read recorded"}</td><td>${checks.map((check) =>
      `<div>${esc(check.check)} · <strong>${esc(check.outcome)}</strong></div>`).join("") || "Unreported"}</td></tr>`;
  }).join("");
};

const ruleInputs = (rule) => `<details class="pad"><summary><strong>${esc(rule.rule)}</strong> <span class="muted">· ${num(rule.files.length)} recorded ${rule.files.length === 1 ? "access" : "accesses"}</span></summary>${settings(rule.settings)}${rule.files.length || rule.validation.length ? `<div class="scroll"><table><thead><tr><th scope="col">Path</th><th scope="col">Source and access</th><th scope="col">Validation</th></tr></thead><tbody>${fileRows(rule)}</tbody></table></div>` : ""}</details>`;

export const runInputs = (inputs, recorded) => {
  if (recorded && !inputs) return `<section class="mod pad"><h2 class="h2">Inputs</h2><p class="muted">The input receipt is unavailable.</p></section>`;
  if (!inputs?.length) return "";
  const packs = Map.groupBy(inputs, (rule) => rule.pack);
  return `<section class="mod" aria-labelledby="er-inputs"><div class="modh"><h2 class="h2" id="er-inputs">Inputs</h2><span class="muted">Partial coverage</span></div><p class="pad muted">Includes settings and adapter-observed reads and loads for completed rules. Module dependencies can make additional reads.</p>${[...packs].map(([pack, rules]) =>
    `<div class="modh"><h3 class="h2">${esc(pack)}</h3></div>${rules.map(ruleInputs).join("")}`).join("")}</section>`;
};
