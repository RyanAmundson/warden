import { runInputs } from "./run-inputs.js";
import { DETAIL_TEXT, OUTCOME_TITLE, STEPS, alertLabel, isAuditModeRun, checkout, displayTime, tierTitle, elapsed, esc, href, isAudit, ms, num, plural, runMode, runFileLabel, trigger, unwired } from "./dashboard-format.js";
import { notPassing, outcome, stoppedAt, tag } from "./run-outcome.js";
import { nextBox } from "./render-mode.js";
import { checklist } from "./run-checks.js";
import { findingsList } from "./run-findings.js";
import { emptyState, pageHeading, selectedProject, unwiredBanner } from "./dashboard-shell.js";

const runSub = (run) => [trigger(run), elapsed(run.ms), run.exit == null ? null : `exit ${run.exit}`].filter(Boolean).join(" · ");

const code = (value) => value == null ? "–" : `<code class="mono">${esc(value)}</code>`;

const runFacts = (run) => {
  const scope = { full: "Full tier", partial: "Partial tier" }[run.scope] ?? run.scope ?? "–";
  const facts = [
    [run.root || !run.attemptedRoot ? "Checkout" : "Attempted checkout", code(checkout(run))],
    ["Commit", code(run.commit)],
    ...(run.ref ? [["Ref", code(run.ref)]] : []),
    ["Mode", esc(runMode(run))],
    ["Scope", esc(scope)],
    ["Files scanned", run.file == null ? esc(runFileLabel(run)) : code(run.file)],
    ...(Array.isArray(run.packs) ? [["Packs", run.packs.map(code).join(", ") || "None"]] : []),
    ["Run ID", code(run.run)],
    ["Base", code(run.base)],
    ["Merge base", code(run.mergeBase)],
    ["Bytes scanned", num(run.bytes)],
    ["Ratchet", run.ratchet ? `${num(run.ratchet[0])} → ${num(run.ratchet[1])}` : "–"],
  ];
  return `<dl class="facts">${facts.map(([key, value]) => `<dt class="lbl">${key}</dt><dd>${value}</dd>`).join("")}</dl>`;
};

export const streakOf = (runs, run) => {
  const i = runs.findIndex((r) => r.run === run.run);
  const same = (r) => r.outcome === run.outcome && r.result === run.result && r.alert === run.alert && r.next === run.next;
  const out = [];
  for (let j = i; j >= 0 && j < runs.length && same(runs[j]); j++) out.push(runs[j]);
  return out;
};

const hookUnwiredMessage = (run) => {
  const rules = run.result === "pass" ? "The run’s rules passed. " : "";
  const result = isAuditModeRun(run) ? "Warden recorded this run and did not block it." : run.trigger === "agent-edit" && run.exit === 0
    ? "Warden reported a block to the agent hook and exited with status 0."
    : "Warden blocked this check because Git’s configured pre-commit hook does not invoke Warden.";
  return [alertLabel(run.alert), rules + result];
};

const unwiredMessage = (run) => ["Warden is unwired", `${DETAIL_TEXT[run.alert] ?? run.alert} ${isAuditModeRun(run) ? "Warden recorded this run and did not block it." : "Warden blocked this run until you fix the setup."} This is a setup problem. The rule results are in the checklist.`];

const alertMessage = (run, audit) => audit
  ? ["Audit refused by an open tamper alert", `The daemon has an open alert for this repository (${run.alert}). Resolve it before relying on the audit.`]
  : ["Blocked by an open tamper alert", `The daemon has an open alert for this repository (${run.alert}). The check exited ${run.exit ?? 1}.`];

const ranMessage = (run, audit) => {
  if (run.result === undefined) return ["No verdict recorded", "The run receipt does not include a result."];
  if (audit) return run.exit === 0
    ? ["Audit reported findings", "This advisory run completed with exit 0. Review the recorded findings below."]
    : ["Audit did not complete", "Review the next action and any recorded findings before relying on this result."];
  if (isAuditModeRun(run)) return ["Rules failed in audit mode", "Warden recorded the failures and did not block. The checklist shows which rules failed."];
  return ["Check blocked", "The checklist shows which rules failed. Fix them, then run the check again."];
};

const stoppedMessage = (run) => {
  const step = stoppedAt(run);
  const name = OUTCOME_TITLE[run.outcome] ?? run.outcome;
  return step
    ? [`${name} at ${step.label}`, `Warden stopped at step ${STEPS.indexOf(step) + 1} of ${STEPS.length}.`]
    : [`${name} before the first step`, "Warden recorded no completed steps."];
};

const runMessage = (run) => {
  const audit = isAudit(run);
  if (run.alert === "hook-unwired" && !audit) return hookUnwiredMessage(run);
  if (run.alert !== undefined && !audit && unwired(run)) return unwiredMessage(run);
  if (run.alert !== undefined) return alertMessage(run, audit);
  if (run.outcome === "ran") return ranMessage(run, audit);
  return stoppedMessage(run);
};

