import { commandText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { linkStatus, linkTarget } from "../io/sources/paths.js";
import { fileText } from "../io/sources/file-contents.js";
import { join } from "node:path";

export type Severity = "critical" | "important" | "minor" | "environment";
export type Reproduces = "head" | "base" | "previous";
export interface RawFinding {
  n: number;
  severity: Severity;
  title: string;
  file?: string;
  line?: number;
  endLine?: number;
  reproducesOn: Reproduces[];
  spec: boolean;
  earlier?: number;
  flaky: boolean;
  correction: string;
  evidence?: string[];
}
export type FindingKind = "env" | "flake" | "unfixed" | "spec-unmet" | "pre-existing" | "regression" | "touched" | "untouched";
type Action = "fix-environment" | "rerun-alone" | "back-to-builder" | "file-task";
export interface ReviewFinding extends RawFinding {
  kind: FindingKind;
  action: Action;
  blocks: boolean;
}
export type Touched = Record<string, [number, number][]>;
export interface Triage {
  verdict: "pass" | "fail" | "operational";
  findings: ReviewFinding[];
  next: string | null;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const git = (root: string, args: string[], missing?: string): string => {
  try {
    return readSnapshot(commandText("git", args, { cwd: root, env: { ...process.env, LC_ALL: "C" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 }));
  } catch (cause) {
    if (!isObject(cause) || typeof cause.status !== "number") throw new Error("install git and put it on PATH, then run the review again");
    const stale = args[0]?.startsWith("--attr-source=") && typeof cause.stderr === "string" && cause.stderr.includes("unknown option: --attr-source");
    if (stale) {
      throw new Error("Recording a review needs Git 2.41 or later. Next action: upgrade Git and rerun warden review record.");
    }
    throw new Error(`run git rev-parse --verify ${missing ?? "HEAD"} to find the missing ref, then run the review again`);
  }
};

const octal = (escaped: string, code: string): string => {
  if (code === "a") return "\\u0007";
  if (code === "v") return "\\u000b";
  if (code.length === 3) return "\\u" + Number.parseInt(code, 8).toString(16).padStart(4, "0");
  return escaped;
};

const pathOf = (header: string): string => {
  const path = header.replace(/\t$/, "");
  if (!path.startsWith('"')) return path;
  const decoded: string = JSON.parse(path.replace(/\\([0-7]{3}|.)/g, octal));
  return decoded;
};

const untrackedText = (root: string, file: string): string => {
  const path = join(root, file);
  try {
    return readSnapshot(linkStatus(path)).isSymbolicLink() ? readSnapshot(linkTarget(path)) : readSnapshot(fileText(path, "utf8"));
  } catch {
    throw new Error("Git listed " + file + " as untracked, but Warden could not read it. Next action: check that " + file + " is readable or remove it, then run the review again");
  }
};

const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/;

const targetOf = (line: string): string | undefined => {
  const path = pathOf(line.slice(4));
  return path.startsWith("b/") ? path.slice(2) : undefined;
};

const hunkOf = (line: string): [number, number] | undefined => {
  const m = HUNK.exec(line);
  if (m === null) return undefined;
  const start = Number(m[1]);
  const count = m[2] === undefined ? 1 : Number(m[2]);
  return count > 0 ? [start, start + count - 1] : undefined;
};

const patchedLines = (patch: string): Touched => {
  const out: Touched = Object.create(null);
  let file: string | undefined;
  let header = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = undefined;
      header = true;
    }
    if (header && line.startsWith("+++ ")) {
      file = targetOf(line);
      header = false;
    }
    if (file === undefined) continue;
    const hunk = hunkOf(line);
    if (hunk !== undefined) (out[file] ??= []).push(hunk);
  }
  return out;
};

const patchOf = (root: string, from: string, to: string, mode: "worktree" | "no-untracked" | "commits"): string => {
  const attrs = mode === "commits" ? [`--attr-source=${to}`] : [];
  return git(root, [...attrs, "-c", "core.quotePath=false", "diff", "-U0", "--inter-hunk-context=0", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", from, to, "--"]);
};

const addUntracked = (root: string, out: Touched): void => {
  const listed = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  for (const file of listed.split("\0").filter((x) => x !== "")) {
    const text = untrackedText(root, file);
    const n = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    if (n > 0) out[file] = [[1, n]];
  }
};

export function touchedLines(root: string, from: string, to: string, mode: "worktree" | "no-untracked" | "commits" = "worktree"): Touched {
  for (const ref of [from, to]) git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], ref);
  const out = patchedLines(patchOf(root, from, to, mode));
  if (mode === "worktree") addUntracked(root, out);
  return out;
}

const located = (raw: RawFinding, touched: Touched): boolean => {
  if (raw.file === undefined) return true;
  const ranges = Object.hasOwn(touched, raw.file) ? touched[raw.file] : undefined;
  if (ranges === undefined) return false;
  const line = raw.line;
  return line === undefined || ranges.some(([a, b]) => (raw.endLine ?? line) >= a && line <= b);
};

const settled = (raw: RawFinding): [FindingKind, Action, boolean] | undefined => {
  if (raw.severity === "environment") return ["env", "fix-environment", false];
  if (raw.flaky) return ["flake", "rerun-alone", false];
  if (raw.earlier !== undefined) return ["unfixed", "back-to-builder", true];
  if (raw.spec) return ["spec-unmet", "back-to-builder", true];
  if (raw.reproducesOn.includes("base")) return ["pre-existing", "file-task", false];
  return undefined;
};

const locatedKind = (raw: RawFinding, touched: Touched, round: number): [FindingKind, Action, boolean] => {
  if (!located(raw, touched)) return ["untouched", "file-task", raw.severity === "critical"];
  if (raw.file !== undefined && round > 1 && !raw.reproducesOn.includes("previous")) return ["regression", "back-to-builder", true];
  return ["touched", "back-to-builder", true];
};

const kinds = (raw: RawFinding, touched: Touched, round: number): [FindingKind, Action, boolean] => settled(raw) ?? locatedKind(raw, touched, round);

export function classify(raw: RawFinding, touched: Touched, round: number): ReviewFinding {
  const [kind, action, blocks] = kinds(raw, touched, round);
  return { ...raw, kind, action, blocks };
}

const numbers = (fs: ReviewFinding[]): string => fs.map((f) => f.n).join(", ");

const verdictOf = (findings: ReviewFinding[]): Triage["verdict"] => {
  const operational = findings.some((f) => f.kind === "env" || f.kind === "flake");
  if (operational) return "operational";
  return findings.some((f) => f.blocks) ? "fail" : "pass";
};

const nextStep = (findings: ReviewFinding[], rerun: string, rerunAfterFix: string): string | null => {
  const first = (kind: FindingKind): ReviewFinding | undefined => findings.find((f) => f.kind === kind);
  const env = first("env");
  if (env !== undefined) return `fix the environment named in finding ${env.n}, then ${rerun}.`;
  const flake = first("flake");
  if (flake !== undefined) return `rerun the test named in finding ${flake.n} alone; if it fails again, file a slow-test task, then ${rerun}.`;
  const block = findings.filter((f) => f.blocks);
  if (block.length > 0) return `send findings ${numbers(block)} back to the builder, then ${rerunAfterFix} on the new head.`;
  const filed = findings.filter((f) => f.action === "file-task" && !f.blocks);
  return filed.length > 0 ? `file one task for each of findings ${numbers(filed)}.` : null;
};

export function triage(raws: RawFinding[], touched: Touched, round: number, { rerun, rerunAfterFix = rerun }: { rerun: string; rerunAfterFix?: string }): Triage {
  const findings = raws.map((r) => classify(r, touched, round));
  return { verdict: verdictOf(findings), findings, next: nextStep(findings, rerun, rerunAfterFix) };
}

export const exitCode = (t: Triage): 0 | 1 | 2 => (t.verdict === "operational" ? 2 : t.verdict === "fail" ? 1 : 0);
