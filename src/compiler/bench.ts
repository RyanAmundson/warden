import { mkdir, writeFile } from "../io/sinks/files.js";
import { readBytes } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { basename, dirname, join } from "node:path";
import type { RunContext, RunResult } from "../adapters/types.js";
import type { Finding } from "./consistency.js";
import { examplePrefix, withExampleProject, withExampleScaffold, withExampleUnits } from "./examples.js";
import { canonicalJson, packFiles, sha256 } from "./lock.js";
import { RecordError, exampleSet } from "../records/load.js";
import { enabledOn, pathGroups } from "../records/paths.js";
import { type BenchSettings, type Guardrail, type Pack, type RecordSet, benchSettings } from "../records/types.js";
import { readBenchCache, writeBenchCache } from "../runner/cache.js";
import { missingTools } from "../runner/needs.js";
import type { Measurement, Verdict } from "../runner/evidence.js";
import { adapters, prefixOf } from "../runner/run.js";
import { DidNotFinish, runOnCpuTime } from "./cpu-run.js";

const RUNS = 3;

const FIXED_RUNS = 9;

export const RANK: Verdict[] = ["fixed-input", "constant", "sublinear", "linear", "superlinear"];

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

const slope = (points: [number, number][], f: number): number => {
  const xs = points.map(([n]) => Math.log(n));
  const ys = points.map(([, ms]) => Math.log(Math.max(ms - f, 0.001)));
  const mx = mean(xs);
  const my = mean(ys);
  return xs.reduce((n, x, i) => n + (x - mx) * ((ys[i] ?? 0) - my), 0) / xs.reduce((n, x) => n + (x - mx) ** 2, 0);
};

export interface Subject {
  id: string;
  g: Guardrail;
  pack: Pack;
  practice: string;
  prefix: string;
  groups: string[][];
  time: (r: RunResult) => number;
}

const copyOf = (g: Guardrail, prefix: string, i: number): { path: string; original: string; content: string }[] =>
  typeof g.mustPass === "string"
    ? [{ path: `${prefix}warden-example-${i}.ts`, original: `${prefix}warden-example.ts`, content: g.mustPass }]
    : Object.entries(g.mustPass ?? {}).map(([path, content]) => ({ path: i === 0 ? path : `${prefix}bench-${i}/${path}`, original: path, content }));

const refuseUnmatched = (s: Subject, rerun: string): void => {
  if (prefixOf(s.g) === "cmd" || s.g.scope === "project") return;
  const lost = copyOf(s.g, s.prefix, 1).find((c) => enabledOn(c.original, s.groups) && !enabledOn(c.path, s.groups));
  if (lost === undefined) return;
  throw new RecordError(
    s.pack.file,
    `/guardrails/${s.g.id}/mustPass`,
    `Guardrail ${s.g.id} would not run on ${lost.path}, a copy of its mustPass example, because it is outside ${s.groups.map((g) => g.join(" & ")).join(", ")}. Next action: change the paths of Practice ${s.practice} in ${s.pack.file} so they also match files in a subfolder, or make the mustPass example of Guardrail ${s.g.id} a single file, then run ${rerun}.`,
  );
};

const WRITE_BATCH = 64;

const writeTree = async (root: string, tree: Record<string, string>): Promise<void> => {
  const entries = Object.entries(tree).map(([file, content]) => ({ path: join(root, file), content }));
  const directories = [...new Set(entries.map(({ path }) => dirname(path)))];
  for (let i = 0; i < directories.length; i += WRITE_BATCH) {
    await Promise.all(directories.slice(i, i + WRITE_BATCH).map((dir) => mkdir(dir, { recursive: true })));
  }
  for (let i = 0; i < entries.length; i += WRITE_BATCH) {
    await Promise.all(entries.slice(i, i + WRITE_BATCH).map(({ path, content }) => writeFile(path, content)));
  }
};

type BenchCommand = "warden bench" | "warden compile";

interface BenchQuery {
  project: RecordSet;
  s: Subject;
  cfg: BenchSettings;
  rerun: BenchCommand;
  signal?: AbortSignal | undefined;
  hangMs?: number | undefined;
}

interface BenchRun {
  set: RecordSet;
  s: Subject;
  cfg: BenchSettings;
  rerun: BenchCommand;
  systemOne: boolean;
  signal: AbortSignal | undefined;
  hangMs: number | undefined;
  root: string;
  files: string[];
  folders: string[];
  copies: number;
  seen: Map<number, number[]>;
  clock: Map<number, number>;
  cpu: Map<number, number>;
  ctx: RunContext;
}

