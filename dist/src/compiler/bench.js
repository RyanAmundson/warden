import { mkdir, writeFile } from "../io/sinks/files.js";
import { readBytes } from "../io/sources/async-files.js";
import { snapshot } from "../io/bridges/snapshot.js";
import { firstValueFrom } from "rxjs";
import { basename, dirname, join } from "node:path";
import { mean, scored, slope, slopeByWork } from "./bench-score.js";
import { examplePrefix, withExampleProject, withExampleScaffold, withExampleUnits } from "./examples.js";
import { canonicalJson, packFiles, sha256 } from "./lock.js";
import { RecordError, exampleSet } from "../records/load.js";
import { enabledOn, pathGroups } from "../records/paths.js";
import { benchSettings } from "../records/types.js";
import { readBenchCache, writeBenchCache } from "../runner/cache.js";
import { missingTools } from "../runner/needs.js";
import { adapters, prefixOf, runGuardrails } from "../runner/run.js";
import { monotonicTime } from "../runner/sources/clock.js";
const RUNS = 3;
const FIXED_RUNS = 9;
const COMMAND_ROUNDS = 20;
const CLEAR_ROUNDS = 8;
const COMMAND_MS = 120_000;
const COMMAND_WORK_MS = 1000;
const MULTIPLES = [1, 2, 4, 8];
const LARGEST = Math.max(...MULTIPLES);
export const RANK = ["fixed-input", "constant", "sublinear", "linear", "superlinear"];
const copyOf = (g, prefix, i) => typeof g.mustPass === "string"
    ? [{ path: `${prefix}warden-example-${i}.ts`, original: `${prefix}warden-example.ts`, content: g.mustPass }]
    : Object.entries(g.mustPass ?? {}).map(([path, content]) => ({ path: i === 0 ? path : `${prefix}bench-${i}/${path}`, original: path, content }));
