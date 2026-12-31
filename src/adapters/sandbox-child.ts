import { sandboxReplies } from "./sinks/sandbox-replies.ts";
import { targetPlugin } from "./eslint-target.ts";
import { sandboxTransport } from "./sources/sandbox-transport.ts";
import { cpuShareSince, monotonicTime, threadCpuTime, workTime } from "../runner/sources/clock.ts";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.ts";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Linter as ESLintTypes, Rule } from "eslint";

const { markdownAnchors, markdownLinks, markdownListLabels, markdownProse, markdownSections }: typeof import("./sandbox-markdown.js") =
  await import(new URL(`./sandbox-markdown${extname(fileURLToPath(import.meta.url))}`, import.meta.url).href);

interface Entry {
  file: string;
  real: string;
  name: string;
  namespace: string;
  guardrail: string;
  implementation: string;
  packFile: string;
  pointer: string;
}

interface TreeJob {
  scope: string;
  kind: "tree";
  cpuTime?: boolean;
  entry: Entry;
  input: Record<string, unknown> & { imports?: [string, unknown][]; loads?: boolean };
}

interface LintJob {
  kind: "eslint";
  root: string;
  entries: Entry[];
  config: ESLintTypes.Config[];
  texts: Record<string, string>;
}

interface Failure {
  file: string;
  pointer: string;
  message: string;
}

interface Message {
  tag: string;
  job: TreeJob | LintJob;
}

const { nextLine } = readSnapshot(sandboxTransport());
const send = sandboxReplies();
const { parse } = JSON;
process.stdout.write = (chunk) => process.stderr.write(chunk);

const require = createRequire(import.meta.url);

const causeOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause)).trim().replace(/\s*\n\s*/g, " ").replace(/\.$/, "");

const failed = (failure: Failure): Error => Object.assign(new Error(failure.message), { failure });

const fail: (e: Entry, what: string, action?: string) => never = (e, what, action = `fix ${e.name} in ${e.file}`): never => {
  throw failed({ file: e.packFile, pointer: e.pointer, message: `Guardrail ${e.guardrail}: ${what}. Next action: ${action}, then run warden compile.` });
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const load = async (e: Entry): Promise<unknown> => {
  let shipped: unknown;
  try {
    shipped = (await import(pathToFileURL(e.real).href)).default ?? {};
  } catch (cause) {
    fail(e, `${e.file} does not load: ${causeOf(cause)}`, `fix ${e.file}`);
  }
  if (!isRecord(shipped) || !Object.hasOwn(shipped, e.name)) fail(e, `${e.file} exports no ${e.name}`, `add ${e.name} to the default export of ${e.file}`);
  return Reflect.get(shipped, e.name);
};

const isSpan = (line: unknown, endLine: unknown): boolean =>
  (line === undefined && endLine === undefined) ||
  (typeof line === "number" && Number.isInteger(line) && (endLine === undefined || (typeof endLine === "number" && Number.isInteger(endLine) && endLine >= line)));

const isFinding = (f: unknown): boolean => {
  if (!isRecord(f)) return false;
  const { file, message, line, endLine, doThis } = f;
  return typeof file === "string" && typeof message === "string" && isSpan(line, endLine) && (doThis === undefined || typeof doThis === "string");
};

let treeScope: string | undefined;
let treeCache = new Map<string, unknown>();

const tree = async ({ entry, input, scope, cpuTime }: TreeJob, reply: (value: unknown) => void): Promise<unknown> => {
  const check = await load(entry);
  if (typeof check !== "function") fail(entry, `${entry.implementation} in ${entry.file} is not a function`);
  const ask = (kind: "read" | "load", file: string): Record<string, unknown> => {
    reply({ [kind]: file });
    const parsed: unknown = parse(nextLine() ?? "{}");
    return isRecord(parsed) ? parsed : {};
  };
  const read = (file: string): string => {
    const { text, error } = ask("read", file);
    if (typeof text !== "string") throw new Error(String(error ?? `no text for ${file}`));
    return text;
  };
  const loadModule = (file: string): unknown => {
    const answer = ask("load", file);
    if (answer.error !== undefined || !Object.hasOwn(answer, "value")) throw new Error(String(answer.error ?? `no value for ${file}`));
    return answer.value;
  };
  const start = readSnapshot(workTime(cpuTime));
  let found: unknown;
  let problem: string | undefined;
  let noTarget: string | undefined;
  const notApplicable = (reason: string): void => { noTarget = reason; };
  const validation: import("../runner/input-receipts.ts").InputValidation[] = [];
  const recordValidation = (result: import("../runner/input-receipts.ts").InputValidation): void => { validation.push(result); };
  const incomplete = (reason: string): void => { problem ??= reason; };
  try {
    const { loads, ...fields } = input;
    if (scope !== treeScope) {
      treeScope = scope;
      treeCache = new Map();
    }
    const given = { ...fields, cache: treeCache, incomplete, notApplicable, recordValidation, read, ...(loads === true ? { load: loadModule } : {}), markdownSections, markdownListLabels, markdownLinks, markdownAnchors, markdownProse, ...(input.imports === undefined ? {} : { imports: new Map(input.imports) }) };
    Object.defineProperty(given, "ts", { get: () => require("typescript"), enumerable: true });
    found = check(given);
  } catch (cause) {
    fail(entry, `${entry.implementation} in ${entry.file} threw: ${causeOf(cause)}`);
  }
  const ms = readSnapshot(workTime(cpuTime)) - start;
  if (!Array.isArray(found) || !found.every(isFinding)) {
    fail(entry, `${entry.implementation} in ${entry.file} returned ${Array.isArray(found) ? "a list with an item" : typeof found} that is not a finding of the form { file, message, line?, endLine?, doThis? }`);
  }
  return { found, ms, problem, noTarget, validation };
};

interface Pack {
  meta: { name: string };
  rules: Record<string, Rule.RuleModule>;
}

const isRule = (value: unknown): value is Rule.RuleModule => isRecord(value) && typeof value.create === "function";

const pluginsOf = async (entries: Entry[], active: Set<string>): Promise<Record<string, Pack>> => {
  const plugins: Record<string, Pack> = {};
  for (const e of entries) {
    const rule = await load(e);
    if (!isRule(rule)) fail(e, `${e.implementation} in ${e.file} is not an ESLint rule`);
    (plugins[e.namespace] ??= { meta: { name: e.namespace }, rules: {} }).rules[e.name] = {
      ...rule,
      create(context) {
        const listeners = rule.create(context);
        if (Object.keys(listeners).length) active.add(`${e.namespace}/${e.name}`);
        return listeners;
      },
    };
  }
  return plugins;
};

const blamedRule = (cause: unknown): string | undefined => {
  const said = /Rule: "([^"]+)"|loading rule '([^']+)'/.exec(cause instanceof Error ? cause.message : "");
  return said?.[1] ?? said?.[2];
};

