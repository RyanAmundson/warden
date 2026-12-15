import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { Copy, Empty, Held, Link, NextAction, RunTag, Section } from "./common.js";
import { Checklist } from "./checklist.js";
import { FindingsList } from "./findings.js";
import { RunInputs } from "./run-inputs.js";
import { ProjectFrame } from "./project.js";
import { DETAIL_TEXT, OUTCOME_TITLE, STEPS, alertLabel, checkout, displayTime, elapsed, isAudit, ms, num, plural, runFileLabel, tierTitle, trigger, unwired } from "../../dashboard-format.js";
import { notPassing, stoppedAt } from "../../run-outcome.js";

const q = encodeURIComponent;

const alertMessage = (run, audit) => {
  if (run.alert === "hook-unwired" && !audit) return [alertLabel(run.alert), `${run.result === "pass" ? "The run’s rules passed. " : ""}Git’s configured pre-commit hook does not invoke Warden.`];
  if (!audit && unwired(run)) return ["Warden is unwired", `${DETAIL_TEXT[run.alert] ?? run.alert} This is a setup problem. The rule results are in the checklist.`];
  return [audit ? "Audit ran with an open tamper alert" : "Open tamper alert", `The daemon has an open alert for this repository: ${alertLabel(run.alert)}. Resolve it before relying on this result.`];
};

const ranMessage = (run, audit) => {
  if (run.result === undefined) return ["No verdict recorded", "The run receipt does not include a result."];
  if (audit && run.exit === 0) return ["Audit reported findings", "This advisory run completed with exit 0. Review the recorded findings below."];
  if (audit) return ["Audit did not complete", "Review the next action and any recorded findings before relying on this result."];
  return ["Rules failed", "The checklist shows which rules failed. Fix them, then run the check again."];
};

const stoppedMessage = (run) => {
  const step = stoppedAt(run);
  const name = OUTCOME_TITLE[run.outcome] ?? run.outcome;
  return step ? [`${name} at ${step.label}`, `The run ended at step ${STEPS.indexOf(step) + 1} of ${STEPS.length}.`] : [`${name} before the first step`, "Warden recorded no completed steps."];
};

export const runMessage = (run) => {
  const audit = isAudit(run);
  if (run.alert !== undefined) return alertMessage(run, audit);
  return run.outcome === "ran" ? ranMessage(run, audit) : stoppedMessage(run);
};

const Verdict = ({ run }) => {
  if (!notPassing(run)) return null;
  const [title, why] = runMessage(run);
  return h("section", { className: `alert-banner${run.outcome === "tampered" ? " severe" : ""}`, "aria-labelledby": "verdict" },
    h("div", { className: "banner-title" }, h(RunTag, { run }), h("h2", { id: "verdict" }, title)),
    h("p", null, why),
    h(NextAction, { text: run.next }));
};

const videoSrc = (project, run, file) => `/api/video?${new URLSearchParams({ project, run: run.run, file })}`;

const Video = ({ project, run }) => {
  if (!run.video) return null;
  const frames = run.video.keyframes ?? [];
  return h(Section, { id: "video", title: "Change video", aside: `Recorded by the agent that made the change${frames.length ? ` · ${plural(frames.length, "keyframe")}` : ""}` },
    h("div", { className: "pad" }, h("video", { controls: true, preload: "metadata", width: 1280, height: 800, src: videoSrc(project, run, run.video.file) }),
      frames.length ? h("ul", { className: "keyframes" }, frames.map((frame) => h("li", { key: frame },
        h("a", { href: videoSrc(project, run, frame), target: "_blank", rel: "noopener" }, h("img", { src: videoSrc(project, run, frame), alt: `Keyframe ${frame}`, width: 1280, height: 800, loading: "lazy" }))))) : null));
};

const Code = ({ value }) => (value == null ? "–" : h("code", null, value));

const facts = (run) => [
  [run.root || !run.attemptedRoot ? "Checkout" : "Attempted checkout", h(Code, { value: checkout(run) })],
  ["Commit", h(Code, { value: run.commit })],
  ...(run.ref ? [["Ref", h(Code, { value: run.ref })]] : []),
  ["Scope", { full: "Full tier", partial: "Partial tier" }[run.scope] ?? run.scope ?? "–"],
  ["Files scanned", run.file == null ? runFileLabel(run) : h(Code, { value: run.file })],
  ...(Array.isArray(run.packs) ? [["Packs", run.packs.join(", ") || "None"]] : []),
  ["Run ID", h(Code, { value: run.run })],
  ["Base", h(Code, { value: run.base })],
  ["Merge base", h(Code, { value: run.mergeBase })],
  ["Bytes scanned", num(run.bytes)],
  ["Ratchet", run.ratchet ? `${num(run.ratchet[0])} → ${num(run.ratchet[1])}` : "–"],
];

