import { writeFileSync } from "../io/sinks/files.js";
import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { commandText } from "../io/sources/process-output.js";
import { existingLinkStatus, pathExists, pathStatus } from "../io/sources/paths.js";
import { dirname, join } from "node:path";
import { PARSE_ERROR, type RunResult, type Violation } from "../adapters/types.js";
import { matchesPath } from "../records/paths.js";
import type { Guardrail, RecordSet } from "../records/types.js";
import { listWorktreeEntries } from "./changed.js";
import { waitingRules } from "./needs.js";
import { prefixOf, runGuardrails } from "./run.js";

export type Baseline = Record<string, Record<string, number>>;

export const BASELINE_PATH = ".warden/baseline.json";

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const counts = (value: unknown): value is Record<string, number> =>
  isMap(value) && Object.values(value).every((count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0);

export const isBaseline = (value: unknown): value is Baseline => isMap(value) && Object.values(value).every(counts);

export function parseBaseline(text: string, file = BASELINE_PATH): Baseline {
  const value: unknown = JSON.parse(text);
  if (!isBaseline(value)) throw new Error(`${file} must map guardrail IDs to file paths and nonnegative counts.`);
  return value;
}

export function readBaseline(root: string): Baseline {
  try {
    return parseBaseline(readSnapshot(fileText(join(root, BASELINE_PATH), "utf8")));
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return {};
    throw cause;
  }
}

export const projectWideEntries = (b: Baseline): string[] => Object.entries(b).filter(([, entries]) => "" in entries).map(([g]) => g);

export function writeBaseline(root: string, b: Baseline): void {
  const projectWide = projectWideEntries(b);
  if (projectWide.length > 0) throw new Error(`refusing to baseline project-wide failures of ${projectWide.join(", ")}`);
  writeFileSync(join(root, BASELINE_PATH), `${JSON.stringify(b, null, 2)}\n`);
}

export function carryRenames(b: Baseline, renames: Map<string, string>): Baseline {
  const out: Baseline = {};
  for (const [g, entries] of Object.entries(b)) {
    const carried = { ...entries };
    for (const [from, to] of renames) {
      if (carried[from] === undefined || carried[to] !== undefined) continue;
      carried[to] = carried[from];
      delete carried[from];
    }
    out[g] = carried;
  }
  return out;
}

interface RatchetOptions {
  touched: (v: Violation) => boolean;
  canRatchet: (result: RunResult, file: string) => boolean;
}

function applyRuleBaseline(r: RunResult, entries: Record<string, number>, files: string[], options: RatchetOptions): Violation[] {
  const byFile = new Map<string, Violation[]>(files.map((f) => [f, []]));
  const failures = r.violations.filter((v) => v.file === "");
  for (const v of r.violations) byFile.get(v.file)?.push(v);
  for (const [file, all] of byFile) {
    failures.push(...all.filter(options.touched));
    const vs = all.filter((v) => !options.touched(v));
    if (vs.length > (entries[file] ?? 0)) failures.push(...vs);
    else if (options.canRatchet(r, file)) {
      if (vs.length === 0) delete entries[file];
      else entries[file] = vs.length;
    }
  }
  return failures;
}

const ratcheted = (results: RunResult[], next: Baseline, files: string[], options: RatchetOptions): Violation[] => {
  const failures: Violation[] = [];
  for (const r of results) {
    if (r.status === "not-applicable" || r.status === "killed" || r.status === "error" || r.guardrail === PARSE_ERROR) continue;
    const entries = next[r.guardrail] ?? {};
    failures.push(...applyRuleBaseline(r, entries, files, options));
    next[r.guardrail] = entries;
  }
  return failures;
};

export function applyBaseline(
  results: RunResult[],
  baseline: Baseline,
  scanned: string[],
  { existing, touched = () => false, canRatchet = () => true }: Partial<RatchetOptions> & { existing: (file: string) => boolean },
): { failures: Violation[]; next: Baseline } {
  const next: Baseline = {};
  for (const [g, entries] of Object.entries(baseline)) {
    next[g] = Object.fromEntries(Object.entries(entries).filter(([f]) => existing(f)));
  }
  const parseErrors = results.filter((r) => r.guardrail === PARSE_ERROR).flatMap((r) => r.violations);
  const unparsed = new Set(parseErrors.map((v) => v.file));
  delete next[PARSE_ERROR];
  const files = scanned.filter((f) => !unparsed.has(f));
  const failures = [...parseErrors.filter((v) => scanned.includes(v.file)), ...ratcheted(results, next, files, { touched, canRatchet })];
  for (const [g, entries] of Object.entries(next)) if (Object.keys(entries).length === 0) delete next[g];
  return { failures, next };
}

const gitFiles = (root: string, untracked: boolean): string[] =>
  readSnapshot(commandText("git", ["ls-files", "-z", "--cached", ...(untracked ? ["--others", "--exclude-standard"] : [])], { cwd: root, encoding: "utf8" }))
    .split("\0")
    .filter((file) => file !== "");

export const projectFiles = (root: string, globs: string[], untracked = true): string[] =>
  gitFiles(root, untracked).filter((file) => (
    readSnapshot(pathExists(join(root, file))) && readSnapshot(pathStatus(join(root, file))).isFile() && globs.some((glob) => matchesPath(file, glob))
  ));

export async function projectInventory(root: string): Promise<{ entries: string[]; nonRegular: string[]; bytes: number }> {
  const parents = new Map<string, boolean>([[".", true]]);
  const isDirectory = (folder: string): boolean => {
    const cached = parents.get(folder);
    if (cached !== undefined) return cached;
    const directory = isDirectory(dirname(folder)) && readSnapshot(existingLinkStatus(join(root, folder)))?.isDirectory() === true;
    parents.set(folder, directory);
    return directory;
  };
  const entries: string[] = [];
  const nonRegular: string[] = [];
  let bytes = 0;
  for (const [file, submodule] of await listWorktreeEntries(root)) {
    if (!isDirectory(dirname(file))) continue;
    const stat = readSnapshot(existingLinkStatus(join(root, file)));
    if (stat === undefined && !submodule) continue;
    entries.push(file);
    if (stat?.isFile() === true && !submodule) bytes += stat.size;
    else nonRegular.push(file);
  }
  return { entries, nonRegular, bytes };
}

export async function measureBaseline(set: RecordSet, guardrails: Guardrail[]): Promise<{ baseline: Baseline; files: number; unparsed: string[] }> {
  const files = projectFiles(set.root, set.config.packs.flatMap((p) => p.paths));
  const waiting = waitingRules(set, set.root);
  const measured = guardrails.filter((g) => prefixOf(g) !== "cmd" && g.scope !== "project" && !waiting.has(g.id));
  const results = files.length === 0 || measured.length === 0 ? [] : await runGuardrails(set, measured, files, { root: set.root, generatedDir: join(set.root, ".warden/generated"), unbudgeted: true });
  const unparsed = results.filter((r) => r.guardrail === PARSE_ERROR).flatMap((r) => r.violations.map((v) => `${v.file}:${v.line}`));
  const baseline: Baseline = {};
  for (const r of results) {
    if (r.guardrail === PARSE_ERROR) continue;
    for (const v of r.violations) {
      const entries = (baseline[r.guardrail] ??= {});
      entries[v.file] = (entries[v.file] ?? 0) + 1;
    }
  }
  return { baseline, files: files.length, unparsed };
}
