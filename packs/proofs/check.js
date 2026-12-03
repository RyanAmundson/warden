import { canonicalPath, fileText, linkStatus, pathExists, processText, snapshot as readSnapshot } from "./dist/io.js";
import { isAbsolute, join, relative, sep } from "node:path";
import cases from "./cases.js";

const { findSpecs, main } = cases;

const BUILD_TIMEOUT_MS = 50_000;
const ESCAPES = [
  ["complete", /\bsorry\b/, "leaves a proof unfinished with sorry"],
  ["complete", /\badmit\b/, "leaves a proof unfinished with admit"],
  ["axioms", /^\s*(?:@\[[^\]]*\]\s*)?(?:(?:private|protected|noncomputable|unsafe)\s+)*axiom\s/, "assumes an unproved axiom"],
];

const kept = (char) => (char === "\n" ? "\n" : " ");
const NESTING = new Map([["/-", 1], ["-/", -1]]);

const lineComment = (text, at) => {
  let out = "";
  while (at < text.length && text[at] !== "\n") {
    out += " ";
    at += 1;
  }
  return { out: at < text.length ? `${out}\n` : out, at };
};

const stringLiteral = (text, at) => {
  let out = " ";
  for (at += 1; at < text.length && text[at] !== '"'; at += 1) {
    if (text[at] === "\\") {
      out += " ";
      at += 1;
    }
    out += kept(text[at]);
  }
  return { out: `${out} `, at };
};

// Blanks comments, nested block comments, and string literals, keeping line breaks, so the
// escape scan sees only code.
export function codeOnly(text) {
  let out = "";
  let depth = 0;
  let at = 0;
  while (at < text.length) {
    const two = text.slice(at, at + 2);
    if (depth > 0) {
      const nesting = NESTING.get(two);
      if (nesting !== undefined) {
        depth += nesting;
        out += "  ";
        at += 1;
      } else {
        out += kept(text[at]);
      }
    } else if (two === "/-") {
      depth = 1;
      out += "  ";
      at += 1;
    } else if (two === "--") {
      const line = lineComment(text, at);
      out += line.out;
      at = line.at;
    } else if (text[at] === '"') {
      const literal = stringLiteral(text, at);
      out += literal.out;
      at = literal.at;
    } else {
      out += text[at];
    }
    at += 1;
  }
  return out;
}

function scan(file, text, modes, record) {
  codeOnly(text).split("\n").forEach((line, index) => {
    for (const [mode, pattern, says] of ESCAPES) {
      if (modes.includes(mode) && pattern.test(line)) record(mode, `${file}:${index + 1}: ${says}`);
    }
  });
}

export function escapes(file, text) {
  const found = [];
  scan(file, text, ["complete", "axioms"], (_, detail) => found.push(detail));
  return found;
}