const refuseUnmatched = (s, rerun) => {
    if (prefixOf(s.g) === "cmd" || s.g.scope === "project")
        return;
    const lost = copyOf(s.g, s.prefix, 1).find((c) => enabledOn(c.original, s.groups) && !enabledOn(c.path, s.groups));
    if (lost === undefined)
        return;
    throw new RecordError(s.pack.file, `/guardrails/${s.g.id}/mustPass`, `Guardrail ${s.g.id} would not run on ${lost.path}, a copy of its mustPass example, because it is outside ${s.groups.map((g) => g.join(" & ")).join(", ")}. Next action: change the paths of Practice ${s.practice} in ${s.pack.file} so they also match files in a subfolder, or make the mustPass example of Guardrail ${s.g.id} a single file, then run ${rerun}.`);
};
const WRITE_BATCH = 64;
const writeTree = async (root, tree) => {
    const entries = Object.entries(tree).map(([file, content]) => ({ path: join(root, file), content }));
    const directories = [...new Set(entries.map(({ path }) => dirname(path)))];
    for (let i = 0; i < directories.length; i += WRITE_BATCH) {
        await Promise.all(directories.slice(i, i + WRITE_BATCH).map((dir) => mkdir(dir, { recursive: true })));
    }
    for (let i = 0; i < entries.length; i += WRITE_BATCH) {
        await Promise.all(entries.slice(i, i + WRITE_BATCH).map(({ path, content }) => writeFile(path, content)));
    }
};
const contextOf = (q, root, commit, fixedInput) => ({
    root,
    generatedDir: join(root, ".warden/generated"),
    ...(commit === undefined ? {} : { base: commit }),
    unbudgeted: !fixedInput,
    ...(q.rerun === "warden compile" ? { omitTscProgramSize: true, eslintBenchmarkScope: {} } : {}),
    ...(q.signal === undefined ? {} : { signal: q.signal }),
});
const growTo = async (b, n) => {
    const { s } = b;
    const tree = {};
    for (; b.copies < n; b.copies++) {
        if (s.g.unitExample !== undefined)
            b.folders.push(b.copies === 0 ? "" : `${s.prefix}bench-${b.copies}`);
        for (const c of copyOf(s.g, s.prefix, b.copies)) {
            tree[c.path] = c.content;
            b.files.push(c.path);
        }
    }
    await writeTree(b.root, tree);
};
const refuseFailed = (b, bad) => {
    const { s } = b;
    if (bad?.status === "killed" && bad.recovery !== undefined) {
        throw new RecordError(s.pack.file, `/guardrails/${s.g.id}/budgetMs`, `Guardrail ${s.g.id} exceeded its ${s.g.budgetMs} ms budget. ${bad.recovery}`);
    }
    if (bad !== undefined) {
        throw new RecordError(s.pack.file, `/guardrails/${s.g.id}/mustPass`, `Guardrail ${s.g.id} failed on a copy of its mustPass example at ${bad.violations[0]?.file || b.files[0]}. Next action: change the mustPass example of Guardrail ${s.g.id} in ${s.pack.file} so every copy of it passes, then run ${b.rerun}.`);
    }
};
const refuseSlow = (b, own) => {
    const { s } = b;
    if (own.overBudget === true || (b.systemOne && (own.judgment?.liveMs ?? 0) > s.g.budgetMs)) {
        throw new RecordError(s.pack.file, `/guardrails/${s.g.id}/budgetMs`, `Guardrail ${s.g.id} exceeded its ${s.g.budgetMs} ms budget. Next action: make the mustPass example finish within budget, then run ${b.rerun}.`);
    }
};
const liveTime = (b, own) => {
    if (b.systemOne && own.judgment === undefined)
        throw new Error(`no model timing for guardrail ${b.s.g.id}`);
    return own.judgment?.liveMs ?? b.s.time(own);
};
const timed = async (b, n, count) => {
    b.signal?.throwIfAborted();
    await growTo(b, n);
    const scenario = withExampleUnits(b.set, b.s.g, b.folders);
    const times = [];
    for (let i = 0; i < count; i++) {
        b.signal?.throwIfAborted();
        const results = await runGuardrails(scenario, [b.s.g], b.files, b.s.g.exampleToolCommands ? { ...b.ctx, toolCommands: b.s.g.exampleToolCommands } : b.ctx);
        b.signal?.throwIfAborted();
        refuseFailed(b, results.find((r) => r.status !== "pass"));
        const own = results.find((r) => r.guardrail === b.s.g.id);
        if (own === undefined)
            throw new Error(`no result for guardrail ${b.s.g.id}`);
        refuseSlow(b, own);
        times.push(liveTime(b, own));
    }
    return times;
};
const at = async (b, n) => {
    if (!b.seen.has(n))
        b.seen.set(n, await timed(b, n, RUNS));
    return Math.min(...(b.seen.get(n) ?? []));
};
const sampled = async (b, n, reps) => {
    const kept = b.seen.get(n) ?? [];
    const all = [...kept, ...(await timed(b, n, RUNS * reps - kept.length))];
    return Math.min(...Array.from({ length: RUNS }, (_, i) => mean(all.slice(i * reps, (i + 1) * reps))));
};
const sizes = async (b, base) => {
    const points = [];
    for (const m of MULTIPLES)
        points.push([base * m, await at(b, base * m)]);
    return points;
};
const fixedMeasurement = async (b) => {
    const f = Math.min(...(await timed(b, 1, b.systemOne ? 1 : RUNS)));
    return { verdict: "fixed-input", points: [[1, f]], f, ...(b.systemOne ? { timing: "live-model" } : {}) };
};
const scalingMeasurement = async (b) => {
    const { cfg } = b;
    const f = Math.min(...(await timed(b, 1, FIXED_RUNS)));
    let base = cfg.baseFiles;
    while ((await at(b, base)) - f < cfg.minMarginalMs) {
        if (base * 16 > cfg.maxFiles)
            return { verdict: "constant", points: await sizes(b, cfg.baseFiles), f };
        base *= 2;
    }
    const points = [];
    for (const m of MULTIPLES)
        points.push([base * m, await sampled(b, base * m, Math.max(1, 4 / m))]);
    const largest = points[3];
    if (largest !== undefined && largest[1] - f < cfg.constantMs)
        return { verdict: "constant", points, f };
    return scored(cfg, points, f, slope(points, f));
};
const leastWork = (cfg) => Math.max(LARGEST * cfg.minMarginalMs, cfg.constantMs);
const shortest = async (b, n, count) => Math.min(...(await timed(b, n, count)));
const commandVerdict = (cfg, one, sizes) => {
    const f = one.ms;
    const points = sizes.map(({ n, ms }) => [n, ms]);
    if ((sizes.at(-1)?.ms ?? 0) - f < leastWork(cfg))
        return { verdict: "constant", points, f };
    return scored(cfg, points, f, slopeByWork(points, f));
};
const isClear = (cfg, one, sizes) => (commandVerdict(cfg, one, sizes).k ?? 0) < Math.min(1, cfg.linearMax);
const inTurns = async (cfg, one, sizes, start) => {
    for (let round = 0; round < COMMAND_ROUNDS; round++) {
        if (round >= RUNS && snapshot(monotonicTime()) - start >= COMMAND_MS)
            return;
        if (round >= CLEAR_ROUNDS && isClear(cfg, one, sizes))
            return;
        for (const size of [one, ...sizes])
            size.ms = Math.min(size.ms, await shortest(size.b, size.n, 1));
    }
};
const isFixedInput = ({ g }) => g.implementation === "system-one:noul" || g.benchmark === "fixed-input";
const takesTurns = (s) => prefixOf(s.g) === "cmd" && !isFixedInput(s);
const newRun = async (q, root, commit) => {
    const { project, s } = q;
    const set = exampleSet(project);
    const adapter = adapters.get(prefixOf(s.g));
    if (adapter === undefined)
        throw new Error(`Adapter ${prefixOf(s.g)} is not registered`);
    await writeTree(root, adapter.emit([s.g], set));
    return { set, s, cfg: q.cfg, rerun: q.rerun, systemOne: s.g.implementation === "system-one:noul", signal: q.signal, root, files: [], folders: [], copies: 0, seen: new Map(), ctx: contextOf(q, root, commit, isFixedInput(s)) };
};
const withProjects = (q, count, fn, made = []) => made.length === count ? fn(made) : withExampleProject(async (root, commit) => withProjects(q, count, fn, [...made, await newRun(q, root, commit)]));
const canDouble = (cfg, base) => base * 2 * LARGEST <= cfg.maxFiles;
const enoughWork = (cfg) => Math.max(COMMAND_WORK_MS, leastWork(cfg));
const grown = async (cfg, one, b, base) => {
    const n = base * LARGEST;
    const ms = await shortest(b, n, RUNS);
    const enough = base > 1 && ms - one.ms >= enoughWork(cfg);
    return enough || !canDouble(cfg, base) ? { base, largest: { b, n, ms } } : grown(cfg, one, b, base * 2);
};
const measureCommand = (q) => withProjects(q, 2, async ([first, last]) => {
    if (first === undefined || last === undefined)
        throw new Error("a command benchmark needs its example projects");
    const { cfg } = q;
    const start = snapshot(monotonicTime());
    const one = { b: first, n: 1, ms: await shortest(first, 1, RUNS) };
    const warm = await grown(cfg, one, last, cfg.baseFiles);
    if (warm.base === 1 || warm.largest.ms < leastWork(cfg))
        return { verdict: "constant", points: [[warm.largest.n, warm.largest.ms]], f: one.ms };
    const smaller = MULTIPLES.slice(0, -1);
    return withProjects(q, smaller.length, async (runs) => {
        const from = async ({ base, largest }) => {
            const sizes = [...runs.map((b, i) => ({ b, n: base * (smaller[i] ?? 1), ms: Infinity })), largest];
            await inTurns(cfg, one, sizes, start);
            const slowedWarmUp = largest.ms - one.ms < enoughWork(cfg) / 2;
            return slowedWarmUp && canDouble(cfg, base) ? from(await grown(cfg, one, last, base * 2)) : commandVerdict(cfg, one, sizes);
        };
        return from(warm);
    });
});
const measure = (q) => {
    const prefix = prefixOf(q.s.g);
    if (takesTurns(q.s))
        return measureCommand(q);
    const run = async (root, commit) => {
        const b = await newRun(q, root, commit);
        return isFixedInput(q.s) ? fixedMeasurement(b) : scalingMeasurement(b);
    };
    return q.rerun === "warden compile" && (prefix === "eslint" || prefix === "tsc") ? withExampleScaffold(run) : withExampleProject(run);
};
export const benchSubject = async (set, s, cfg, { rerun, signal }) => {
    refuseUnmatched(s, rerun);
    const q = { project: set, s, cfg, rerun, signal };
    const first = await measure(q);
    if (first.verdict !== "superlinear")
        return first;
    return { ...(await measure(q)), previous: first };
};
export const subjectsOf = (set, gs) => set.packs.flatMap((pack) => pack.practices.flatMap((x) => {
    const groups = pathGroups(x.paths, set.config.packs.find((p) => p.id === pack.id)?.paths ?? []);
    const prefix = examplePrefix(groups[0]);
    return x.guardrails.filter((g) => gs.includes(g)).map((g) => ({ id: g.id, g, pack, practice: x.id, prefix: g.scope === "project" ? "" : prefix, groups: g.scope === "project" ? [] : groups, time: (r) => r.ruleMs ?? r.ms }));
}));
const r1 = (n) => Math.round(n * 10) / 10;
export const pointsText = (m) => `${m.points.map(([n, ms]) => `${n} files ${r1(ms)}ms`).join(", ")}; fixed ${r1(m.f)}ms`;
const packCode = async (dir) => {
    if (dir === undefined)
        return [];
    const base = dirname(dir);
    const files = (await packFiles(base, basename(dir))).sort();
    return Promise.all(files.map(async (f) => [f, sha256(await firstValueFrom(readBytes(join(base, f))))]));
};
export async function benchKey(s, warden, cfg) {
    const code = await packCode(s.g.packDir);
    const mode = s.g.benchmark === undefined ? [] : [s.g.benchmark];
    return sha256(canonicalJson([takesTurns(s) ? "bench-rounds" : "bench", s.g.id, s.g.version, s.g.implementation, s.g.options ?? null, warden, cfg, s.groups, code, ...mode]));
}
const slopeOf = (id, m) => {
    if (m.k === undefined)
        throw new Error(`the benchmark measurement of Guardrail ${id} has no slope`);
    return m.k;
};
export async function admit(set, warden, admitted = () => false) {
    const cfg = benchSettings(set.config);
    const gs = set.packs.filter((p) => !admitted(p)).flatMap((p) => p.practices.flatMap((x) => x.guardrails.filter((g) => g.kind !== "instruction" && missingTools(g).length === 0)));
    const findings = [];
    const notices = [];
    for (const s of subjectsOf(set, gs)) {
        const key = await benchKey(s, warden, cfg);
        let m = readBenchCache(key);
        try {
            m ??= await benchSubject(set, s, cfg, { rerun: "warden compile" });
        }
        catch (cause) {
            if (!(cause instanceof RecordError))
                throw cause;
            findings.push({ code: "bench-failed", record: s.g.id, message: cause.message });
            continue;
        }
        if (m.verdict === "superlinear") {
            notices.push(`Guardrail ${s.g.id} is superlinear in files (k=${slopeOf(s.g.id, m).toFixed(2)}, measured twice); points: ${pointsText(m)}. Next action: run warden bench --rule ${s.g.id} on an idle machine, and make ${s.g.id} linear in files if it agrees.`);
        }
        writeBenchCache(key, m);
    }
    return { findings, notices };
}