const contextOf = (q: BenchQuery, root: string, commit: string | undefined, fixedInput: boolean): RunContext => ({
  root,
  generatedDir: join(root, ".warden/generated"),
  ...(commit === undefined ? {} : { base: commit }),
  unbudgeted: !fixedInput,
  ...(q.rerun === "warden compile" ? { omitTscProgramSize: true, eslintBenchmarkScope: {} } : {}),
  ...(q.signal === undefined ? {} : { signal: q.signal }),
});

const growTo = async (b: BenchRun, n: number): Promise<void> => {
  const { s } = b;
  const tree: Record<string, string> = {};
  for (; b.copies < n; b.copies++) {
    if (s.g.unitExample !== undefined) b.folders.push(b.copies === 0 ? "" : `${s.prefix}bench-${b.copies}`);
    for (const c of copyOf(s.g, s.prefix, b.copies)) {
      tree[c.path] = c.content;
      b.files.push(c.path);
    }
  }
  await writeTree(b.root, tree);
};

const refuseFailed = (b: BenchRun, bad: RunResult | undefined): void => {
  const { s } = b;
  if (bad?.status === "killed" && bad.recovery !== undefined) {
    throw new RecordError(s.pack.file, `/guardrails/${s.g.id}/budgetMs`, `Guardrail ${s.g.id} exceeded its ${s.g.budgetMs} ms budget. ${bad.recovery}`);
  }
  if (bad !== undefined) {
    throw new RecordError(
      s.pack.file,
      `/guardrails/${s.g.id}/mustPass`,
      `Guardrail ${s.g.id} failed on a copy of its mustPass example at ${bad.violations[0]?.file || b.files[0]}. Next action: change the mustPass example of Guardrail ${s.g.id} in ${s.pack.file} so every copy of it passes, then run ${b.rerun}.`,
    );
  }
};

const refuseSlow = (b: BenchRun, own: RunResult): void => {
  const { s } = b;
  if (own.overBudget === true || (b.systemOne && (own.judgment?.liveMs ?? 0) > s.g.budgetMs)) {
    throw new RecordError(s.pack.file, `/guardrails/${s.g.id}/budgetMs`, `Guardrail ${s.g.id} used more than its ${s.g.budgetMs} ms budget of ${s.g.implementation.startsWith("system-one:") ? "time" : "CPU time"}. Next action: make the mustPass example finish within budget, then run ${b.rerun}.`);
  }
};

const liveTime = (b: BenchRun, own: RunResult): number => {
  if (b.systemOne && own.judgment === undefined) throw new Error(`no model timing for guardrail ${b.s.g.id}`);
  return own.judgment?.liveMs ?? b.s.time(own);
};

const finished = async (b: BenchRun, scenario: RecordSet): ReturnType<typeof runOnCpuTime> => {
  const { s, ctx } = b;
  try {
    return await runOnCpuTime(scenario, s.g, b.files, { ctx: s.g.exampleToolCommands ? { ...ctx, toolCommands: s.g.exampleToolCommands } : ctx, hangMs: b.hangMs });
  } catch (cause) {
    if (!(cause instanceof DidNotFinish)) throw cause;
    throw new RecordError(s.pack.file, `/guardrails/${s.g.id}/mustPass`, `${cause.message} It was checking ${b.files.length} copies of its mustPass example. Next action: find what Guardrail ${s.g.id} waits for or repeats, then run ${b.rerun}.`);
  }
};

const timed = async (b: BenchRun, n: number, count: number): Promise<number[]> => {
  b.signal?.throwIfAborted();
  await growTo(b, n);
  const scenario = withExampleUnits(b.set, b.s.g, b.folders);
  const times: number[] = [];
  for (let i = 0; i < count; i++) {
    b.signal?.throwIfAborted();
    const { results, clockMs } = await finished(b, scenario);
    b.signal?.throwIfAborted();
    refuseFailed(b, results.find((r) => r.status !== "pass"));
    const own = results.find((r) => r.guardrail === b.s.g.id);
    if (own === undefined) throw new Error(`no result for guardrail ${b.s.g.id}`);
    refuseSlow(b, own);
    times.push(liveTime(b, own));
    b.clock.set(n, Math.min(clockMs, b.clock.get(n) ?? Infinity));
    b.cpu.set(n, Math.min(own.ms, b.cpu.get(n) ?? Infinity));
  }
  return times;
};