const lint = async ({ root, entries, config, texts }: LintJob): Promise<unknown> => {
  const [{ Linter }, { default: tseslint }] = await Promise.all([import("eslint"), import("typescript-eslint")]);
  const espree: { parse(source: string, options: ESLintTypes.ParserOptions): unknown } = createRequire(require.resolve("eslint/package.json"))("espree");
  const workflowParser: ESLintTypes.Parser = {
    parse(source: string, options: ESLintTypes.ParserOptions) {
      return espree.parse(source, { ...options, ecmaFeatures: { ...options.ecmaFeatures, globalReturn: true } });
    },
  };
  const begun = readSnapshot(threadCpuTime());
  const active = new Set<string>();
  const plugins = await pluginsOf(entries, active);
  const linter = new Linter({ cwd: root });
  const configs: ESLintTypes.Config[] = [
    { plugins: { ...plugins, ...targetPlugin(config) } },
    { files: ["**/*.{ts,tsx,mts,cts}"], languageOptions: { parser: tseslint.parser } },
    { files: [".claude/workflows/**/*.mjs"], languageOptions: { parser: workflowParser } },
    { linterOptions: { noInlineConfig: true } },
    { ignores: ["!**/node_modules/"] },
    ...config,
  ];
  const results: unknown[] = [];
  for (const [file, text] of Object.entries(texts)) {
    active.clear();
    const filePath = join(root, file);
    const options = { filename: filePath, fix: false, stats: true, allowInlineConfig: false };
    let messages: ESLintTypes.LintMessage[] = [];
    const at = { wall: readSnapshot(monotonicTime()), cpu: readSnapshot(threadCpuTime()) };
    try {
      messages = linter.verifyAndFix(text, configs, options).messages;
    } catch (cause) {
      const e = entries.find((x) => `${x.namespace}/${x.name}` === blamedRule(cause));
      if (e === undefined) throw cause;
      fail(e, `${e.implementation} in ${e.file} threw while linting ${file}: ${causeOf(cause)}`);
    }
    const cpuShare = readSnapshot(cpuShareSince(at));
    if (messages.some((m) => m.ruleId === null && m.fatal !== true && m.message.startsWith("No matching configuration found"))) continue;
    results.push({ filePath, messages, cpuShare, activeRules: [...active], source: messages.length > 0 ? text : undefined, stats: { times: linter.getTimes() } });
  }
  return { results, cpuMs: readSnapshot(threadCpuTime()) - begun };
};

const isMessage = (value: unknown): value is Message =>
  isRecord(value) && typeof value.tag === "string" && isRecord(value.job) && (value.job.kind === "tree" || value.job.kind === "eslint");

for (let line = nextLine(); line !== undefined; line = nextLine()) {
  const message: unknown = parse(line);
  if (!isMessage(message)) throw new Error("Warden's sandbox received a job it cannot read. Next action: rerun the same warden command.");
  const reply = (value: unknown): void => send(message.tag, value);
  try {
    reply({ done: await (message.job.kind === "tree" ? tree(message.job, reply) : lint(message.job)) });
  } catch (cause) {
    const failure = isRecord(cause) ? cause.failure : undefined;
    reply(failure === undefined ? { crash: `${cause instanceof Error ? cause.name : "Error"}: ${causeOf(cause)}` } : { failure });
  }
}