const banner = (run) => {
  if (!notPassing(run)) return "";
  const [title, why] = runMessage(run);
  return `<section class="banner ${run.outcome === "tampered" ? "red" : "amber"}" aria-labelledby="er-h"><div class="top">${tag(outcome(run))}<h2 id="er-h">${esc(title)}</h2></div><p>${esc(why)}</p>${run.next ? nextBox(run.next) : ""}</section>`;
};

const videoSection = (project, run) => {
  if (!run.video) return "";
  const src = (file) => esc(`/api/video?${new URLSearchParams({ project, run: run.run, file })}`);
  const frames = run.video.keyframes ?? [];
  return `<section class="mod change-video" aria-labelledby="er-video"><div class="modh"><h2 class="h2" id="er-video">Change video</h2><span class="muted">Recorded by the agent that made the change${frames.length ? ` · ${plural(frames.length, "keyframe")}` : ""}</span></div>
<div class="pad"><video controls preload="metadata" width="1280" height="800" src="${src(run.video.file)}"></video>${frames.length ? `<ul class="keyframes">${frames.map((k) => `<li><a href="${src(k)}" target="_blank" rel="noopener"><img src="${src(k)}" alt="Keyframe ${esc(k)}" width="1280" height="800" loading="lazy"></a></li>`).join("")}</ul>` : ""}</div></section>`;
};

const missingRun = (project, id) => `<section class="mod pad finding-note" role="status">Warden has no retained record for run <span class="mono">${esc(id)}</span> in ${esc(project)}. <a href="${href("runs", { project })}">Open the run list</a></section>`;

const findRun = (runs, wanted) => (wanted && !runs.some((r) => r.run === wanted) ? { missing: wanted } : { run: runs.find((r) => r.run === wanted) ?? runs[0] });

const runSteps = ({ shown, run, steps, currentDetails }) => `<section class="mod" aria-labelledby="er-steps">${checklist(shown, { level: "h2", id: "er-steps" }, steps, currentDetails)}${!notPassing(run) && run.next ? nextBox(run.next) : ""}</section>`;

const recordedFindings = ({ findings, audit, details }) => findings.length
  ? `<section class="mod" aria-labelledby="er-findings"><div class="modh"><h2 class="h2" id="er-findings">Recorded ${audit ? "findings" : "failures"}</h2><span class="muted">${num(findings.length)}</span></div>${findingsList(findings, undefined, details)}</section>`
  : "";

const runFactsSection = (run) => `<section class="mod" aria-labelledby="er-run"><div class="modh"><h2 class="h2" id="er-run">Run details</h2>${notPassing(run) ? "" : tag(outcome(run))}</div>${runFacts(run)}</section>`;

const streakSection = (project, { run, streak }) => streak.length > 1
  ? `<section class="mod" aria-labelledby="er-streak"><div class="modh"><h2 class="h2" id="er-streak">Same outcome, ${num(streak.length)} runs in a row</h2><span class="muted">since ${esc(displayTime(streak.at(-1).at))}${run.next ? " · each gave the same next action" : ""}</span></div><div class="scroll"><table><thead><tr><th scope="col">Time</th><th scope="col">Trigger</th><th scope="col">Tier</th><th scope="col" class="r">ms</th></tr></thead><tbody>${streak.map((r) => `<tr${r.run === run.run ? ' class="sel" aria-current="true"' : ""}><td><a href="${href("run", { project, run: r.run })}">${esc(displayTime(r.at))}</a></td><td>${esc(trigger(r))}</td><td>${esc(r.tier ?? "–")}</td><td class="r">${ms(r.ms)}</td></tr>`).join("")}</tbody></table></div></section>`
  : "";

export const runPage = (state) => {
  const { data } = state;
  if (data.projects.length === 0) return emptyState(state.page);
  const project = data.runs.project;
  const { missing, run } = findRun(data.runs.runs, state.view?.run);
  if (missing) return `${pageHeading(`Runs · ${esc(project)}`, "Run not found")}${missingRun(project, missing)}`;
  if (run === undefined) return `${pageHeading(`Runs · ${esc(project)}`, "No runs yet")}<section class="mod pad muted">No check has run in ${esc(project)} yet.</section>`;
  const streak = data.runs.streak ?? streakOf(data.runs.runs, run);
  const findings = data.runs.findings ?? run.failures ?? [];
  const details = run.ruleDetails ?? data.runs.currentRuleDetails;
  const date = new Date(run.at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  return `<header class="head"><div><a href="${href("runs", { project })}" style="font-size:12px;font-weight:600">Runs · ${esc(project)}</a><h1 class="h1">${esc(tierTitle(run))}</h1><div class="muted">${esc(date)} · ${esc(runSub(run))}</div></div><div class="controls"><button class="btn" type="button" data-copy="${esc(run.run)}">Copy run ID</button></div></header>
${unwiredBanner(selectedProject(state))}
${banner(run)}
${videoSection(project, run)}
${runSteps({ shown: { ...run, failures: findings }, run, steps: data.runs.steps, currentDetails: data.runs.currentRuleDetails })}
${recordedFindings({ findings, audit: isAudit(run), details })}
${runInputs(run.inputs, run.hasInputEvidence)}
${runFactsSection(run)}
${streakSection(project, { run, streak })}`;
};