const at = async (b: BenchRun, n: number): Promise<number> => {
  if (!b.seen.has(n)) b.seen.set(n, await timed(b, n, RUNS));
  return Math.min(...(b.seen.get(n) ?? []));
};

const sampled = async (b: BenchRun, n: number, reps: number): Promise<number> => {
  const kept = b.seen.get(n) ?? [];
  const all = [...kept, ...(await timed(b, n, RUNS * reps - kept.length))];
  return Math.min(...Array.from({ length: RUNS }, (_, i) => mean(all.slice(i * reps, (i + 1) * reps))));
};

const sizes = async (b: BenchRun, base: number): Promise<[number, number][]> => {
  const points: [number, number][] = [];
  for (const m of [1, 2, 4, 8]) points.push([base * m, await at(b, base * m)]);
  return points;
};

const fixedMeasurement = async (b: BenchRun): Promise<Measurement> => {
  const f = Math.min(...(await timed(b, 1, b.systemOne ? 1 : RUNS)));
  return { verdict: "fixed-input", points: [[1, f]], f, ...(b.systemOne ? { timing: "live-model" as const } : {}) };
};

const scalingMeasurement = async (b: BenchRun): Promise<Measurement> => {
  const { cfg } = b;
  const f = Math.min(...(await timed(b, 1, FIXED_RUNS)));
  let base = cfg.baseFiles;
  while ((await at(b, base)) - f < cfg.minMarginalMs) {
    if (base * 16 > cfg.maxFiles) return { verdict: "constant", points: await sizes(b, cfg.baseFiles), f };
    base *= 2;
  }
  const points: [number, number][] = [];
  for (const m of [1, 2, 4, 8]) points.push([base * m, await sampled(b, base * m, Math.max(1, 4 / m))]);
  const largest = points[3];
  if (largest !== undefined && largest[1] - f < cfg.constantMs) return { verdict: "constant", points, f };
  const k = slope(points, f);
  return { verdict: k > cfg.linearMax ? "superlinear" : k < cfg.sublinearMax ? "sublinear" : "linear", k, points, f };
};

const WAIT_RATIO = 3;

const withWaits = (b: BenchRun, m: Measurement): Measurement => {
  const largest = m.points.at(-1)?.[0] ?? 1;
  const grown = (times: Map<number, number>): number => (times.get(largest) ?? 0) - (times.get(1) ?? 0);
  if (m.verdict === "superlinear" || grown(b.clock) < Math.max(b.cfg.minMarginalMs, WAIT_RATIO * grown(b.cpu))) return m;
  const points = m.points.map(([n]): [number, number] => [n, b.clock.get(n) ?? 0]);
  const k = slope(points, b.clock.get(1) ?? 0);
  if (k <= b.cfg.linearMax) return m;
  return { ...m, waits: { k, files: largest, clockMs: b.clock.get(largest) ?? 0, cpuMs: b.cpu.get(largest) ?? 0 } };
};

const startRun = async (q: BenchQuery, root: string, commit: string | undefined): Promise<Measurement> => {
  const { project, s } = q;
  const set = exampleSet(project);
  const systemOne = s.g.implementation === "system-one:noul";
  const fixedInput = systemOne || s.g.benchmark === "fixed-input";
  const adapter = adapters.get(prefixOf(s.g));
  if (adapter === undefined) throw new Error(`Adapter ${prefixOf(s.g)} is not registered`);
  const b: BenchRun = { set, s, cfg: q.cfg, rerun: q.rerun, systemOne, signal: q.signal, hangMs: q.hangMs, root, files: [], folders: [], copies: 0, seen: new Map(), clock: new Map(), cpu: new Map(), ctx: contextOf(q, root, commit, fixedInput) };
  await writeTree(root, adapter.emit([s.g], set));
  return fixedInput ? fixedMeasurement(b) : withWaits(b, await scalingMeasurement(b));
};

const measure = (q: BenchQuery): Promise<Measurement> => {
  const run = (root: string, commit?: string): Promise<Measurement> => startRun(q, root, commit);
  const prefix = prefixOf(q.s.g);
  return q.rerun === "warden compile" && (prefix === "eslint" || prefix === "tsc") ? withExampleScaffold(run) : withExampleProject(run);
};

