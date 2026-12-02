import { ICON_X, STEPS, isAuditModeRun, esc, isAudit, unwired } from "./dashboard-format.js";

export const passed = (run) => run.outcome === "ran" && run.result === "pass" && run.alert === undefined;

export const notPassing = (run) => !passed(run) && run.outcome !== "empty";

export const stoppedAt = (run) => {
  const reached = STEPS.filter((s) => run.steps?.[s.id] !== undefined);
  return reached.at(-1);
};

const alertOutcome = (run) => {
  if (isAudit(run)) return { cls: "err", text: "Refused", icon: true };
  if (isAuditModeRun(run)) return { cls: "err", text: `${unwired(run) ? "Warden unwired" : "Tamper alert"} · not blocked`, icon: true };
  return unwired(run) ? { cls: "tamper", text: "Warden unwired", icon: true } : { cls: "block", text: "Blocked by alert", icon: true };
};

const failedOutcome = (run) => {
  if (isAuditModeRun(run)) return { cls: "err", text: "Failed · not blocked", icon: true };
  if (!isAudit(run)) return { cls: "block", text: "Blocked", icon: true };
  if (run.exit === 0) return { cls: "err", text: "Advisory findings" };
  return { cls: "err", text: "Incomplete audit", icon: true };
};

const ranOutcome = (run) => {
  if (run.alert !== undefined) return alertOutcome(run);
  if (run.result === "pass") return { cls: "pass", text: "Pass" };
  if (run.result === "fail") return failedOutcome(run);
  return { cls: "idle", text: "No result recorded" };
};

const stoppedOutcome = (run) => {
  if (run.outcome === "empty") return { cls: "idle", text: "No changes" };
  if (run.outcome === "tampered") return { cls: "tamper", text: "Tampered", icon: true };
  if (run.outcome === "unstaged") return { cls: "err", text: "Unstaged", icon: true };
  if (run.outcome === "error") return { cls: "err", text: stoppedAt(run) ? `Error · ${stoppedAt(run).label}` : "Error", icon: true };
  return { cls: "idle", text: run.outcome ?? "Unknown" };
};

export const outcome = (run) => {
  if (run.outcome === "ran") return ranOutcome(run);
  if (run.outcome === "refused") return { cls: "err", text: "Refused", icon: true };
  return stoppedOutcome(run);
};

export const tag = ({ cls, text, icon }) => `<span class="tag ${cls}">${icon ? ICON_X : ""}${esc(text)}</span>`;
