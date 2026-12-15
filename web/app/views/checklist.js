import { h } from "../h.js";
import { DETAIL_TEXT, alertLabel, elapsed, isAudit, isAuditModeRun, num, plural, unwired } from "../../dashboard-format.js";
import { notPassing, outcome, stoppedAt } from "../../run-outcome.js";

const item = (state, label, note, extra = {}) => ({ state, label, note, time: extra.time ?? "", detail: extra.detail });

const alertsChecked = (run) => run.outcome === "empty" || (run.outcome === "ran" && (run.result === "pass" || isAudit(run) || isAuditModeRun(run)));

const alertItem = (run) => {
  if (run.alert !== undefined) return item("fail", "Open alerts", unwired(run) ? `Warden is unwired. ${DETAIL_TEXT[run.alert] ?? run.alert}` : `Open tamper alert: ${alertLabel(run.alert)}`);
  if (alertsChecked(run)) return item("pass", "Open alerts", "None open");
  return item("skip", "Open alerts", run.outcome === "ran" ? "Not checked, because a rule failed first" : "Not reached");
};

const stepItem = (run, events, [id, label]) => {
  const ms = run.steps?.[id];
  if (ms === undefined) return item("skip", label, "Not reached");
  const stop = notPassing(run) && run.outcome !== "ran" ? stoppedAt(run)?.id : undefined;
  const failed = events.findLast((event) => event.step === id)?.state === "fail" || id === stop;
  return item(failed ? "fail" : "pass", label, failed ? outcome(run).text : "Done", { time: elapsed(ms) });
};

const setupItems = (run, events) => [alertItem(run), ...[["rules-intact", "Rules intact"], ["tools-ready", "Tools ready"]].map((step) => stepItem(run, events, step))];

const failedSet = (run) => new Set([...(run.failedRules ?? (run.failures ?? []).map((f) => f.guardrail)), ...(run.killedRules ?? []), ...(run.erroredRules ?? [])]);

const failedNote = (run, id) => {
  if (run.erroredRules?.includes(id)) return "Could not run";
  if (run.killedRules?.includes(id)) return "Ended at its time budget";
  const shown = (run.failures ?? []).filter((f) => f.guardrail === id).length;
  return shown === 0 ? "Failed" : `Failed · ${plural(shown, "finding")} shown below`;
};

const skippedItem = (recorded, id, extra) => {
  if (recorded?.status !== "not-applicable" && recorded?.status !== "needs-input") return undefined;
  return item("skip", id, `${recorded.status === "needs-input" ? "Needs input" : "Not applicable"} · ${recorded.reason}`, extra);
};

const ruleTime = (run, id, ms) => {
  if (run.erroredRules?.includes(id)) return "";
  return ms === undefined ? "cached" : elapsed(ms);
};

const rulePassed = (recorded, failed, id) => (recorded ? recorded.status === "pass" : !failed.has(id));

const ruleItem = ({ run, failed, timed, details }, id) => {
  const detail = Object.hasOwn(details, id) ? details[id] : undefined;
  const ms = timed[id];
  const recorded = run.ruleOutcomes?.[id];
  const skipped = skippedItem(recorded, id, { detail, time: ms === undefined ? "" : elapsed(ms) });
  if (skipped) return skipped;
  if (run.waitingRules?.includes(id)) return item("skip", id, "Waiting for what it needs", { detail });
  const time = ruleTime(run, id, ms);
  if (rulePassed(recorded, failed, id)) return item("pass", id, ms === undefined ? "Passed, cached result" : "Passed", { time, detail });
  return item("fail", id, failedNote(run, id), { time, detail });
};

const noRulesNote = (run) => {
  if (run.steps?.rules !== undefined) return run.guardrails === 0 ? "No rules were selected" : "No per-rule results were recorded";
  return run.outcome === "ran" || run.outcome === "empty" ? "No per-rule results were recorded" : "Did not run, because the run ended first";
};

const ruleItems = (run, details) => {
  const failed = failedSet(run);
  const timed = run.rules ?? {};
  const ids = [...new Set([...failed, ...Object.keys(run.ruleOutcomes ?? timed), ...(run.cachedRules ?? []), ...(run.waitingRules ?? [])])]
    .sort((a, b) => Number(failed.has(b)) - Number(failed.has(a)) || a.localeCompare(b));
  if (ids.length === 0) return [item("skip", "Rules", noRulesNote(run))];
  return ids.map((id) => ruleItem({ run, failed, timed, details }, id));
};

const listedRules = (rules) => (rules.length === 1 && rules[0].label === "Rules" ? 0 : rules.length);

const MARK = { pass: "Passed", fail: "Failed", skip: "Not run" };

const CheckItem = ({ check }) => h("li", { className: `check check-${check.state}` },
  h("span", { className: "check-mark", "aria-label": MARK[check.state] }),
  check.detail
    ? h("div", null, h("strong", { title: check.label }, check.detail.name), h("p", null, check.detail.description))
    : h("span", { className: "mono" }, check.label),
  h("span", { className: check.state === "fail" ? "check-note bad" : "check-note" }, check.note),
  h("span", { className: "num" }, check.time));

export const Checklist = ({ run, events = [], currentDetails }) => {
  const setup = setupItems(run, events);
  const rules = ruleItems(run, run.ruleDetails ?? currentDetails ?? {});
  const count = (state) => [...setup, ...rules].filter((c) => c.state === state).length;
  return h("div", { className: "checklist" },
    h("p", { className: "checklist-count" }, `${num(count("pass"))} passed · ${num(count("fail"))} failed · ${num(count("skip"))} not run`),
    h("h3", null, "Warden setup"),
    h("ol", null, setup.map((check) => h(CheckItem, { key: check.label, check }))),
    h("h3", null, `Rules · ${plural(listedRules(rules), "rule")}`),
    currentDetails ? h("p", { className: "muted" }, "Descriptions use the current rule definitions.") : null,
    h("ol", null, rules.map((check) => h(CheckItem, { key: check.label, check }))));
};
