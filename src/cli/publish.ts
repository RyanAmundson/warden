import { commandText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { canonicalPath } from "../io/sources/paths.js";
import { fileText } from "../io/sources/file-contents.js";
import { wallTime } from "../runner/sources/clock.js";
import { join } from "node:path";
import { readESLintReport } from "../adapters/eslint-report.js";
import { readExternalReport } from "../adapters/external-report.js";
import { sha256 } from "../compiler/lock.js";
import { type EnrolledProject, enrollmentTampering, readEnrollments } from "../runner/enrollment-record.js";
import { type Evidence, RUN_TOTAL, appendEvidence, readEvidence } from "../runner/evidence.js";
import { TRUST_SIGNERS } from "../runner/trust.js";

const git = (cwd: string, ...args: string[]): string =>
  readSnapshot(commandText("git", ["--no-optional-locks", ...args], { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }));

interface Publication {
  project: string;
  report: string;
  snapshot: string;
  wardenRoot: string;
}

function enrolledFor(project: string, wardenRoot: string, format: "eslint" | "json", adapter: string): EnrolledProject {
  const enrolled = readEnrollments().get(project);
  if (enrolled === undefined) throw new Error(`Warden has no published ref enrolled for ${project}.`);
  const invalid = enrollmentTampering(enrolled.dir, join(wardenRoot, TRUST_SIGNERS))[0];
  if (invalid !== undefined) throw new Error(`Warden cannot verify the enrollment for ${project}: ${invalid.detail} (${invalid.file}).`);
  if (format === "eslint" ? adapter !== "eslint" : !enrolled.reportAdapters?.includes(adapter)) {
    throw new Error(`Report adapter ${adapter} is not registered for ${project} in format ${format}.`);
  }
  return enrolled;
}

export function publishReport(format: "eslint" | "json", adapter: string, publication: Publication): Evidence {
  const { project, report, snapshot, wardenRoot } = publication;
  const enrolled = enrolledFor(project, wardenRoot, format, adapter);

  const root = readSnapshot(canonicalPath(git(snapshot, "rev-parse", "--show-toplevel").trim()));
  const commit = git(root, "rev-parse", "--verify", "HEAD^{commit}").trim();
  if (git(root, "status", "--porcelain", "--untracked-files=normal") !== "") {
    throw new Error("Publish from the clean Git checkout that produced the report.");
  }
  const tracked = new Set(git(root, "ls-tree", "-rz", "--name-only", commit).split("\0").slice(0, -1));
  const raw: unknown = JSON.parse(readSnapshot(fileText(report, "utf8")));
  const result = format === "eslint" ? readESLintReport(raw, root, tracked) : readExternalReport(raw, commit, tracked);
  if (commit !== git(enrolled.root, "rev-parse", "--verify", "--end-of-options", `${enrolled.ref}^{commit}`).trim()) {
    throw new Error(`The report's checkout does not match ${project}'s current ${enrolled.ref}.`);
  }

  const run = sha256(JSON.stringify([enrolled.root, enrolled.ref, commit, adapter, result]));
  const existing = readEvidence(project, (line) => line.includes(run)).find((event) => event.run === run);
  if (existing !== undefined) return existing;

  const receipt: Evidence = {
    at: new Date(readSnapshot(wallTime())).toISOString(), kind: "cost", guardrail: RUN_TOTAL, run, trigger: "main audit",
    outcome: "ran", mode: "audit", result: result.findings.length === 0 ? "pass" : "fail", exit: 0, scope: "partial",
    root: enrolled.root, ref: enrolled.ref, commit, files: result.files.length, kinds: { lint: result.findings.length },
    report: { adapter, warnings: result.warnings },
    failures: result.findings.map(({ file, line, rule, message }) => ({ file, line, guardrail: rule, practice: adapter, doThis: message })),
  };
  appendEvidence(project, receipt);
  return receipt;
}
