import { posix } from "node:path";
import type { Normalized, ReviewAdapter, ReviewScope } from "./adapter.js";
import { reviewError, reviewPrompt } from "./brief.js";
import type { RawFinding } from "./findings.js";

const CHECKS = [
  "Backgrounds and surfaces",
  "Overflow and clipping",
  "Alignment and fill",
  "Spacing tokens",
  "Shared controls",
  "Selection and toggle controls",
  "Nested navigation",
  "Interaction states",
  "Motion and reduced motion",
  "Empty, loading, and error states",
  "Working controls",
  "Data shown",
  "Visual encodings",
];

const SHAPE = `Reviewed head: <full commit id>
| Screen | Check | Result | Screenshot | Source | Correction |
| --- | --- | --- | --- | --- | --- |
| <screen name> | <check name> | PASS or FAIL | <screenshot path> | <repo-relative file>:<line> | <fix on FAIL, use - on PASS> |
`;

const INSTRUCTIONS = [
  "Use the ui-qa skill. Render the real UI from the requested head and follow its visual-testing instructions. Check the full matrix on every round, including 360–480, 1280, and 1920 px, relevant realistic states, and all scroll regions. Inspect the screenshots and compare any available design reference.",
  `For each affected screen, report one row per check and repeat the screen name in every row. Use these exact check names: ${CHECKS.join("; ")}. A verified absence of an affected control or state may pass with the screenshot and source that demonstrate it. Include an actionable correction on each failure. Below the table, record the tested pages, browser setup, viewport sizes, states, and limits from the visual-testing instructions. If the skill, requested UI, or screenshot tooling cannot be run, replace the table with one Environment: <reason> line.`,
].join("\n\n");

const HEADER = "| Screen | Check | Result | Screenshot | Source | Correction |";
const SEPARATOR = /^\|(?:\s*:?-{3,}:?\s*\|){6}$/;
const HEAD = /^Reviewed head: (\S+)$/;
const ENVIRONMENT = /^Environment: (.+)$/;
const LOCATION = /^(.*):([1-9]\d*)$/;
const RERUN = "the reviewer returns the full UI QA checklist with screenshot paths, source locations, and a correction for every failed check.";

const invalid = (reviewedHead: string, title: string): Normalized => reviewError(reviewedHead, title, RERUN);

interface Row {
  screen: string;
  name: string;
  result: string | undefined;
  screenshot: string | undefined;
  source: string | undefined;
  correction: string | undefined;
}

interface Located {
  file: string;
  line: number;
  screenshot: string;
}

type Screens = Map<string, Set<string>>;

const rowOf = (row: string): Row | undefined => {
  const columns = row.split("|").map((cell) => cell.trim());
  const [, screen, name, result, screenshot, source, correction] = columns;
  if (columns.length !== 8 || columns[0] !== "" || columns[7] !== "" || screen === undefined || screen === "" || name === undefined || !CHECKS.includes(name)) return undefined;
  return { screen, name, result, screenshot, source, correction };
};

const usable = (screenshot: string | undefined, file: string, line: number): boolean =>
  screenshot !== undefined && screenshot !== "" && screenshot !== "-" && Number.isSafeInteger(line) &&
  file !== "." && file !== ".." && !file.startsWith("../") && !posix.isAbsolute(file);

const located = (row: Row, check: string): Located | string => {
  const location = LOCATION.exec(row.source ?? "");
  const file = posix.normalize(location?.[1] ?? "");
  const line = Number(location?.[2]);
  const { screenshot } = row;
  if (!usable(screenshot, file, line) || screenshot === undefined) return `The UI QA report has no screenshot or valid source location for ${check}`;
  return { file, line, screenshot };
};

const correctionOf = (row: Row): string | undefined => {
  const { result, correction } = row;
  if (result === "FAIL" && correction !== undefined && correction !== "" && correction !== "-") return correction;
  return undefined;
};

