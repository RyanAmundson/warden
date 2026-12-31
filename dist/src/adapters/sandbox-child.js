var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { sandboxReplies } from "./sinks/sandbox-replies.js";
import { targetPlugin } from "./eslint-target.js";
import { sandboxTransport } from "./sources/sandbox-transport.js";
import { cpuShareSince, monotonicTime, threadCpuTime, workTime } from "../runner/sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const { markdownAnchors, markdownLinks, markdownListLabels, markdownProse, markdownSections } = await import(__rewriteRelativeImportExtension(new URL(`./sandbox-markdown${extname(fileURLToPath(import.meta.url))}`, import.meta.url).href));
const { nextLine } = readSnapshot(sandboxTransport());
const send = sandboxReplies();
const { parse } = JSON;
process.stdout.write = (chunk) => process.stderr.write(chunk);
const require = createRequire(import.meta.url);
const causeOf = (cause) => (cause instanceof Error ? cause.message : String(cause)).trim().replace(/\s*\n\s*/g, " ").replace(/\.$/, "");
const failed = (failure) => Object.assign(new Error(failure.message), { failure });
const fail = (e, what, action = `fix ${e.name} in ${e.file}`) => {
    throw failed({ file: e.packFile, pointer: e.pointer, message: `Guardrail ${e.guardrail}: ${what}. Next action: ${action}, then run warden compile.` });
};
const isRecord = (value) => typeof value === "object" && value !== null;
const load = async (e) => {
    let shipped;
    try {
        shipped = (await import(__rewriteRelativeImportExtension(pathToFileURL(e.real).href))).default ?? {};
    }
    catch (cause) {
        fail(e, `${e.file} does not load: ${causeOf(cause)}`, `fix ${e.file}`);
    }
    if (!isRecord(shipped) || !Object.hasOwn(shipped, e.name))
        fail(e, `${e.file} exports no ${e.name}`, `add ${e.name} to the default export of ${e.file}`);
    return Reflect.get(shipped, e.name);
};
const isSpan = (line, endLine) => (line === undefined && endLine === undefined) ||
    (typeof line === "number" && Number.isInteger(line) && (endLine === undefined || (typeof endLine === "number" && Number.isInteger(endLine) && endLine >= line)));
