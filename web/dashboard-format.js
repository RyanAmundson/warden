export const PAGES = { overview: "Overview", configuration: "Configuration", projects: "Projects", project: "Project", about: "About", "pack-catalog": "Pack catalog", "rule-catalog": "Rule catalog", runs: "Runs", failures: "Current failures", packs: "Packs", "rule-strength": "Rule strength", violations: "Violations", determinism: "Determinism", tamper: "Tamper" };

const CHECKOUT_PAGES = new Set(["rule-strength", "violations"]);

export const PROJECT_PAGES = new Set(["project", "runs", "run", "failures", "packs", ...CHECKOUT_PAGES]);

export const checkoutPageUnavailable = (page, project) => project?.auditOnly && CHECKOUT_PAGES.has(page);

export const STEPS = [
  { id: "rules-intact", label: "rules intact", color: "#24364F" },
  { id: "tools-ready", label: "tools ready", color: "#5C7594" },
  { id: "rules", label: "rules", color: "#B8892B" },
  { id: "verdict", label: "verdict", color: "#7A5A1A" },
];

export const REST = "#C3CAD3";

export const SCALE_MS = 3000;

export const TRIGGERS = { "agent-edit": "agent edit", "git-commit": "git commit", manual: "manual run", audit: "manual audit", "main audit": "main branch update", "pack activation": "pack activation", daemon: "daemon" };

export const KIND_TEXT = { type: "compiler proves it", lint: "static analysis on every edit", runtime: "a command or test must pass", model: "a model decides", review: "a reviewer decides", instruction: "documented expectation", legacy: "wrapped old check" };

export const KIND_RANK = { type: 0, lint: 0, runtime: 1, model: 2, review: 3, instruction: 4, legacy: 5 };

export const DETERMINISTIC = new Set(["type", "lint", "runtime"]);

export const BAND_TEXT = { deterministic: "Automated checks with repeatable results", judgment: "A model or reviewer evaluates the rule", prose: "Instructions and legacy checks" };

export const DETAIL_TEXT = {
  "source-drift": "A pack or record file changed without warden compile.",
  "generated-drift": "A generated tool config no longer matches what compile wrote.",
  "lock-drift": "The lock no longer matches the records it was compiled from.",
  loosened: "The lock or baseline was edited to weaken a Guardrail.",
  "weakened-kind": "A Guardrail was moved to a weaker kind.",
  "base-moved": "The lock's base branch changed.",
  "missing-lock": "The lock file is missing.",
  "leftover-temp": "A temporary file from an interrupted compile is still there.",
  "hooks-disabled": "A settings file sets disableAllHooks.",
  "hook-unwired": "Git must invoke Warden’s generated pre-commit hook through the configured Git hooks path.",
  "plugin-missing": "The Warden Claude plugin was enabled here before and is no longer installed.",
  "plugin-disabled": "The Warden Claude plugin was enabled here before and is now turned off.",
  "gate-off": "A commit check ran with WARDEN_DAEMON=off, so it skipped the daemon gate.",
  "unchecked-commit": "A commit landed without a commit check that judged its tree.",
  "untrusted-trust": "A trust entry for a commit is not signed by the owner's trust key.",
  "record-error": "A record no longer loads.",
  removed: ".warden/config.yaml was removed.",
};

const ALERT_LABELS = {
  "hook-unwired": "Git pre-commit hook is not wired to Warden",
  "unchecked-commit": "Unchecked commit",
  "untrusted-trust": "Unsigned trust entry",
  "source-drift": "Source changed without compile",
  "generated-drift": "Generated config drifted",
  "lock-drift": "Lock drifted",
  loosened: "Guardrail loosened",
  "weakened-kind": "Guardrail weakened",
  "base-moved": "Base branch moved",
  "missing-lock": "Lock missing",
  "leftover-temp": "Leftover compile file",
  "hooks-disabled": "Hooks disabled",
  "plugin-missing": "Claude plugin missing",
  "plugin-disabled": "Claude plugin turned off",
  "gate-off": "Alert gate skipped",
  "record-error": "Record does not load",
  removed: "Warden config removed",
};

export const alertLabel = (detail) => ALERT_LABELS[detail] ?? detail;

export const OUTCOME_TITLE = { error: "Error", tampered: "Tampered", unstaged: "Unstaged changes", refused: "Refused" };