// Lean diagnostics look like `path/File.lean:12:4: error: ...`. Build errors and sorry
// warnings are findings; anything else from a failed build is a setup problem.
function buildDiagnostics(project, result) {
  if (result.error) throw new Error(`lake build in ${project}: ${result.error.message}`);
  const output = `${result.stdout}\n${result.stderr}`;
  // Lake prints either `File.lean:3:8: error: text` or `error: File.lean:3:8: text`. The
  // indented lines after it carry the goal or counterexample, so keep a few of them.
  const head = (line) => {
    const after = /([^\s:]+\.lean):(\d+):\d+:\s*(error|warning):\s*(.*)$/.exec(line);
    if (after) return { file: after[1], at: after[2], kind: after[3], text: [after[4]] };
    const before = /(error|warning):\s*([^\s:]+\.lean):(\d+):\d+:\s*(.*)$/.exec(line);
    return before && { file: before[2], at: before[3], kind: before[1], text: [before[4]] };
  };
  const LAKE_LINE = /^(?:[✖⚠✔ℹ]|\[\d+\/\d+\]|info:|error: build failed|Some required targets|- \S+$|Build completed)/;
  const diagnostics = [];
  let open = false;
  for (const line of output.split(/\r?\n/)) {
    const found = head(line);
    if (found) {
      diagnostics.push({ ...found, file: found.file.replace(/^(?:\.\/)+/, "") });
      open = true;
    } else if (LAKE_LINE.test(line.trim())) {
      open = false;
    } else if (open && line.trim() !== "" && diagnostics.at(-1).text.length < 12) {
      diagnostics.at(-1).text.push(line.trim());
    }
  }
  return diagnostics.filter(({ kind, text }) => kind === "error" || /declaration uses [`']sorry[`']/.test(text[0]))
    .map(({ kind, file, at, text }) => ({ mode: kind === "error" ? "build" : "complete", detail: `${join(project, file)}:${at}: ${text.filter(Boolean).join(" ")}` }));
}

function inspectBuild(project, result) {
  const diagnostics = buildDiagnostics(project, result);
  if (result.status === 0 || diagnostics.some((d) => d.mode === "build")) return diagnostics;
  const last = `${result.stdout}\n${result.stderr}`.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(" ");
  throw new Error(`lake build in ${project} stopped without a Lean diagnostic: ${last.slice(0, 600)}`);
}

export function interpretBuild(project, result) {
  return [...new Set(inspectBuild(project, result).map((d) => d.detail))];
}

const projectSetting = () => {
  const { project = "proofs" } = JSON.parse(process.env.WARDEN_SETTINGS ?? "{}");
  if (typeof project !== "string" || project === "" || isAbsolute(project)) throw new Error("Set the proofs pack's project to a project-relative folder");
  return project;
};

const lakeProject = (project, needsBuild) => {
  const root = readSnapshot(canonicalPath(process.cwd()));
  const where = join(root, project);
  if (!readSnapshot(pathExists(where)) || !readSnapshot(linkStatus(where)).isDirectory()) throw new Error(`Add a Lean 4 Lake project at ${project}`);
  const inside = relative(root, readSnapshot(canonicalPath(where)));
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error("Keep the Lean project inside the repository");
  if (!["lakefile.toml", "lakefile.lean"].some((f) => readSnapshot(pathExists(join(where, f))))) throw new Error(`Add lakefile.toml or lakefile.lean to ${project}`);
  if (needsBuild && !readSnapshot(pathExists(join(where, "lean-toolchain")))) throw new Error(`Pin the Lean version in ${project}/lean-toolchain`);
  const sources = findSpecs(where, [".lean"]).filter((f) => !f.startsWith("lakefile"));
  if (sources.length === 0) throw new Error(`Add the Lean sources of the proofs to ${project}`);
  return { where, sources };
};

const build = (project, where) => {
  const result = readSnapshot(processText("lake", ["build"], {
    cwd: where,
    env: { ...process.env, LEAN_ABORT_ON_PANIC: "1" },
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: BUILD_TIMEOUT_MS,
    killSignal: "SIGKILL",
  }));
  if (result.error?.code === "ENOENT") throw new Error("Install Lean with elan so lake is on PATH");
  if (result.signal === "SIGKILL") throw new Error(`lake build in ${project} ran past ${BUILD_TIMEOUT_MS / 1000} seconds`);
  return result;
};

function recordBuild(project, where, rows) {
  try {
    const result = build(project, where);
    for (const { mode, detail } of inspectBuild(project, result)) rows[mode]?.findings.push(detail);
    if (rows.complete && !rows.complete.findings.length && result.status !== 0) rows.complete.problem = "Lean could not finish checking proof completeness.";
  } catch (cause) {
    if (rows.build) rows.build.problem = cause.message;
    if (rows.complete && !rows.complete.findings.length) rows.complete.problem = cause.message;
  }
}

export default function runSelected(modes) {
  const project = projectSetting();
  const { where, sources } = lakeProject(project, modes.includes("build") || modes.includes("complete"));
  const rows = Object.fromEntries(modes.map((mode) => [mode, { findings: [] }]));
  if (rows.complete || rows.axioms) {
    for (const file of sources) scan(join(project, file), readSnapshot(fileText(join(where, file), "utf8")), modes, (mode, detail) => rows[mode].findings.push(detail));
  }
  if (rows.build || rows.complete) {
    recordBuild(project, where, rows);
  }
  return rows;
}

if (import.meta.main) await main(async () => {
  const rows = Object.values(runSelected(process.argv[2] ? [process.argv[2]] : ["build", "complete", "axioms"]));
  const findings = rows.flatMap((row) => row.findings);
  const problem = rows.find((row) => row.problem);
  if (problem && !findings.length) throw new Error(problem.problem);
  return findings;
});
