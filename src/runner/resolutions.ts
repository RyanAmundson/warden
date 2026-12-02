import type { RunResult } from "../adapters/types.js";
import type { Tier } from "../records/types.js";
import { appendEvidence, RUN_TOTAL, type Evidence } from "./evidence.js";

interface ResolutionContext {
  at: string;
  root: string;
  tier: Tier;
  run: string;
  policy: string;
}

type Digests = Map<string, ReadonlyMap<string, string> | undefined>;

type Candidate = Evidence & { guardrail: string; file: string };

type Stale = Candidate & { kind: "fired"; status: "fail"; run: string; detail: string };

interface Passing {
  entry: Candidate;
  digest: string;
}

const resolvable = (e: Evidence, context: ResolutionContext): e is Candidate =>
  (e.kind === "fired" || e.kind === "resolved") && e.root === context.root && e.tier === context.tier && e.policy === context.policy && e.guardrail !== undefined && e.file !== undefined;

const passingDigests = (results: RunResult[]): Digests =>
  new Map(results.filter((r) => r.status === "pass" && r.overBudget !== true).map((r) => [r.guardrail, r.judgedFiles]));

const failedRuns = (previous: Evidence[], context: ResolutionContext): Set<string | undefined> =>
  new Set(previous.filter((e) => e.kind === "cost" && e.guardrail === RUN_TOTAL && e.root === context.root && e.tier === context.tier && e.outcome === "ran" && e.result === "fail").map((e) => e.run));

const newestPassing = (previous: Evidence[], passing: Digests, context: ResolutionContext): Passing[] => {
  const seen = new Set<string>();
  const found: Passing[] = [];
  for (let i = previous.length - 1; i >= 0; i--) {
    const entry = previous[i];
    if (entry === undefined || !resolvable(entry, context)) continue;
    const digest = passing.get(entry.guardrail)?.get(entry.file);
    if (digest === undefined) continue;
    const key = `${entry.guardrail}\0${entry.file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ entry, digest });
  }
  return found;
};

const stillStale = (p: Passing, completed: Set<string | undefined>): p is Passing & { entry: Stale } =>
  p.entry.kind === "fired" && p.entry.status === "fail" && p.entry.run !== undefined && completed.has(p.entry.run) && p.entry.detail !== undefined && p.entry.detail !== p.digest;

export function recordResolutions(project: string, previous: Evidence[], results: RunResult[], context: ResolutionContext): void {
  const passing = passingDigests(results);
  const completed = failedRuns(previous, context);
  for (const p of newestPassing(previous, passing, context)) {
    if (!stillStale(p, completed)) continue;
    const { entry } = p;
    appendEvidence(project, { ...context, kind: "resolved", guardrail: entry.guardrail, file: entry.file, status: "pass", detail: p.digest, sourceRun: entry.run, ...(entry.pack === undefined ? {} : { pack: entry.pack }) });
  }
}
