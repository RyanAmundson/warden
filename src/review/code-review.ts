import { Ajv, type ValidateFunction } from "ajv";
import { posix } from "node:path";
import type { Normalized, ReviewAdapter, ReviewScope } from "./adapter.js";
import { reviewError, reviewPrompt } from "./brief.js";
import type { RawFinding, Touched } from "./findings.js";

const PR_URL = /^https:\/\/github\.com\/([a-z\d][a-z\d-]*)\/([\w.-]+)\/pull\/[1-9]\d*$/i;
export const isPullRequestUrl = (value: string | undefined): boolean => value !== undefined && PR_URL.test(value) && new URL(value).pathname === value.slice("https://github.com".length);

const CLEAN = "No issues found. Checked for bugs and repository instruction compliance.";
const LEGACY_CLEAN = "No issues found. Checked for bugs and CLAUDE.md compliance.";
const SHAPE = `Return one JSON object without Markdown fences:
{
  "pullRequest": "<pull request URL>",
  "reviewedBase": "<verified merge-base SHA>",
  "reviewedHead": "<verified full head SHA>",
  "nativeSummary": "<actual summary of the completed review>",
  "findings": [
    { "title": "<validated issue>", "file": "<repository-relative path>",
      "line": <first head line>, "endLine": <last head line, optional>,
      "source": "<exact excerpt of nativeSummary identifying this issue>",
      "correction": "<what would fix the issue>", "earlier": <matching previous finding number, optional> }
  ]
}
Use an empty findings array only with the exact clean terminal summary: ${CLEAN}
If the review was skipped, invalidated, or a finding cannot be located, return an object with "error" describing why the review could not be completed. Preserve the native summary if you have it.`;

interface Finding {
  title: string;
  file: string;
  line: number;
  endLine?: number;
  source: string;
  correction: string;
  earlier?: number;
}

interface Report {
  pullRequest: string;
  reviewedBase: string;
  reviewedHead: string;
  nativeSummary: string;
  findings: Finding[];
}

const line = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const nonempty = { type: "string", pattern: "\\S" };
const reportSchema = {
  type: "object", additionalProperties: false,
  required: ["pullRequest", "reviewedBase", "reviewedHead", "nativeSummary", "findings"],
  properties: {
    pullRequest: nonempty, reviewedBase: nonempty, reviewedHead: nonempty, nativeSummary: nonempty,
    findings: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["title", "file", "line", "source", "correction"],
        properties: { title: nonempty, file: nonempty, line, endLine: line, source: nonempty, correction: nonempty, earlier: line },
      },
    },
  },
};
let reportValidator: ValidateFunction<Report> | undefined;

function valid(body: unknown): body is Report {
  reportValidator ??= new Ajv().compile<Report>(reportSchema);
  return reportValidator(body);
}

const sourcePath = (file: string): boolean =>
  !posix.isAbsolute(file) && !file.includes("\0") &&
  file.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");

const readReport = (report: string): unknown => {
  try {
    return JSON.parse(report);
  } catch {
    return undefined;
  }
};

export const codeReviewBase = (report: string): string | undefined => {
  const body = readReport(report);
  return valid(body) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(body.reviewedBase) ? body.reviewedBase : undefined;
};

const RERUN = "rerun the native read-only Code Review invocation and save its exact scope, summary, and findings as JSON.";

const invalid = (head: string, title: string): Normalized => reviewError(head, title, RERUN);

const readFailure = (body: unknown): string | undefined => {
  if (body === undefined) return "The Code Review report is unreadable";
  if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
    return `Code Review did not complete: ${body.error}`;
  }
  return undefined;
};

const namesOtherScope = (body: Report, scope: ReviewScope): boolean =>
  body.pullRequest !== scope.pullRequest || body.reviewedBase !== scope.base || body.reviewedHead !== scope.head;

interface Evidence {
  scope: ReviewScope;
  summary: string;
  committed: Touched | undefined;
}

const mislocated = (finding: Finding, summary: string): string | undefined => {
  const { file, line, endLine, source } = finding;
  if (sourcePath(file) && (endLine === undefined || endLine >= line) && summary.includes(source)) return undefined;
  return "The Code Review finding has an invalid location or lacks matching native evidence";
};