const UNWIRED = new Set(["hook-unwired", "hooks-disabled", "plugin-missing", "plugin-disabled", "gate-off", "removed"]);

export const UNWIRED_EFFECT = {
  "hook-unwired": "Commits land without a Warden check.",
  "hooks-disabled": "Claude Code runs no hooks here, so agent edits get no Warden check.",
  "plugin-missing": "Agent edits in Claude Code get no Warden check. Commit checks still run.",
  "plugin-disabled": "Agent edits in Claude Code get no Warden check. Commit checks still run.",
  "gate-off": "That commit check ran without the daemon's alert gate.",
  removed: "Warden has no config here, so it checks nothing.",
};


export const LOCK_KINDS = new Set(["source-drift", "generated-drift", "lock-drift", "loosened", "weakened-kind", "base-moved", "missing-lock", "leftover-temp"]);

export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const displayTime = (at) => (at ? new Date(at).toTimeString().slice(0, 8) : "–");

export const short = (at) => displayTime(at).slice(0, 5);

export const num = (n) => (n === null || n === undefined ? "–" : Number(n).toLocaleString("en-US"));

export const ms = (n) => (n === undefined || n === null ? "–" : Math.round(n).toLocaleString("en-US"));

export const elapsed = (n) => n == null ? "–" : n > 0 && n < 1 ? "<1 ms" : `${ms(n)} ms`;

export const plural = (n, word) => `${num(n)} ${word}${n === 1 ? "" : "s"}`;

export const trigger = (run) => TRIGGERS[run.trigger] ?? run.trigger ?? "–";

export const runFileLabel = (run) => run.file ?? (run.files == null ? "–" : plural(run.files, "file"));

export const isAudit = (run) => ["audit", "main audit", "pack activation", "continuous audit"].includes(run.trigger);

export const unwired = (run) => UNWIRED.has(run.alert);

export const isAuditModeRun = (run) => run.mode === "audit";


export const checkout = (run) => run.root ?? run.attemptedRoot;

export const pathTail = (path) => path.split("/").slice(-2).join("/");

export const shortRef = (ref) => ref?.replace(/^refs\/(heads|remotes)\//, "");

export const mainAuditRuns = (project) => {
  if (project.mainAuditRuns?.length) return project.mainAuditRuns;
  const audit = project.lastMainAudit ?? (project.lastRun?.trigger === "main audit" ? project.lastRun : undefined);
  return audit ? [audit] : [];
};

export const auditRefLabel = (audit) => esc(shortRef(audit.ref) ?? "main");

export const href = (page, params = {}) => {
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();
  return esc(`/${page === "overview" ? "" : page}${query === "" ? "" : `?${query}`}`);
};

export const ICON_X = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3 L9 9 M9 3 L3 9" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>';

export const ICON_DONE = '<svg width="14" height="14" viewBox="0 0 14 14" role="img" aria-label="passed"><path d="M3 7.5 L6 10.5 L11 4" stroke="#1F5E39" stroke-width="1.8" fill="none"/></svg>';

export const ICON_FAIL = '<svg width="14" height="14" viewBox="0 0 14 14" role="img" aria-label="failed"><path d="M3.5 3.5 L10.5 10.5 M10.5 3.5 L3.5 10.5" stroke="#8E1B14" stroke-width="1.8" fill="none"/></svg>';

export const ICON_SKIP = '<svg width="14" height="14" viewBox="0 0 14 14" role="img" aria-label="not run"><circle cx="7" cy="7" r="4.5" stroke="#9AA3AE" stroke-width="1.4" fill="none"/></svg>';

export const BRAND = '<svg width="34" height="14" viewBox="0 4 120 24" aria-hidden="true"><rect x="1" y="4" width="26" height="24" rx="7" fill="#C9A04A"/><circle cx="10" cy="16" r="3.5" fill="#1C2A3F"/><path d="M27 10 L112 10 L118 16.5 L112 23 L104 23 L100.5 20.25 L95.5 20.25 L88.5 24 L71.5 24 L64.5 14 L59.5 14 L52.5 21.5 L35.5 21.5 L32 24 L27 24 Z" fill="#C9A04A"/></svg>';

export const tierTitle = (run) => `${(run.tier ?? "").replace(/^./, (c) => c.toUpperCase())}${run.tier ? ` ${isAudit(run) ? "audit" : "check"}` : "Run"} · ${displayTime(run.at)}`;
