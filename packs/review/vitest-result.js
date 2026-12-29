import { fileText, snapshot as readSnapshot, writeFileSync } from "./dist/io.js";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);

function sourcePosition(source, { line, column }) {
  const lines = source.getLineStarts();
  const position = lines[line - 1] + column - 1;
  return column > 0 && position < (lines[line] ?? source.end) ? position : -1;
}

function testCallback(ts, source, position) {
  let node = source;
  for (;;) {
    const child = ts.forEachChild(node, (entry) => entry.pos <= position && position < entry.end ? entry : undefined);
    if (!child) return ts.findAncestor(node, ts.isFunctionLike);
    node = child;
  }
}

function registeredAt(ts, callback, location) {
  const call = callback?.parent;
  if (!call || !ts.isCallExpression(call) || !call.arguments.includes(callback)) return false;
  const source = call.getSourceFile();
  const registered = sourcePosition(source, location);
  if (call.expression.getStart(source) <= registered && registered < call.expression.end) return true;
  const open = call.getChildren(source).find(token => token.kind === ts.SyntaxKind.OpenParenToken);
  return open?.getStart(source) === registered;
}

// Hook and cleanup errors also attach to a test case. Only a frame inside its registered callback proves a body assertion.
export function directBodyAssertion(test, error, sources) {
  const frame = error.stacks?.[0];
  const file = test.module.moduleId;
  if (error.name !== "AssertionError" || frame?.file !== file || !test.location) return false;
  const ts = require("typescript");
  if (!sources.has(file)) sources.set(file, ts.createSourceFile(file, readSnapshot(fileText(file, "utf8")), ts.ScriptTarget.Latest, true));
  const source = sources.get(file);
  return registeredAt(ts, testCallback(ts, source, sourcePosition(source, frame)), test.location);
}

function assertionFailed(test, sources) {
  const result = test.result();
  return result.state === "failed" && result.errors.some((error) => directBodyAssertion(test, error, sources));
}

function moduleResult(module, sources) {
  const tests = [...module.children.allTests()];
  return {
    file: module.moduleId,
    green: module.state() === "passed" && tests.some((test) => test.result().state === "passed") &&
      tests.every((test) => ["passed", "skipped"].includes(test.result().state)),
    assertions: tests.filter((test) => assertionFailed(test, sources)).map((test) => test.fullName),
  };
}

function validModule(module) {
  return typeof module?.file === "string" && typeof module.green === "boolean" &&
    Array.isArray(module.assertions) && module.assertions.every((name) => typeof name === "string");
}

function readResult(file) {
  const report = JSON.parse(readSnapshot(fileText(file, "utf8")));
  if (!["passed", "failed", "interrupted"].includes(report?.reason) || typeof report.cancelled !== "boolean" ||
      !Number.isSafeInteger(report.errors) || report.errors < 0 || !Array.isArray(report.modules) ||
      !report.modules.every(validModule)) throw new Error("Vitest produced an invalid review report");
  if (report.cancelled && report.reason !== "interrupted") throw new Error("Vitest reported inconsistent cancellation state");
  return report;
}

function witnessedCancellation(report, failed, negativeControl) {
  return negativeControl && failed && report.cancelled && report.reason === "interrupted";
}

function completeGreen(report, exitCode, selected) {
  return exitCode === 0 && report.reason === "passed" && !report.cancelled && selected.every((module) => module.green);
}

export default class VitestReviewResult {
  cancelled = false;
  sources = new Map();

  onInit(context) {
    this.context = context;
  }

  onTestCaseResult(test) {
    if (process.env.WARDEN_VITEST_NEGATIVE_CONTROL !== "1" || this.cancelled || !assertionFailed(test, this.sources)) return;
    this.cancelled = true;
    // Vitest awaits the current run in cancelCurrentRun(). Awaiting it here would also hold up the run.
    void this.context.cancelCurrentRun("test-failure");
  }

  onTestRunEnd(modules, errors, reason) {
    const report = { reason, errors: errors.length, cancelled: this.cancelled, modules: modules.map((module) => moduleResult(module, this.sources)) };
    writeFileSync(process.env.WARDEN_VITEST_RESULT, JSON.stringify(report), { flag: "wx" });
  }

  static testStatus(file, exitCode, { cwd, files, negativeControl = false }) {
    const report = readResult(file);
    if (report.errors > 0) throw new Error("Vitest reported unhandled errors");
    const expected = new Set(files.map((path) => resolve(cwd, path)));
    const selected = report.modules.filter((module) => expected.has(module.file));
    const failed = exitCode === 1 && selected.some((module) => module.assertions.length > 0);
    if (witnessedCancellation(report, failed, negativeControl)) return 1;
    if (expected.size === 0 || new Set(selected.map((module) => module.file)).size !== expected.size) throw new Error("Vitest did not report every requested test file");
    if (report.reason === "failed" && failed) return 1;
    if (completeGreen(report, exitCode, selected)) return 0;
    throw new Error("Vitest did not report a complete green run or an executed assertion failure in the requested files");
  }
}