const outsideCommitted = (finding: Finding, committed: Touched | undefined): string | undefined => {
  const { file, line, endLine } = finding;
  const last = endLine ?? line;
  const added = committed?.[file]?.some(([first, stop]) => line >= first && last <= stop);
  if (added === true) return undefined;
  return `The Code Review location ${file}:${line} is outside the added or modified lines of the committed pull request`;
};

const unknownEarlier = (earlier: number | undefined, scope: ReviewScope): string | undefined => {
  if (earlier === undefined) return undefined;
  const listed = scope.previousHead !== undefined && (scope.previous === undefined || scope.previous.some((f) => f.n === earlier));
  return listed ? undefined : "The Code Review report refers to an unknown previous finding";
};

const rejectionOf = (finding: Finding, evidence: Evidence): string | undefined =>
  mislocated(finding, evidence.summary) ?? outsideCommitted(finding, evidence.committed) ?? unknownEarlier(finding.earlier, evidence.scope);

const rawFinding = (finding: Finding, n: number): RawFinding => {
  const { title, file, line, endLine, source, correction, earlier } = finding;
  return {
    n, severity: "important", title, file, line, correction, evidence: [source],
    ...(endLine === undefined ? {} : { endLine }),
    ...(earlier === undefined ? {} : { earlier }),
    reproducesOn: earlier === undefined ? ["head"] : ["head", "previous"],
    spec: false, flaky: false,
  };
};

const findingsOf = (body: Report, evidence: Evidence): RawFinding[] | string => {
  const findings: RawFinding[] = [];
  for (const reported of body.findings) {
    const rejection = rejectionOf(reported, evidence);
    if (rejection !== undefined) return rejection;
    findings.push(rawFinding(reported, findings.length + 1));
  }
  return findings;
};

const normalizeReport = (body: Report, scope: ReviewScope): Normalized => {
  const { reviewedBase, reviewedHead, nativeSummary, findings: reported } = body;
  if (namesOtherScope(body, scope)) return invalid(reviewedHead, "The Code Review report names a different pull request, merge base, or head");
  const clean = nativeSummary.trim() === CLEAN || nativeSummary.trim() === LEGACY_CLEAN;
  if (clean !== (reported.length === 0)) return invalid(reviewedHead, "The Code Review summary and findings disagree");
  const evidence: Evidence = { scope, summary: nativeSummary, committed: clean ? undefined : scope.committedChanges?.(reviewedBase, reviewedHead) };
  const findings = findingsOf(body, evidence);
  if (typeof findings === "string") return invalid(reviewedHead, findings);
  return { verdict: clean ? "pass" : "fail", reviewedHead, findings };
};

const normalize = (report: string, scope: ReviewScope): Normalized => {
  const body = readReport(report);
  const failure = readFailure(body);
  if (failure !== undefined) return invalid("", failure);
  if (!valid(body)) return invalid("", "The Code Review report lacks required scope or finding evidence");
  return normalizeReport(body, scope);
};

export const codeReview = {
  id: "code-review",
  invocation: (_rule, scope) => {
    if (!isPullRequestUrl(scope.pullRequest)) throw new Error("Code Review needs a GitHub pull request URL");
    const instructions = [
      `Use gh read-only to verify the pull request URL ${scope.pullRequest}, its headRefOid, and its baseRefOid. Verify that the merge base of baseRefOid and headRefOid is ${scope.base} and that headRefOid is ${scope.head}. Stop if the commits are unavailable or differ from this scope. If the merge base has changed, give its verified SHA and tell the caller to rerun the brief with that --base.`,
      `Independently review the committed diff for bugs and repository instruction compliance on ${scope.pullRequest}. Keep this review read-only. Never post comments, reviews, or other GitHub updates.`,
      "Capture the terminal summary. Read the pull request metadata again and discard the report if either commit changed during the review. If you could not complete the review, report the reason as an error.",
      "For each native finding, verify its file and location against the pull request diff at the reviewed head. Give one added or modified head line for the location, or a range entirely within one added or modified block. If any finding lacks a verifiable location or correction, report it as an error and preserve the native summary. Use earlier only for findings that match the previous findings listed above.",
    ].join("\n");
    return {
      task: "independent-review",
      input: {
        description: `GitHub Code Review of ${scope.head.slice(0, 12)}`,
        prompt: reviewPrompt(scope, SHAPE, instructions, "full"),
      },
    };
  },
  normalize,
} satisfies ReviewAdapter;
