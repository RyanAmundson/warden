import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Adapter, RunResult } from "../adapters/types.js";
import type { Finding } from "./consistency.js";
import { examplePrefix, withExampleProject, withExampleScaffold, withExampleUnits } from "./examples.js";
import { canonicalJson, packFiles, sha256 } from "./lock.js";
import { RecordError, exampleSet } from "../records/load.js";
import { enabledOn, pathGroups } from "../records/paths.js";
import { type BenchSettings, type Guardrail, type Pack, type RecordSet, benchSettings } from "../records/types.js";
import { readBenchCache, writeBenchCache } from "../runner/cache.js";
import { missingTools } from "../runner/needs.js";
import type { Measurement, Verdict } from "../runner/evidence.js";
import { adapters, runGuardrails } from "../runner/run.js";

const RUNS = 3;

const FIXED_RUNS = 9;

export const RANK: Verdict[] = ["fixed-input", "constant", "sublinear", "linear", "superlinear"];

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

export const slope = (points: [number, number][], f: number): number => {
  const xs = points.map(([n]) => Math.log(n));
  const ys = points.map(([, ms]) => Math.log(Math.max(ms - f, 0.001)));
  const mx = mean(xs);
  const my = mean(ys);
  return xs.reduce((n, x, i) => n + (x - mx) * ((ys[i] as number) - my), 0) / xs.reduce((n, x) => n + (x - mx) ** 2, 0);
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

export const prefixOf = (g: Guardrail): string => g.implementation.slice(0, g.implementation.indexOf(":"));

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

const measure = (project: RecordSet, s: Subject, cfg: BenchSettings, rerun: BenchCommand, signal?: AbortSignal): Promise<Measurement> => {
  const adapter = prefixOf(s.g);
  const admission = rerun === "warden compile";
  const run = async (root: string, commit?: string): Promise<Measurement> => {
    const set = exampleSet(project);
    const systemOne = s.g.implementation === "system-one:noul";
    const fixedInput = systemOne || s.g.benchmark === "fixed-input";
    const ctx = {
      root,
      generatedDir: join(root, ".warden/generated"),
      base: commit,
      unbudgeted: !fixedInput,
      ...(admission && { omitTscProgramSize: true, eslintBenchmarkScope: {} }),
      signal,
    };
    await writeTree(root, (adapters.get(adapter) as Adapter).emit([s.g], set));
    const files: string[] = [];
    const folders: string[] = [];
    let copies = 0;
    const timed = async (n: number, count: number): Promise<number[]> => {
      signal?.throwIfAborted();
      const tree: Record<string, string> = {};
      for (; copies < n; copies++) {
        if (s.g.unitExample !== undefined) folders.push(copies === 0 ? "" : `${s.prefix}bench-${copies}`);
        for (const c of copyOf(s.g, s.prefix, copies)) {
          tree[c.path] = c.content;
          files.push(c.path);
        }
      }
      await writeTree(root, tree);
      const scenario = withExampleUnits(set, s.g, folders);
      const times: number[] = [];
      for (let i = 0; i < count; i++) {
        signal?.throwIfAborted();
        const results = await runGuardrails(scenario, [s.g], files, ctx);
        signal?.throwIfAborted();
        const bad = results.find((r) => r.status !== "pass");
        if (bad?.status === "killed" && bad.recovery !== undefined) {
          throw new RecordError(s.pack.file, `/guardrails/${s.g.id}/budgetMs`, `Guardrail ${s.g.id} exceeded its ${s.g.budgetMs} ms budget. ${bad.recovery}`);
        }
        if (bad !== undefined) {
          throw new RecordError(
            s.pack.file,
            `/guardrails/${s.g.id}/mustPass`,
            `Guardrail ${s.g.id} failed on a copy of its mustPass example at ${bad.violations[0]?.file || files[0]}. Next action: change the mustPass example of Guardrail ${s.g.id} in ${s.pack.file} so every copy of it passes, then run ${rerun}.`,
          );
        }
        const own = results.find((r) => r.guardrail === s.g.id);
        if (own === undefined) throw new Error(`no result for guardrail ${s.g.id}`);
        if (own.overBudget === true || (systemOne && (own.judgment?.liveMs ?? 0) > s.g.budgetMs)) {
          throw new RecordError(s.pack.file, `/guardrails/${s.g.id}/budgetMs`, `Guardrail ${s.g.id} exceeded its ${s.g.budgetMs} ms budget. Next action: make the mustPass example finish within budget, then run ${rerun}.`);
        }
        if (systemOne && own.judgment === undefined) throw new Error(`no model timing for guardrail ${s.g.id}`);
        times.push(own.judgment?.liveMs ?? s.time(own));
      }
      return times;
    };
    if (fixedInput) {
      const f = Math.min(...await timed(1, systemOne ? 1 : RUNS));
      return { verdict: "fixed-input", points: [[1, f]], f, ...(systemOne ? { timing: "live-model" as const } : {}) };
    }
    const seen = new Map<number, number[]>();
    const at = async (n: number): Promise<number> => {
      if (!seen.has(n)) seen.set(n, await timed(n, RUNS));
      return Math.min(...(seen.get(n) as number[]));
    };
    const sampled = async (n: number, reps: number): Promise<number> => {
      const kept = seen.get(n) ?? [];
      const all = [...kept, ...(await timed(n, RUNS * reps - kept.length))];
      return Math.min(...Array.from({ length: RUNS }, (_, i) => mean(all.slice(i * reps, (i + 1) * reps))));
    };
    const sizes = async (base: number): Promise<[number, number][]> => {
      const points: [number, number][] = [];
      for (const m of [1, 2, 4, 8]) points.push([base * m, await at(base * m)]);
      return points;
    };
    const f = Math.min(...(await timed(1, FIXED_RUNS)));
    let base = cfg.baseFiles;
    while ((await at(base)) - f < cfg.minMarginalMs) {
      if (base * 16 > cfg.maxFiles) return { verdict: "constant", points: await sizes(cfg.baseFiles), f };
      base *= 2;
    }
    const points: [number, number][] = [];
    for (const m of [1, 2, 4, 8]) points.push([base * m, await sampled(base * m, Math.max(1, 4 / m))]);
    if ((points[3] as [number, number])[1] - f < cfg.constantMs) return { verdict: "constant", points, f };
    const k = slope(points, f);
    return { verdict: k > cfg.linearMax ? "superlinear" : k < cfg.sublinearMax ? "sublinear" : "linear", k, points, f };
  };
  return admission && (adapter === "eslint" || adapter === "tsc") ? withExampleScaffold(run) : withExampleProject(run);
};

export const benchSubject = async (set: RecordSet, s: Subject, cfg: BenchSettings, rerun: BenchCommand, signal?: AbortSignal): Promise<Measurement & { previous?: Measurement }> => {
  refuseUnmatched(s, rerun);
  const first = await measure(set, s, cfg, rerun, signal);
  if (first.verdict !== "superlinear") return first;
  return { ...(await measure(set, s, cfg, rerun, signal)), previous: first };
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

export const pointsText = (m: Measurement): string => `${m.points.map(([n, ms]) => `${n} files ${r1(ms)}ms`).join(", ")}; fixed ${r1(m.f)}ms`;

export async function benchKey(s: Subject, warden: string, cfg: BenchSettings): Promise<string> {
  const dir = s.g.packDir;
  const files = dir === undefined ? [] : (await packFiles(dirname(dir), basename(dir))).sort();
  const code = await Promise.all(files.map(async (f) => [f, sha256(await readFile(join(dirname(dir as string), f)))]));
  const mode = s.g.benchmark === undefined ? [] : [s.g.benchmark];
  return sha256(canonicalJson(["bench", s.g.id, s.g.version, s.g.implementation, s.g.options ?? null, warden, cfg, s.groups, code, ...mode]));
}

export async function admit(set: RecordSet, warden: string, admitted: (pack: Pack) => boolean = () => false): Promise<{ findings: Finding[]; notices: string[] }> {
  const cfg = benchSettings(set.config);
  const gs = set.packs.filter((p) => !admitted(p)).flatMap((p) => p.practices.flatMap((x) => x.guardrails.filter((g) => g.kind !== "instruction" && missingTools(g).length === 0)));
  const findings: Finding[] = [];
  const notices: string[] = [];
  for (const s of subjectsOf(set, gs)) {
    const key = await benchKey(s, warden, cfg);
    let m = readBenchCache(key);
    try {
      m ??= await benchSubject(set, s, cfg, "warden compile");
    } catch (cause) {
      if (!(cause instanceof RecordError)) throw cause;
      findings.push({ code: "bench-failed", record: s.g.id, message: cause.message });
      continue;
    }
    if (m.verdict === "superlinear") {
      notices.push(`Guardrail ${s.g.id} is superlinear in files (k=${(m.k as number).toFixed(2)}, measured twice); points: ${pointsText(m)}. Next action: run warden bench --rule ${s.g.id} on an idle machine, and make ${s.g.id} linear in files if it agrees.`);
    }
    writeBenchCache(key, m);
  }
  return { findings, notices };
}
