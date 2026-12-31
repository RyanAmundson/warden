import { cpuShareSince, monotonicTime, threadCpuTime, workTime } from "../runner/sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileText } from "../io/sources/file-contents.js";
import { readFileText } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { sha256 } from "../compiler/lock.js";
import { RecordError } from "../records/load.js";
import { pathGroups } from "../records/paths.js";
import { BOM, NO_COMMENTS, NO_SUPPRESSIONS, doThisFor, rewrite, shippedDoThis } from "./eslint-hints.js";
import { isProbe, probeId, targetPlugin } from "./eslint-target.js";
import { packEntry, targetOf } from "./pack-code.js";
import { inSandbox } from "./sandbox.js";
import { checkedTarget, PARSE_ERROR } from "./types.js";
const RULES_PATH = ".warden/generated/eslint.rules.json";
export const BATCH_FILES = 500;
const isPluginRule = (rule) => rule.includes("/");
const ruleId = (g) => (isPluginRule(targetOf(g)) ? targetOf(g) : `${g.id}/${targetOf(g)}`);
const ruleValue = (options) => options === undefined ? "error" : Array.isArray(options) ? ["error", ...options] : ["error", options];
const owner = (g, set) => {
    for (const pack of set.packs) {
        for (const practice of pack.practices) {
            if (!practice.guardrails.some((x) => x.id === g.id))
                continue;
            const entry = set.config.packs.find((p) => p.id === pack.id);
            const paths = pathGroups(practice.paths, entry ? entry.paths : []).map((grp) => (grp.length === 1 ? (grp[0] ?? "") : grp));
            return { practice, paths, file: pack.file, ...(entry?.settings === undefined ? {} : { settings: entry.settings }) };
        }
    }
    return { paths: [] };
};
const pluginValue = (g, practice, settings) => {
    if (practice === undefined)
        throw new Error(`guardrail ${g.id} uses a plugin rule but belongs to no practice`);
    const extra = typeof g.options === "object" && g.options !== null && !Array.isArray(g.options) ? g.options : {};
    return ["error", { practice: practice.id, statement: practice.statement, ...(settings === undefined ? {} : { settings }), ...extra }];
};
const emit = (gs, set) => {
    const users = new Map();
    for (const g of gs) {
        const other = users.get(ruleId(g));
        if (other !== undefined) {
            const file = owner(g, set).file ?? "";
            throw new RecordError(file, `/guardrails/${g.id}/implementation`, `ESLint rule ${ruleId(g)} is already the implementation of Guardrail ${other}, and a plugin rule carries one Practice. Next action: remove Guardrail ${g.id} from ${file}, then run warden compile.`);
        }
        users.set(ruleId(g), g.id);
        if (!isPluginRule(targetOf(g)) && (g.id === "warden" || set.packs.some((p) => p.id === g.id))) {
            const file = owner(g, set).file ?? "";
            throw new RecordError(file, `/guardrails/${g.id}/id`, `Guardrail id ${g.id} is also the ESLint namespace of a pack's rules. Next action: rename Guardrail ${g.id} in ${file}, then run warden compile.`);
        }
    }
    const entries = gs.map((g) => {
        const { practice, paths, settings } = owner(g, set);
        const value = isPluginRule(targetOf(g)) ? pluginValue(g, practice, settings) : ruleValue(g.options);
        return { files: paths, rules: { [ruleId(g)]: value } };
    });
    return { [RULES_PATH]: `${JSON.stringify({ entries }, null, 2)}\n` };
};
const shippedRule = (g) => isPluginRule(targetOf(g)) && !targetOf(g).startsWith("warden/");
const evidenceProcessor = (root) => {
    const inputShas = new Map();
    const cpuShares = new Map();
    let at = { wall: 0, cpu: 0 };
    const processor = {
        meta: { name: "warden-input-evidence" },
        supportsAutofix: true,
        preprocess(source, filename) {
            inputShas.set(relative(root, filename), sha256(source));
            at = { wall: readSnapshot(monotonicTime()), cpu: readSnapshot(threadCpuTime()) };
            return [source];
        },
        postprocess(messages, filename) {
            cpuShares.set(filename, readSnapshot(cpuShareSince(at)));
            return messages.flat();
        },
    };
    return { processor, inputShas, cpuShares };
};
const makeLinter = async (gs, entries, ctx) => {
    const [{ ESLint: Linting }, { default: tseslint }, { plugin }, { builtinRules }] = await Promise.all([import("eslint"), import("typescript-eslint"), import("../../eslint-plugin/index.js"), import("eslint/use-at-your-own-risk")]);
    const require = createRequire(import.meta.url);
    const espree = createRequire(require.resolve("eslint/package.json"))("espree");
    const workflowParser = {
        parse(source, options) {
            return espree.parse(source, { ...options, ecmaFeatures: { ...options.ecmaFeatures, globalReturn: true } });
        },
    };
    const plugins = { warden: plugin, ...targetPlugin(entries) };
    for (const g of gs) {
        const target = targetOf(g);
        if (isPluginRule(target))
            continue;
        const core = builtinRules.get(target);
        if (core === undefined) {
            const file = g.packDir === undefined ? "pack.yaml" : join(g.packDir, "pack.yaml");
            throw new RecordError(file, `/guardrails/${g.id}/implementation`, `ESLint has no core rule ${target}. Next action: set implementation of Guardrail ${g.id} to an ESLint core rule in ${file}, then run warden compile.`);
        }
        plugins[g.id] = { rules: { [target]: core } };
    }
    const { processor, inputShas, cpuShares } = evidenceProcessor(ctx.root);
    const eslint = new Linting({
        cwd: ctx.root,
        overrideConfigFile: true,
        overrideConfig: [
            { plugins },
            { files: ["**/*.{ts,tsx,mts,cts}"], languageOptions: { parser: tseslint.parser } },
            { files: [".claude/workflows/**/*.mjs"], languageOptions: { parser: workflowParser } },
            { linterOptions: { noInlineConfig: true } },
            { ignores: ["!**/node_modules/"] },
            ...entries,
            ...(ctx.captureLintSource === true || ctx.cpuTime === true ? [{ processor }] : []),
        ],
        allowInlineConfig: false,
        warnIgnored: false,
        stats: true,
    });
    return { eslint, inputShas, cpuShares };
};
const benchmarkLinters = new WeakMap();
const lintInProcess = async (gs, entries, files, ctx) => {
    const scope = ctx.captureLintSource === true ? undefined : ctx.eslintBenchmarkScope;
    const made = (scope === undefined ? undefined : benchmarkLinters.get(scope)) ?? await makeLinter(gs, entries, ctx);
    if (scope !== undefined)
        benchmarkLinters.set(scope, made);
    const { eslint, inputShas, cpuShares } = made;
    const results = [];
    let ms = 0;
    for (let i = 0; i < files.length; i += BATCH_FILES) {
        const start = readSnapshot(workTime(ctx.cpuTime));
        results.push(...(await eslint.lintFiles(files.slice(i, i + BATCH_FILES))));
        ms += readSnapshot(workTime(ctx.cpuTime)) - start;
    }
    return { results, ms, ...(ctx.cpuTime === true ? { cpuShares } : {}), ...(ctx.captureLintSource === true ? { inputShas } : {}) };
};
const lintInSandbox = async (gs, entries, files, ctx) => {
    const codes = await Promise.all(gs.map((g) => packEntry(g, "eslint")));
    const texts = Object.fromEntries(files.map((file) => [file, readSnapshot(fileText(join(ctx.root, file), "utf8"))]));
    const unread = (file) => {
        throw new Error(`pack ESLint rules read no files, but one asked for ${file}`);
    };
    const byPack = new Map();
    for (const c of codes)
        byPack.set(c.packDir, [...(byPack.get(c.packDir) ?? []), c]);
    const start = readSnapshot(workTime(ctx.cpuTime));
    let childMs = 0;
    const results = [];
    for (const pack of byPack.values()) {
        const first = pack[0];
        if (first === undefined)
            continue;
        const ids = new Set(pack.map((c) => `${c.namespace}/${c.name}`));
        const config = entries.filter((e) => Object.keys(e.rules ?? {}).filter((id) => !isProbe(id)).every((r) => ids.has(r)));
        const linted = await inSandbox(first, { kind: "eslint", root: ctx.root, entries: pack, config, texts }, unread, { signal: ctx.signal });
        results.push(...linted.results);
        childMs += linted.cpuMs;
    }
    const ms = readSnapshot(workTime(ctx.cpuTime)) - start + (ctx.cpuTime === true ? childMs : 0);
    const cpuShares = ctx.cpuTime === true ? new Map(results.map((r) => [r.filePath, r.cpuShare])) : undefined;
    const inputShas = ctx.captureLintSource === true ? new Map(Object.entries(texts).map(([file, source]) => [file, sha256(source)])) : undefined;
    return { results, ms, ...(cpuShares === undefined ? {} : { cpuShares }), ...(inputShas === undefined ? {} : { inputShas }) };
};
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isSeverity = (value) => value === "error" || value === "warn" || value === "off" || value === 0 || value === 1 || value === 2;
const isRuleValue = (value) => isSeverity(value) || (Array.isArray(value) && isSeverity(value[0]));
const isConfig = (value) => isRecord(value) && (value.rules === undefined || isRecord(value.rules)) && Object.values(value.rules ?? {}).every(isRuleValue);
const rulesOf = async (ctx) => {
    const parsed = JSON.parse(await firstValueFrom(readFileText(join(ctx.generatedDir, "eslint.rules.json"), "utf8")));
    const entries = isRecord(parsed) ? parsed.entries : undefined;
    if (!Array.isArray(entries) || !entries.every(isConfig))
        throw new RecordError(RULES_PATH, "", "is not a rule file Warden compiled. Next action: run warden compile.");
    return entries;
};
const entriesFor = (all, subset) => {
    const owned = new Set(subset.map(ruleId));
    return all.filter((e) => Object.keys(e.rules ?? {}).every((r) => owned.has(r))).map((entry) => {
        const probes = subset.flatMap((g) => g.target && Object.hasOwn(entry.rules ?? {}, ruleId(g))
            ? [[probeId(g.id), ["error", g.target.selector]]] : []);
        return { ...entry, rules: { ...entry.rules, ...Object.fromEntries(probes) } };
    });
};
const tallyOf = (gs, shipped) => ({
    targeted: new Set(gs.filter((g) => g.target).map(ruleId)),
    eligible: new Set(),
    namespaces: new Set(shipped.map((g) => targetOf(g).split("/", 1)[0] ?? "")),
    byRule: new Map(gs.map((g) => [ruleId(g), { guardrail: g.id, violations: [] }])),
    parseErrors: [],
    ruleMs: new Map(),
    judgedFiles: new Map(),
});
const shaOf = (result, inputShas, file) => result.messages.some((m) => m.fatal === true) ? undefined : inputShas?.get(file);
function eligibleFile(tally, result, id) {
    const bucket = tally.byRule.get(id);
    if (result.activeRules && !result.activeRules.includes(id))
        return false;
    if (!bucket || result.messages.some((m) => m.fatal))
        return false;
    return !tally.targeted.has(id) || result.messages.some((m) => m.ruleId === probeId(bucket.guardrail) || m.ruleId === id);
}
const judge = (tally, { result, cpuShare }, file, sha) => {
    for (const pass of result.stats?.times.passes ?? []) {
        for (const [id, t] of Object.entries(pass.rules ?? {})) {
            tally.ruleMs.set(id, (tally.ruleMs.get(id) ?? 0) + t.total * cpuShare);
            if (!eligibleFile(tally, result, id))
                continue;
            tally.eligible.add(id);
            if (sha === undefined)
                continue;
            const judged = tally.judgedFiles.get(id) ?? new Map();
            judged.set(file, sha);
            tally.judgedFiles.set(id, judged);
        }
    }
};
const rememberParseError = (parseErrors, file, m) => {
    const parsed = { guardrail: PARSE_ERROR, file, line: m.line, message: m.message };
    if (!parseErrors.some((p) => p.file === parsed.file && p.line === parsed.line))
        parseErrors.push(parsed);
};
const addViolation = (tally, lined, m) => {
    const id = m.ruleId ?? undefined;
    const bucket = id === undefined ? undefined : tally.byRule.get(id);
    if (id === undefined || bucket === undefined)
        throw new Error(`eslint reported ${id ?? "a fatal error"} in ${lined.result.filePath}: ${m.message}`);
    bucket.violations.push({
        guardrail: bucket.guardrail,
        file: lined.file,
        line: m.line,
        endLine: m.endLine ?? m.line,
        message: m.message,
        ...doThisFor(rewrite(lined.source, m, id) ?? shippedDoThis(tally.namespaces, id, m.message)),
    });
};
const collect = (tally, ctx, timed, inputShas) => {
    const { result } = timed;
    const file = relative(ctx.root, result.filePath);
    judge(tally, timed, file, shaOf(result, inputShas, file));
    if (result.messages.length > 0 && result.source === undefined)
        throw new Error(`eslint returned messages for ${result.filePath} without its source`);
    const lined = { result, file, source: (result.source ?? "").replace(BOM, "") };
    const suppressed = new Set(result.messages.filter((m) => m.ruleId === NO_SUPPRESSIONS).map((m) => `${m.line}:${m.column}`));
    for (const m of result.messages) {
        if (isProbe(m.ruleId))
            continue;
        if (m.ruleId === NO_COMMENTS && suppressed.has(`${m.line}:${m.column}`))
            continue;
        if (m.ruleId === null && m.fatal === true)
            rememberParseError(tally.parseErrors, file, m);
        else
            addViolation(tally, lined, m);
    }
};
const run = async (gs, files, ctx) => {
    const all = await rulesOf(ctx);
    const local = gs.filter((g) => !shippedRule(g));
    const shipped = gs.filter(shippedRule);
    const localRun = local.length === 0 ? undefined : await lintInProcess(local, entriesFor(all, local), files, ctx);
    const shippedRun = shipped.length === 0 ? undefined : await lintInSandbox(shipped, entriesFor(all, shipped), files, ctx);
    const runs = [localRun, shippedRun].filter((r) => r !== undefined);
    const results = runs.flatMap(({ results, inputShas, cpuShares }) => results.map((result) => ({ result, inputShas, cpuShare: cpuShares?.get(result.filePath) ?? 1 })));
    const ms = runs.reduce((sum, r) => sum + r.ms, 0);
    const tally = tallyOf(gs, shipped);
    for (const { inputShas, ...timed } of results)
        collect(tally, ctx, timed, inputShas);
    const shared = { id: "eslint", guardrails: gs.length, members: gs.map((g) => g.id) };
    const out = gs.map((g) => {
        const id = ruleId(g);
        const violations = tally.byRule.get(id)?.violations ?? [];
        const judged = tally.judgedFiles.get(id);
        const inputShas = (shippedRule(g) ? shippedRun : localRun)?.inputShas;
        const verdict = checkedTarget(violations, tally.eligible.has(id), g.target?.description ?? "No parsed file matched the rule scope.");
        return { guardrail: g.id, ...verdict, violations, ms, shared, ruleMs: tally.ruleMs.get(id) ?? 0, ...(inputShas === undefined ? {} : { inputShas }), ...(judged === undefined ? {} : { judgedFiles: judged }) };
    });
    return tally.parseErrors.length > 0 ? [...out, { guardrail: PARSE_ERROR, status: "fail", violations: tally.parseErrors, ms, shared }] : out;
};
export const eslintAdapter = { id: "eslint", emit, run };