const isFinding = (f) => {
    if (!isRecord(f))
        return false;
    const { file, message, line, endLine, doThis } = f;
    return typeof file === "string" && typeof message === "string" && isSpan(line, endLine) && (doThis === undefined || typeof doThis === "string");
};
let treeScope;
let treeCache = new Map();
const tree = async ({ entry, input, scope, cpuTime }, reply) => {
    const check = await load(entry);
    if (typeof check !== "function")
        fail(entry, `${entry.implementation} in ${entry.file} is not a function`);
    const ask = (kind, file) => {
        reply({ [kind]: file });
        const parsed = parse(nextLine() ?? "{}");
        return isRecord(parsed) ? parsed : {};
    };
    const read = (file) => {
        const { text, error } = ask("read", file);
        if (typeof text !== "string")
            throw new Error(String(error ?? `no text for ${file}`));
        return text;
    };
    const loadModule = (file) => {
        const answer = ask("load", file);
        if (answer.error !== undefined || !Object.hasOwn(answer, "value"))
            throw new Error(String(answer.error ?? `no value for ${file}`));
        return answer.value;
    };
    const start = readSnapshot(workTime(cpuTime));
    let found;
    let problem;
    let noTarget;
    const notApplicable = (reason) => { noTarget = reason; };
    const validation = [];
    const recordValidation = (result) => { validation.push(result); };
    const incomplete = (reason) => { problem ??= reason; };
    try {
        const { loads, ...fields } = input;
        if (scope !== treeScope) {
            treeScope = scope;
            treeCache = new Map();
        }
        const given = { ...fields, cache: treeCache, incomplete, notApplicable, recordValidation, read, ...(loads === true ? { load: loadModule } : {}), markdownSections, markdownListLabels, markdownLinks, markdownAnchors, markdownProse, ...(input.imports === undefined ? {} : { imports: new Map(input.imports) }) };
        Object.defineProperty(given, "ts", { get: () => require("typescript"), enumerable: true });
        found = check(given);
    }
    catch (cause) {
        fail(entry, `${entry.implementation} in ${entry.file} threw: ${causeOf(cause)}`);
    }
    const ms = readSnapshot(workTime(cpuTime)) - start;
    if (!Array.isArray(found) || !found.every(isFinding)) {
        fail(entry, `${entry.implementation} in ${entry.file} returned ${Array.isArray(found) ? "a list with an item" : typeof found} that is not a finding of the form { file, message, line?, endLine?, doThis? }`);
    }
    return { found, ms, problem, noTarget, validation };
};
const isRule = (value) => isRecord(value) && typeof value.create === "function";
const pluginsOf = async (entries, active) => {
    const plugins = {};
    for (const e of entries) {
        const rule = await load(e);
        if (!isRule(rule))
            fail(e, `${e.implementation} in ${e.file} is not an ESLint rule`);
        (plugins[e.namespace] ??= { meta: { name: e.namespace }, rules: {} }).rules[e.name] = {
            ...rule,
            create(context) {
                const listeners = rule.create(context);
                if (Object.keys(listeners).length)
                    active.add(`${e.namespace}/${e.name}`);
                return listeners;
            },
        };
    }
    return plugins;
};
const blamedRule = (cause) => {
    const said = /Rule: "([^"]+)"|loading rule '([^']+)'/.exec(cause instanceof Error ? cause.message : "");
    return said?.[1] ?? said?.[2];
};
const lint = async ({ root, entries, config, texts }) => {
    const [{ Linter }, { default: tseslint }] = await Promise.all([import("eslint"), import("typescript-eslint")]);
    const espree = createRequire(require.resolve("eslint/package.json"))("espree");
    const workflowParser = {
        parse(source, options) {
            return espree.parse(source, { ...options, ecmaFeatures: { ...options.ecmaFeatures, globalReturn: true } });
        },
    };
    const begun = readSnapshot(threadCpuTime());
    const active = new Set();
    const plugins = await pluginsOf(entries, active);
    const linter = new Linter({ cwd: root });
    const configs = [
        { plugins: { ...plugins, ...targetPlugin(config) } },
        { files: ["**/*.{ts,tsx,mts,cts}"], languageOptions: { parser: tseslint.parser } },
        { files: [".claude/workflows/**/*.mjs"], languageOptions: { parser: workflowParser } },
        { linterOptions: { noInlineConfig: true } },
        { ignores: ["!**/node_modules/"] },
        ...config,
    ];
    const results = [];
    for (const [file, text] of Object.entries(texts)) {
        active.clear();
        const filePath = join(root, file);
        const options = { filename: filePath, fix: false, stats: true, allowInlineConfig: false };
        let messages = [];
        const at = { wall: readSnapshot(monotonicTime()), cpu: readSnapshot(threadCpuTime()) };
        try {
            messages = linter.verifyAndFix(text, configs, options).messages;
        }
        catch (cause) {
            const e = entries.find((x) => `${x.namespace}/${x.name}` === blamedRule(cause));
            if (e === undefined)
                throw cause;
            fail(e, `${e.implementation} in ${e.file} threw while linting ${file}: ${causeOf(cause)}`);
        }
        const cpuShare = readSnapshot(cpuShareSince(at));
        if (messages.some((m) => m.ruleId === null && m.fatal !== true && m.message.startsWith("No matching configuration found")))
            continue;
        results.push({ filePath, messages, cpuShare, activeRules: [...active], source: messages.length > 0 ? text : undefined, stats: { times: linter.getTimes() } });
    }
    return { results, cpuMs: readSnapshot(threadCpuTime()) - begun };
};
const isMessage = (value) => isRecord(value) && typeof value.tag === "string" && isRecord(value.job) && (value.job.kind === "tree" || value.job.kind === "eslint");
for (let line = nextLine(); line !== undefined; line = nextLine()) {
    const message = parse(line);
    if (!isMessage(message))
        throw new Error("Warden's sandbox received a job it cannot read. Next action: rerun the same warden command.");
    const reply = (value) => send(message.tag, value);
    try {
        reply({ done: await (message.job.kind === "tree" ? tree(message.job, reply) : lint(message.job)) });
    }
    catch (cause) {
        const failure = isRecord(cause) ? cause.failure : undefined;
        reply(failure === undefined ? { crash: `${cause instanceof Error ? cause.name : "Error"}: ${causeOf(cause)}` } : { failure });
    }
}