export const benchSubject = async (set: RecordSet, s: Subject, cfg: BenchSettings, { rerun, signal, hangMs }: { rerun: BenchCommand; signal?: AbortSignal | undefined; hangMs?: number | undefined }): Promise<Measurement & { previous?: Measurement }> => {
  refuseUnmatched(s, rerun);
  const q: BenchQuery = { project: set, s, cfg, rerun, signal, hangMs };
  const first = await measure(q);
  if (first.verdict !== "superlinear") return first;
  return { ...(await measure(q)), previous: first };
};

export const subjectsOf = (set: RecordSet, gs: Guardrail[]): Subject[] =>
  set.packs.flatMap((pack) =>
    pack.practices.flatMap((x) => {
      const groups = pathGroups(x.paths, set.config.packs.find((p) => p.id === pack.id)?.paths ?? []);
      const prefix = examplePrefix(groups[0]);
      return x.guardrails.filter((g) => gs.includes(g)).map((g): Subject => ({ id: g.id, g, pack, practice: x.id, prefix: g.scope === "project" ? "" : prefix, groups: g.scope === "project" ? [] : groups, time: (r) => r.ruleMs ?? r.ms }));
    }),
  );


const r1 = (n: number): number => Math.round(n * 10) / 10;

export const waitsText = (id: string, m: Measurement): string | undefined =>
  m.waits === undefined
    ? undefined
    : `Guardrail ${id} is superlinear in files by the clock (k=${m.waits.k.toFixed(2)}), but not by CPU time (${m.k === undefined ? m.verdict : `k=${m.k.toFixed(2)}`}); on ${m.waits.files} files it took ${r1(m.waits.clockMs)}ms by the clock and ${r1(m.waits.cpuMs)}ms of CPU time. Either this computer is busy or the rule waits. Next action: if this repeats, find what ${id} waits for.`;

export const pointsText = (m: Measurement): string => `${m.points.map(([n, ms]) => `${n} files ${r1(ms)}ms`).join(", ")}; fixed ${r1(m.f)}ms`;

const packCode = async (dir: string | undefined): Promise<string[][]> => {
  if (dir === undefined) return [];
  const base = dirname(dir);
  const files = (await packFiles(base, basename(dir))).sort();
  return Promise.all(files.map(async (f) => [f, sha256(await firstValueFrom(readBytes(join(base, f))))]));
};

export async function benchKey(s: Subject, warden: string, cfg: BenchSettings): Promise<string> {
  const code = await packCode(s.g.packDir);
  const mode = s.g.benchmark === undefined ? [] : [s.g.benchmark];
  return sha256(canonicalJson(["bench-cpu", s.g.id, s.g.version, s.g.implementation, s.g.options ?? null, warden, cfg, s.groups, code, ...mode]));
}

const slopeOf = (id: string, m: Measurement): number => {
  if (m.k === undefined) throw new Error(`the benchmark measurement of Guardrail ${id} has no slope`);
  return m.k;
};

export async function admit(set: RecordSet, warden: string, admitted: (pack: Pack) => boolean = () => false): Promise<{ findings: Finding[]; notices: string[]; warnings: string[] }> {
  const cfg = benchSettings(set.config);
  const gs = set.packs.filter((p) => !admitted(p)).flatMap((p) => p.practices.flatMap((x) => x.guardrails.filter((g) => g.kind !== "instruction" && missingTools(g).length === 0)));
  const findings: Finding[] = [];
  const notices: string[] = [];
  const warnings: string[] = [];
  for (const s of subjectsOf(set, gs)) {
    const key = await benchKey(s, warden, cfg);
    let m = readBenchCache(key);
    try {
      m ??= await benchSubject(set, s, cfg, { rerun: "warden compile" });
    } catch (cause) {
      if (!(cause instanceof RecordError)) throw cause;
      findings.push({ code: "bench-failed", record: s.g.id, message: cause.message });
      continue;
    }
    if (m.verdict === "superlinear") {
      notices.push(`Guardrail ${s.g.id} is superlinear in files (k=${slopeOf(s.g.id, m).toFixed(2)}, measured twice); points: ${pointsText(m)}. Next action: run warden bench --rule ${s.g.id}, and make ${s.g.id} linear in files if it agrees.`);
    }
    const waits = waitsText(s.g.id, m);
    if (waits === undefined) writeBenchCache(key, m);
    else warnings.push(waits);
  }
  return { findings, notices, warnings };
}