const Facts = ({ run }) => h(Section, { id: "facts", title: "Run details", aside: notPassing(run) ? null : h(RunTag, { run }) },
  h("dl", { className: "facts" }, facts(run).map(([key, value]) => [h("dt", { key: `${key}-t` }, key), h("dd", { key: `${key}-d` }, value)])));

export const streakOf = (runs, run) => {
  const start = runs.findIndex((r) => r.run === run.run);
  const same = (r) => r.outcome === run.outcome && r.result === run.result && r.alert === run.alert && r.next === run.next;
  const streak = [];
  for (let i = start; i >= 0 && i < runs.length && same(runs[i]); i++) streak.push(runs[i]);
  return streak;
};

const Streak = ({ project, run, streak }) => (streak.length < 2 ? null : h(Section, { id: "streak", title: `Same outcome, ${num(streak.length)} runs in a row`, aside: `since ${displayTime(streak.at(-1).at)}` },
  h("div", { className: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null, ["Time", "Trigger", "Tier", "ms"].map((label) => h("th", { key: label, scope: "col", className: label === "ms" ? "num" : undefined }, label)))),
    h("tbody", null, streak.map((r) => h("tr", { key: r.run, className: r.run === run.run ? "row-current" : undefined, "aria-current": r.run === run.run ? "true" : undefined },
      h("td", null, h(Link, { page: "run", params: { project, run: r.run } }, displayTime(r.at))), h("td", null, trigger(r)), h("td", null, r.tier ?? "–"), h("td", { className: "num" }, ms(r.ms)))))))));

const pickRun = (runs, wanted) => (wanted && !runs.some((r) => r.run === wanted) ? { missing: wanted } : { run: runs.find((r) => r.run === wanted) ?? runs[0] });

const receiptLine = (run) => {
  const date = new Date(run.at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  return `${date} · ${[trigger(run), elapsed(run.ms), run.exit == null ? null : `exit ${run.exit}`].filter(Boolean).join(" · ")}`;
};

const ReceiptHead = ({ run }) => h("header", { className: "receipt-head" },
  h("div", null, h("h2", null, tierTitle(run)), h("p", { className: "sub" }, receiptLine(run))),
  h(Copy, { text: run.run, label: "Copy run ID" }));

const Recorded = ({ run, findings, details }) => (findings.length === 0 ? null : h(Section, { id: "findings", title: isAudit(run) ? "Recorded findings" : "Recorded failures", aside: num(findings.length) },
  h(FindingsList, { findings, details })));

const RunBody = ({ data, project, run }) => {
  const findings = data.findings ?? run.failures ?? [];
  return h("div", { className: "stack" },
    h(ReceiptHead, { run }),
    h(Verdict, { run }),
    h(Video, { project, run }),
    h(Section, { id: "checks", title: "Checks" }, h(Checklist, { run: { ...run, failures: findings }, events: data.steps, currentDetails: data.currentRuleDetails }), notPassing(run) ? null : h(NextAction, { text: run.next })),
    h(Recorded, { run, findings, details: run.ruleDetails ?? data.currentRuleDetails ?? {} }),
    h(RunInputs, { inputs: run.inputs, recorded: run.hasInputEvidence }),
    h(Facts, { run }),
    h(Streak, { project, run, streak: data.streak ?? streakOf(data.runs, run) }));
};

const Receipt = ({ data, project, wanted }) => {
  const { missing, run } = pickRun(data.runs, wanted);
  if (missing) return h(Empty, null, `Warden has no retained record for run ${missing} in ${project}.`);
  if (run === undefined) return h(Empty, null, `No check has run in ${project} yet.`);
  return h(RunBody, { data, project, run });
};

export const RunPage = ({ project, at }) => {
  const wanted = at.params.get("run") ?? undefined;
  const state = useResource(`/api/runs?project=${q(project)}&limit=100&view=receipt${wanted ? `&run=${q(wanted)}` : "&detail=1"}`);
  return h(ProjectFrame, { project, tab: "runs" }, () => h(Held, { state, what: "the run receipt" }, (data) => h(Receipt, { data, project, wanted })));
};
