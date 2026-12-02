import type { ReviewRule } from "../records/types.js";
import type { Normalized, ReviewAdapter, ReviewScope } from "./adapter.js";
import { reviewError, reviewPrompt } from "./brief.js";
import type { RawFinding, Reproduces, Severity } from "./findings.js";

export const REPORT_SHAPE = `Verdict: PASS | FAIL
Reviewed head: <full commit id>

### <Critical|Important|Minor|Environment> <n>. <title>
- Where: <file>:<line>
- Reproduces on: <head, base, previous>
- Spec: yes | no
- Earlier: <n of the previous finding, only when it is not fixed>
- Flaky: yes | no
- Correction condition: <what makes it pass>`;

const REPORT_INSTRUCTIONS = "For Reproduces on, use only comma-separated tokens from head, base, and previous. For Spec and Flaky, use only yes or no. Put explanations in Correction condition.";

const REPRODUCES: readonly string[] = ["head", "base", "previous"];
const SEVERITIES = new Map<string, Severity>([
  ["Critical", "critical"], ["Important", "important"], ["Minor", "minor"], ["Environment", "environment"],
]);

const YES_NO = /^(yes|no)$/;
const VERDICT = /^Verdict: (PASS|FAIL)$/;
const HEAD = /^Reviewed head: (\S+)$/;
const HEADING = /^### (Critical|Important|Minor|Environment) (\d+)\. (.+)$/;
const DETAIL = /^- (Where|Reproduces on|Spec|Earlier|Flaky|Correction condition): (.+)$/;
const WHERE = /^(.*):(\d+)$/;

interface Detail {
  name: string;
  value: string;
}

interface Draft {
  verdict: Normalized["verdict"] | undefined;
  reviewedHead: string;
  problem: [string, string] | undefined;
  findings: RawFinding[];
}

const isReproduces = (value: string): value is Reproduces => REPRODUCES.includes(value);

const where = (value: string): { file: string; line: number } | undefined => {
  const m = WHERE.exec(value);
  if (m === null) return undefined;
  const [, file, line] = m;
  if (file === undefined || line === undefined) return undefined;
  return { file, line: Number(line) };
};

const detail = (line: string): Detail | undefined => {
  const m = DETAIL.exec(line);
  if (m === null) return undefined;
  const [, name, value] = m;
  if (name === undefined || value === undefined) return undefined;
  return { name, value };
};

const opened = (heading: RegExpExecArray): RawFinding | undefined => {
  const [, label, n, title] = heading;
  const severity = label === undefined ? undefined : SEVERITIES.get(label);
  if (severity === undefined || n === undefined || title === undefined) return undefined;
  return { n: Number(n), severity, title, reproducesOn: [], spec: false, flaky: false, correction: "" };
};

const field = (f: RawFinding, name: string, value: string): boolean => {
  if (name === "Where") {
    const at = where(value);
    if (at === undefined) f.file = value;
    else {
      f.file = at.file;
      f.line = at.line;
    }
    return true;
  }
  if (name === "Reproduces on") {
    const tokens = value.split(",").map((v) => v.trim());
    f.reproducesOn = tokens.filter(isReproduces);
    return f.reproducesOn.length === tokens.length;
  }
  if (name === "Earlier") {
    f.earlier = Number(value);
    return /^\d+$/.test(value);
  }
  if (name === "Spec" || name === "Flaky") {
    f[name === "Spec" ? "spec" : "flaky"] = value === "yes";
    return YES_NO.test(value);
  }
  f.correction = value;
  return true;
};

const unreadable = (n: number, label: string): string => `finding ${n} gives ${label} in the form REPORT_SHAPE gives it.`;

const readDetail = (draft: Draft, line: string): void => {
  const reported = detail(line);
  if (reported === undefined) return;
  const last = draft.findings[draft.findings.length - 1];
  if (last === undefined || field(last, reported.name, reported.value) || draft.problem !== undefined) return;
  draft.problem = [`Finding ${last.n} has an unreadable ${reported.name}: ${reported.value}`, unreadable(last.n, reported.name)];
};

const read = (draft: Draft, line: string): void => {
  const verdict = VERDICT.exec(line);
  const head = HEAD.exec(line);
  const heading = HEADING.exec(line);
  if (verdict !== null) draft.verdict = verdict[1] === "PASS" ? "pass" : "fail";
  const reviewed = head?.[1];
  if (reviewed !== undefined) draft.reviewedHead = reviewed;
  const entered = heading === null ? undefined : opened(heading);
  if (entered !== undefined) draft.findings.push(entered);
  readDetail(draft, line);
};

const draftOf = (report: string): Draft => {
  const draft: Draft = { verdict: undefined, reviewedHead: "", problem: undefined, findings: [] };
  for (const line of report.replaceAll("\r", "").split("\n").map((l) => l.trim())) read(draft, line);
  const uncorrected = draft.findings.find((f) => f.correction === "");
  if (uncorrected !== undefined) draft.problem ??= [`Finding ${uncorrected.n} has no Correction condition`, unreadable(uncorrected.n, "Correction condition")];
  return draft;
};

const rejectionOf = (draft: Draft, scope: ReviewScope): Normalized | undefined => {
  const { reviewedHead } = draft;
  if (reviewedHead === "") return reviewError(reviewedHead, "The report has no Reviewed head line", `the report gives Reviewed head: ${scope.head} after its Verdict line.`);
  if (reviewedHead !== scope.head) return reviewError(reviewedHead, `The report reviewed ${reviewedHead}, not ${scope.head}`, `the reviewer reviews ${scope.head} and reports Reviewed head: ${scope.head}.`);
  if (draft.problem !== undefined) return reviewError(reviewedHead, ...draft.problem);
  if (draft.verdict === "fail" && draft.findings.length === 0) return reviewError(reviewedHead, "The report says FAIL but no finding could be read", "each finding starts with a line of the form ### <Critical|Important|Minor|Environment> <n>. <title>, as REPORT_SHAPE gives it.");
  return undefined;
};

const normalize = (report: string, scope: ReviewScope): Normalized => {
  const draft = draftOf(report);
  const { verdict, reviewedHead, findings } = draft;
  if (verdict === undefined) return reviewError(reviewedHead, "The report has no Verdict line", "the report starts with Verdict: PASS or Verdict: FAIL, as REPORT_SHAPE gives it.");
  return rejectionOf(draft, scope) ?? { verdict, reviewedHead, findings };
};

export const superpowersReview = {
  id: "superpowers-review",
  invocation: (rule: ReviewRule, scope: ReviewScope) => ({
    tool: "Agent",
    input: { description: `Independent review of ${scope.head.slice(0, 12)}`, subagent_type: "general-purpose", model: rule.model, prompt: reviewPrompt(scope, REPORT_SHAPE, REPORT_INSTRUCTIONS) },
  }),
  normalize,
} satisfies ReviewAdapter;
