import { readSync, writeSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import net, { Server, Socket } from "node:net";
import os from "node:os";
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

const refuse = (owner: object, key: string, what: string): void => {
  Object.defineProperty(owner, key, {
    value: () => {
      throw new Error(`Warden's sandbox refuses ${what}: pack code may not use ${key}`);
    },
    writable: false,
    configurable: false,
  });
};

const isConstructed = (value: unknown): value is { constructor: { name: string; prototype: object } } => typeof value === "object" && value !== null && typeof Reflect.get(value, "constructor") === "function";

const stderrHandle: unknown = Reflect.get(process.stderr, "_handle");
const pipe = isConstructed(stderrHandle) ? stderrHandle.constructor : undefined;
if (pipe?.name !== "Pipe") throw new Error(`Warden's sandbox found stderr on ${pipe?.name ?? "no handle"}, not a Pipe, so it cannot lock raw sockets. Next action: spawn the sandbox child with stdio set to pipe.`);

refuse(Socket.prototype, "connect", "socket connections");
refuse(pipe.prototype, "connect", "socket connections");
refuse(Server.prototype, "listen", "socket servers");
refuse(Server.prototype, "_listen2", "socket servers");
refuse(net, "_createServerHandle", "socket servers");
refuse(pipe.prototype, "bind", "socket servers");
refuse(pipe.prototype, "listen", "socket servers");
refuse(process, "kill", "process signals");
refuse(process, "_kill", "process signals");
refuse(os, "setPriority", "process priorities");
syncBuiltinESMExports();

const require = createRequire(import.meta.url);

const pause = new Int32Array(new SharedArrayBuffer(4));

const { parse, stringify } = JSON;
const encode = Buffer.from.bind(Buffer);
const writeReply = writeSync;
const readInput = readSync;
const block = Atomics.wait;

const codeOf = (cause: unknown): unknown => (typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined);

const send = (tag: string, value: unknown): void => {
  const line = encode(`${tag} ${stringify(value)}\n`);
  for (let at = 0; at < line.length; ) {
    try {
      at += writeReply(3, line, at);
    } catch (cause) {
      if (codeOf(cause) !== "EAGAIN") throw cause;
      block(pause, 0, 0, 1);
    }
  }
};

process.stdout.write = (chunk) => process.stderr.write(chunk);

let buffered = Buffer.alloc(0);
const chunk = Buffer.alloc(1 << 16);

const nextLine = (): string | undefined => {
  for (;;) {
    const at = buffered.indexOf(10);
    if (at !== -1) {
      const line = buffered.subarray(0, at).toString("utf8");
      buffered = buffered.subarray(at + 1);
      return line;
    }
    let n: number;
    try {
      n = readInput(0, chunk, 0, chunk.length, null);
    } catch (cause) {
      if (codeOf(cause) !== "EAGAIN") throw cause;
      block(pause, 0, 0, 1);
      continue;
    }
    if (n === 0) return undefined;
    buffered = Buffer.concat([buffered, chunk.subarray(0, n)]);
  }
};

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

const tree = async ({ entry, input, scope }: TreeJob, reply: (value: unknown) => void): Promise<unknown> => {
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
  const start = performance.now();
  let found: unknown;
  let problem: string | undefined;
  const incomplete = (reason: string): void => { problem ??= reason; };
  try {
    const { loads, ...fields } = input;
    if (scope !== treeScope) {
      treeScope = scope;
      treeCache = new Map();
    }
    const given = { ...fields, cache: treeCache, incomplete, read, ...(loads === true ? { load: loadModule } : {}), markdownSections, markdownListLabels, markdownLinks, markdownAnchors, markdownProse, ...(input.imports === undefined ? {} : { imports: new Map(input.imports) }) };
    Object.defineProperty(given, "ts", { get: () => require("typescript"), enumerable: true });
    found = check(given);
  } catch (cause) {
    fail(entry, `${entry.implementation} in ${entry.file} threw: ${causeOf(cause)}`);
  }
  const ms = performance.now() - start;
  if (!Array.isArray(found) || !found.every(isFinding)) {
    fail(entry, `${entry.implementation} in ${entry.file} returned ${Array.isArray(found) ? "a list with an item" : typeof found} that is not a finding of the form { file, message, line?, endLine?, doThis? }`);
  }
  return { found, ms, problem };
};

interface Pack {
  meta: { name: string };
  rules: Record<string, Rule.RuleModule>;
}

const isRule = (value: unknown): value is Rule.RuleModule => isRecord(value) && typeof value.create === "function";

const pluginsOf = async (entries: Entry[]): Promise<Record<string, Pack>> => {
  const plugins: Record<string, Pack> = {};
  for (const e of entries) {
    const rule = await load(e);
    if (!isRule(rule)) fail(e, `${e.implementation} in ${e.file} is not an ESLint rule`);
    (plugins[e.namespace] ??= { meta: { name: e.namespace }, rules: {} }).rules[e.name] = rule;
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
  const plugins = await pluginsOf(entries);
  const linter = new Linter({ cwd: root });
  const configs: ESLintTypes.Config[] = [
    { plugins },
    { files: ["**/*.{ts,tsx,mts,cts}"], languageOptions: { parser: tseslint.parser } },
    { files: [".claude/workflows/**/*.mjs"], languageOptions: { parser: workflowParser } },
    { linterOptions: { noInlineConfig: true } },
    { ignores: ["!**/node_modules/"] },
    ...config,
  ];
  const results: unknown[] = [];
  for (const [file, text] of Object.entries(texts)) {
    const filePath = join(root, file);
    const options = { filename: filePath, fix: false, stats: true, allowInlineConfig: false };
    let messages: ESLintTypes.LintMessage[] = [];
    try {
      messages = linter.verifyAndFix(text, configs, options).messages;
    } catch (cause) {
      const e = entries.find((x) => `${x.namespace}/${x.name}` === blamedRule(cause));
      if (e === undefined) throw cause;
      fail(e, `${e.implementation} in ${e.file} threw while linting ${file}: ${causeOf(cause)}`);
    }
    if (messages.some((m) => m.ruleId === null && m.fatal !== true && m.message.startsWith("No matching configuration found"))) continue;
    results.push({ filePath, messages, source: messages.length > 0 ? text : undefined, stats: { times: linter.getTimes() } });
  }
  return { results };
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
