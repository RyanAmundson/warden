import { posix } from "node:path";
import type { Normalized, ReviewAdapter, ReviewScope } from "./adapter.js";
import { reviewError, reviewPrompt } from "./brief.js";
import type { RawFinding } from "./findings.js";

const SHAPE = `Reviewed head: <full commit id>
<file>:L<first>[-<last>]: <delete|stdlib|native|yagni|shrink>: <what to cut>. <replacement>.
net: -<N> lines possible.`;

const INSTRUCTIONS = "Use the ponytail:ponytail-review skill to review only unnecessary complexity. Include a repository-relative file even for a single-file change. For a finding still open from the previous round, append [earlier N] to the end of its line. If there are no findings, replace the finding and net lines with Lean already. Ship.";

const FINDING = /^(.+):L([1-9]\d*)(?:-([1-9]\d*))?: (delete|stdlib|native|yagni|shrink): (.+?)\. (.+)$/;
const HEAD = /^Reviewed head: (\S+)$/;
const EARLIER = /^ \[earlier ([1-9]\d*)\]$/;
const NET = /^net: -\d+ lines possible\.$/;
const LEAN = "Lean already. Ship.";
const MARKER = " [earlier";
const RERUN = "the report uses the Ponytail finding and net lines from the review brief.";

interface Parsed {
  file: string;
  first: string;
  last: string | undefined;
  tag: string;
  title: string;
  correction: string;
  earlier: number | undefined;
}

const earlierIn = (row: string, marker: number): number | undefined =>
  (marker === -1 ? undefined : Number(EARLIER.exec(row.slice(marker))?.[1]));

const parsedRow = (row: string): Parsed | undefined => {
  const marker = row.indexOf(MARKER);
  const match = FINDING.exec(marker === -1 ? row : row.slice(0, marker));
  if (match === null) return undefined;
  const [, file, first, last, tag, title, correction] = match;
  if (file === undefined || first === undefined || tag === undefined || title === undefined || correction === undefined) return undefined;
  return { file: posix.normalize(file), first, last, tag, title, correction, earlier: earlierIn(row, marker) };
};

const outside = (file: string): boolean => file === "." || file === ".." || file.startsWith("../") || posix.isAbsolute(file);

const inRange = (first: string, last: string | undefined): boolean => {
  const line = Number(first);
  const endLine = last === undefined ? undefined : Number(last);
  return Number.isSafeInteger(line) && (endLine === undefined || (Number.isSafeInteger(endLine) && endLine >= line));
};

const knownEarlier = (earlier: number | undefined, scope: ReviewScope): boolean =>
  earlier === undefined || (Number.isSafeInteger(earlier) && scope.previousHead !== undefined &&
    (scope.previous === undefined || scope.previous.some((finding) => finding.n === earlier)));

const rejectionOf = (parsed: Parsed, scope: ReviewScope): string | undefined => {
  if (outside(parsed.file)) return "The Ponytail report has a finding outside the repository";
  if (!inRange(parsed.first, parsed.last)) return "The Ponytail report has an invalid line range";
  if (!knownEarlier(parsed.earlier, scope)) return "The Ponytail report refers to an unknown previous finding";
  return undefined;
};

const rawFinding = (parsed: Parsed, n: number): RawFinding => ({
  n,
  severity: "minor",
  title: `${parsed.tag}: ${parsed.title}`,
  file: parsed.file,
  line: Number(parsed.first),
  ...(parsed.last === undefined ? {} : { endLine: Number(parsed.last) }),
  reproducesOn: parsed.earlier === undefined ? ["head"] : ["head", "previous"],
  spec: false,
  ...(parsed.earlier === undefined ? {} : { earlier: parsed.earlier }),
  flaky: false,
  correction: parsed.correction,
});

const findingOf = (row: string, scope: ReviewScope, n: number): RawFinding | string => {
  const parsed = parsedRow(row);
  if (parsed === undefined) return "The Ponytail report has an unreadable finding";
  const rejection = rejectionOf(parsed, scope);
  return rejection === undefined ? rawFinding(parsed, n) : rejection;
};

const findingsOf = (rows: string[], scope: ReviewScope): RawFinding[] | string => {
  const findings: RawFinding[] = [];
  for (const row of rows) {
    const finding = findingOf(row, scope, findings.length + 1);
    if (typeof finding === "string") return finding;
    findings.push(finding);
  }
  return findings;
};

const invalid = (reviewedHead: string, title: string): Normalized => reviewError(reviewedHead, title, RERUN);

const stated = (rows: string[]): boolean => NET.test(rows.pop() ?? "") && rows.length > 0;

const normalize = (report: string, scope: ReviewScope): Normalized => {
  const rows = report.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const reviewedHead = HEAD.exec(rows.shift() ?? "")?.[1] ?? "";
  if (reviewedHead !== scope.head) {
    return reviewError(reviewedHead, "The Ponytail report does not name the requested head", `the reviewer reviews ${scope.head} and starts its report with Reviewed head: ${scope.head}.`);
  }
  if (rows.length === 1 && rows[0] === LEAN) return { verdict: "pass", reviewedHead, findings: [] };
  if (!stated(rows)) return invalid(reviewedHead, "The Ponytail report has no complete findings or clean verdict");
  const findings = findingsOf(rows, scope);
  return typeof findings === "string" ? invalid(reviewedHead, findings) : { verdict: "fail", reviewedHead, findings };
};

export const ponytailReview = {
  id: "ponytail-review",
  invocation: (rule, scope) => ({
    tool: "Agent",
    input: {
      description: `Ponytail review of ${scope.head.slice(0, 12)}`,
      subagent_type: "general-purpose",
      model: rule.model,
      prompt: reviewPrompt(scope, SHAPE, INSTRUCTIONS),
    },
  }),
  normalize,
} satisfies ReviewAdapter;
