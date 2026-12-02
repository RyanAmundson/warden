import { isAbsolute, relative, sep } from "node:path";

import { type ExternalReport, fields } from "./external-report.js";

interface Checked {
  file: string;
  messages: unknown[];
  errorCount: unknown;
  warningCount: unknown;
}

interface Diagnostic {
  severity: 1 | 2;
  ruleId: string | null;
  line: number | undefined;
  message: string;
  fatal: unknown;
}

interface Counts {
  errors: number;
  warnings: number;
  ignored: boolean;
}

const checkedFile = (entry: unknown, root: string, tracked: ReadonlySet<string>, seen: Set<string>): Checked => {
  const { filePath, messages, errorCount, warningCount } = fields(entry);
  if (typeof filePath !== "string" || !isAbsolute(filePath) || !Array.isArray(messages)) {
    throw new Error("Each ESLint entry needs an absolute file path and a messages array.");
  }
  const file = relative(root, filePath).split(sep).join("/");
  if (!tracked.has(file) || seen.has(file)) throw new Error(`ESLint report repeats or names a file outside the checked commit: ${file}.`);
  seen.add(file);
  return { file, messages, errorCount, warningCount };
};

const isLine = (line: unknown): line is number | undefined =>
  line === undefined || (typeof line === "number" && Number.isSafeInteger(line) && line >= 0);

const isRule = (ruleId: unknown): ruleId is string | null => ruleId === null || typeof ruleId === "string";

const diagnosticIn = (value: unknown, file: string): Diagnostic => {
  const { severity, ruleId, line, message, fatal } = fields(value);
  if (typeof message !== "string" || !isLine(line) || (severity !== 1 && severity !== 2) || !isRule(ruleId)) {
    throw new Error(`Invalid ESLint diagnostic in ${file}.`);
  }
  return { severity, ruleId, line, message, fatal };
};

const readDiagnostics = (messages: unknown[], file: string, findings: ExternalReport["findings"]): Counts => {
  const counts: Counts = { errors: 0, warnings: 0, ignored: false };
  for (const raw of messages) {
    const { severity, ruleId, line, message, fatal } = diagnosticIn(raw, file);
    if (fatal === true) throw new Error(`ESLint could not check ${file}: ${message}`);
    if (severity === 1) {
      counts.warnings++;
      counts.ignored = ruleId === null && line === undefined && message.startsWith("File ignored ");
    } else {
      counts.errors++;
      findings.push({ file, line: line ?? 0, rule: ruleId ?? "eslint", message });
    }
  }
  return counts;
};

export function readESLintReport(raw: unknown, root: string, tracked: ReadonlySet<string>): ExternalReport {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("Expected a nonempty ESLint JSON report.");

  const seen = new Set<string>();
  const files: string[] = [];
  const findings: ExternalReport["findings"] = [];
  let warnings = 0;

  for (const entry of raw) {
    const { file, messages, errorCount, warningCount } = checkedFile(entry, root, tracked, seen);
    const counts = readDiagnostics(messages, file, findings);
    if (counts.errors !== errorCount || counts.warnings !== warningCount) throw new Error(`ESLint diagnostic counts disagree for ${file}.`);
    if (messages.length === 1 && counts.ignored) continue;
    files.push(file);
    warnings += counts.warnings;
  }
  if (files.length === 0) throw new Error("ESLint did not check any tracked files.");
  return { files, warnings, findings };
}