const resultOf = (row: Row, spot: Located, check: string, n: number): RawFinding | string | undefined => {
  const correction = correctionOf(row);
  if (correction === undefined) {
    return row.result === "PASS" && row.correction === "-" ? undefined : `The UI QA report has no valid result or correction for ${check}`;
  }
  return {
    n, severity: "important", title: check, file: spot.file, line: spot.line,
    reproducesOn: ["head"], spec: true, flaky: false, correction, evidence: [spot.screenshot],
  };
};

const rowResult = (row: string, screens: Screens, n: number): RawFinding | string | undefined => {
  const parsed = rowOf(row);
  if (parsed === undefined) return "The UI QA report has an unknown or repeated checklist row";
  const checked = screens.get(parsed.screen) ?? new Set<string>();
  const check = `${parsed.screen} · ${parsed.name}`;
  if (checked.has(parsed.name)) return `The UI QA report repeats ${check}`;
  const spot = located(parsed, check);
  if (typeof spot === "string") return spot;
  const result = resultOf(parsed, spot, check, n);
  checked.add(parsed.name);
  screens.set(parsed.screen, checked);
  return result;
};

const unchecked = (screens: Screens): string | undefined => {
  for (const [screen, checked] of screens) {
    const missing = CHECKS.find((name) => !checked.has(name));
    if (missing !== undefined) return `The UI QA report has no result for ${screen} · ${missing}`;
  }
  return undefined;
};

const outcomeOf = (table: string[], reviewedHead: string): Normalized | string => {
  const screens: Screens = new Map();
  const findings: RawFinding[] = [];
  for (const row of table) {
    const result = rowResult(row, screens, findings.length + 1);
    if (typeof result === "string") return result;
    if (result !== undefined) findings.push(result);
  }
  if (screens.size === 0) return "The UI QA report has no screen results";
  const missing = unchecked(screens);
  return missing === undefined ? { verdict: findings.length === 0 ? "pass" : "fail", reviewedHead, findings } : missing;
};

const tableOf = (rows: string[]): string[] | string => {
  if (rows.shift() !== HEADER || !SEPARATOR.test(rows.shift() ?? "")) return "The UI QA report has no checklist table";
  const notes = rows.findIndex((row) => !row.startsWith("|"));
  if (notes !== -1 && rows.splice(notes).some((row) => row.startsWith("|"))) return "The UI QA report has checklist rows after its evidence notes";
  return rows;
};

const environmentOf = (rows: string[]): string | undefined => (rows.length === 1 ? ENVIRONMENT.exec(rows[0] ?? "")?.[1] : undefined);

const normalize = (report: string, scope: ReviewScope): Normalized => {
  const rows = report.split(/\r?\n/).map((row) => row.trim()).filter(Boolean);
  const reviewedHead = HEAD.exec(rows.shift() ?? "")?.[1] ?? "";
  if (reviewedHead !== scope.head) {
    return reviewError(reviewedHead, "The UI QA report does not name the requested head", `the reviewer renders ${scope.head} and starts the report with Reviewed head: ${scope.head}.`);
  }
  const environment = environmentOf(rows);
  if (environment !== undefined) return reviewError(reviewedHead, environment, "restore the environment the reviewer needs to render and inspect the UI, then rerun the full UI QA gate.");
  const table = tableOf(rows);
  if (typeof table === "string") return invalid(reviewedHead, table);
  const outcome = outcomeOf(table, reviewedHead);
  return typeof outcome === "string" ? invalid(reviewedHead, outcome) : outcome;
};

export const uiQaReview = {
  id: "ui-qa",
  invocation: (rule, scope) => ({
    tool: "Agent",
    input: {
      description: `UI QA of ${scope.head.slice(0, 12)}`,
      subagent_type: "general-purpose",
      model: rule.model,
      prompt: reviewPrompt(scope, SHAPE, INSTRUCTIONS, "full"),
    },
  }),
  normalize,
} satisfies ReviewAdapter;
