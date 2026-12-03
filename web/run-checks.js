import { DETAIL_TEXT, ICON_DONE, ICON_FAIL, ICON_SKIP, isAuditModeRun, elapsed, esc, isAudit, num, plural, unwired } from "./dashboard-format.js";
import { notPassing, outcome, stoppedAt } from "./run-outcome.js";

const CHECK_ICON = { pass: ICON_DONE, fail: ICON_FAIL, skip: ICON_SKIP };

export const ruleDetail = (details, id) => Object.hasOwn(details, id) ? details[id] : undefined;

export const ruleName = (id, detail) => detail
  ? `<strong title="${esc(id)}">${esc(detail.name)}</strong>`
  : `<span class="mono">${esc(id)}</span>`;

const check = (state, label, note, { time = "", detail } = {}) => {
  const name = detail
    ? `<div class="wrap rule-detail">${ruleName(label, detail)}<div class="muted">${esc(detail.description)}</div></div>`
    : `<span class="mono wrap">${esc(label)}</span>`;
  return { state, html: `<li class="check-${state}">${CHECK_ICON[state]}${name}<span class="wrap ${state === "fail" ? "bad" : "muted"}">${esc(note)}</span><span class="r">${esc(time)}</span></li>` };
};

const failedRules = (run) => new Set([...(run.failedRules ?? (run.failures ?? []).map((f) => f.guardrail)), ...(run.killedRules ?? []), ...(run.erroredRules ?? [])]);

const alertsChecked = (run) => run.outcome === "empty" || (run.outcome === "ran" && (run.result === "pass" || isAudit(run) || isAuditModeRun(run)));

const setupChecks = (run, events) => {
  const stop = notPassing(run) && run.outcome !== "ran" ? stoppedAt(run)?.id : undefined;
  const step = (id, label) => {
    const v = run.steps?.[id];
    if (v === undefined) return check("skip", label, "not reached");
    const failed = events.findLast((event) => event.step === id)?.state === "fail" || id === stop;
    return failed ? check("fail", label, outcome(run).text, { time: elapsed(v) }) : check("pass", label, "done", { time: elapsed(v) });
  };
  const alert = run.alert !== undefined
    ? check("fail", "No open alerts", unwired(run) ? `Warden is unwired. ${DETAIL_TEXT[run.alert] ?? run.alert}` : `open tamper alert: ${run.alert}`)
    : alertsChecked(run) ? check("pass", "No open alerts", "none open") : check("skip", "No open alerts", run.outcome === "ran" ? "not checked, because a rule failed first" : "not reached");
  return [alert, step("rules-intact", "Rules intact"), step("tools-ready", "Tools ready")];
};

const failedRuleCheck = (run, id, { time, detail }) => {
  const shown = (run.failures ?? []).filter((f) => f.guardrail === id).length;
  if (run.erroredRules?.includes(id)) return check("fail", id, "could not run", { time, detail });
  if (run.killedRules?.includes(id)) return check("fail", id, "stopped at its time budget", { time, detail });
  return check("fail", id, shown === 0 ? "failed" : `failed · ${plural(shown, "finding")} shown below`, { time, detail });
};

const skippedOutcome = (recorded, id, detail, ms) => {
  if (recorded?.status === "not-applicable" || recorded?.status === "needs-input") {
    const label = recorded.status === "needs-input" ? "Needs input" : "Not applicable";
    return check("skip", id, `${label} · ${recorded.reason}`, { detail, time: ms === undefined ? "" : elapsed(ms) });
  }
};

const ruleTime = (run, id, ms) => run.erroredRules?.includes(id) ? "" : ms === undefined ? "cached" : elapsed(ms);

const ruleCheck = ({ run, failed, timed, details }, id) => {
  const detail = ruleDetail(details, id);
  const time = ruleTime(run, id, timed[id]);
  const recorded = run.ruleOutcomes?.[id];
  const skipped = skippedOutcome(recorded, id, detail, timed[id]);
  if (skipped) return skipped;
  if (run.waitingRules?.includes(id)) return check("skip", id, "waiting for what it needs", { detail });
  if (recorded ? recorded.status === "pass" : !failed.has(id)) return check("pass", id, timed[id] === undefined ? "passed, cached result" : "passed", { time, detail });
  return failedRuleCheck(run, id, { time, detail });
};

const noRulesNote = (run) => run.steps?.rules === undefined
  ? run.outcome === "ran" || run.outcome === "empty" ? "no per-rule results were recorded" : "did not run, because Warden stopped first"
  : run.guardrails === 0 ? "no rules were selected" : "no per-rule results were recorded";

const ruleChecks = (run, details) => {
  const failed = failedRules(run);
  const timed = run.rules ?? {};
  const ids = [...new Set([...failed, ...Object.keys(run.ruleOutcomes ?? timed), ...(run.cachedRules ?? []), ...(run.waitingRules ?? [])])].sort((a, b) => Number(failed.has(b)) - Number(failed.has(a)) || a.localeCompare(b));
  if (ids.length === 0) return [check("skip", "Rules", noRulesNote(run))];
  return ids.map((id) => ruleCheck({ run, failed, timed, details }, id));
};

export const checklist = (run, heading = { level: "h3", id: "" }, events = [], currentDetails) => {
  const setup = setupChecks(run, events);
  const rules = ruleChecks(run, run.ruleDetails ?? currentDetails ?? {});
  const count = (state) => [...setup, ...rules].filter((c) => c.state === state).length;
  return `<div class="modh"><${heading.level} class="h2"${heading.id ? ` id="${heading.id}"` : ""}>Checks</${heading.level}><span class="muted">${num(count("pass"))} passed · ${num(count("fail"))} failed · ${num(count("skip"))} not run</span></div>
<div class="lbl checks-group">Warden setup</div><ol class="steps checks">${setup.map((c) => c.html).join("")}</ol>
<div class="lbl checks-group">Rules · ${plural(rules.filter((c) => c.state !== "skip").length, "rule")}</div>${currentDetails ? '<p class="muted rule-detail-source">Descriptions use the current rule definitions.</p>' : ""}<ol class="steps checks rule-checks">${rules.map((c) => c.html).join("")}</ol>`;
};
