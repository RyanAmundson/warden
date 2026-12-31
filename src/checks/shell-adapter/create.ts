import { fileText } from "../../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../../io/bridges/snapshot.js";
import { workTime } from "../../runner/sources/clock.js";
import { RecordError } from "../../records/load.js";
import { type SimpleCommand, simpleCommands } from "../../adapters/shell-commands.js";
import { basename, join } from "node:path";
import type { Guardrail } from "../../records/types.js";
import type { CreateShellAdapter } from "./shell-adapter.js";
import type { RunContext, RunResult, Violation } from "../../adapters/types.js";

interface Options {
  runners: string[];
  scripts: RegExp;
  focusFlags: string[];
  configFlags: string[];
  valueFlags: string[];
  subcommands: string[];
  everything: string[];
  escape?: string;
  advice: string;
}

interface Run {
  args: string[];
}

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

const isList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

const listOf = (options: Fields, key: string): string[] => {
  const value = options[key];
  return isList(value) ? value : [];
};

const optionsOf = (g: Guardrail): Options => {
  const options: unknown = g.options;
  if (g.implementation !== "shell:unfocused-run") {
    throw new RecordError(join(g.packDir ?? "", "pack.yaml"), `/guardrails/${g.id}/implementation`, "The shell adapter offers one check. Next action: set implementation to shell:unfocused-run.");
  }
  if (!isFields(options) || !isList(options.runners) || typeof options.scripts !== "string" || typeof options.advice !== "string") {
    throw new RecordError(join(g.packDir ?? "", "pack.yaml"), `/guardrails/${g.id}/options`, "shell:unfocused-run needs options for runners, scripts, and advice. Next action: add the missing options.");
  }
  return {
    runners: options.runners,
    scripts: new RegExp(options.scripts),
    focusFlags: listOf(options, "focusFlags"),
    configFlags: listOf(options, "configFlags"),
    valueFlags: listOf(options, "valueFlags"),
    subcommands: listOf(options, "subcommands"),
    everything: listOf(options, "everything"),
    ...(typeof options.escape === "string" ? { escape: options.escape } : {}),
    advice: options.advice,
  };
};

const MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const LAUNCHERS = new Set(["npx", "bunx"]);
const LAUNCH = new Set(["exec", "dlx", "x"]);
const RUN = new Set(["run", "run-script"]);
const PACKAGE_FLAGS = new Set(["-p", "--package", "--prefix", "--cwd", "-C", "--dir", "-w", "--workspace", "--filter"]);
const NODE_VALUE = new Set(["-r", "--require", "--import", "--conditions", "-C", "--env-file"]);

const afterFlags = (words: string[], valued: Set<string>): string[] => {
  let i = 0;
  while (words[i]?.startsWith("-")) i += valued.has(words[i] ?? "") ? 2 : 1;
  return words.slice(i);
};

const named = (word: string): string => basename(word).replace(/\.(?:[cm]?[jt]s|py)$/, "");

const isRunner = (word: string, first: string): boolean => [first, `run-${first}`].includes(named(word));

const runnerRun = (words: string[], options: Options): Run | undefined => {
  for (const runner of options.runners) {
    const [first = "", ...rest] = runner.split(" ");
    if (isRunner(words[0] ?? "", first) && rest.every((part, i) => words[i + 1] === part)) return { args: words.slice(1 + rest.length) };
  }
  return undefined;
};

const managerRun = (words: string[], options: Options): Run | undefined => {
  const [verb = "", ...rest] = afterFlags(words.slice(1), PACKAGE_FLAGS);
  if (LAUNCH.has(verb)) return testRun(afterFlags(rest, PACKAGE_FLAGS), options);
  const [script = "", ...args] = RUN.has(verb) ? afterFlags(rest, PACKAGE_FLAGS) : [verb, ...rest];
  if (script === "t" && !RUN.has(verb)) return { args };
  return options.scripts.test(script) ? { args } : runnerRun([script, ...args], options);
};

function testRun(words: string[], options: Options): Run | undefined {
  const [head = ""] = words;
  const tool = basename(head);
  if (MANAGERS.has(tool)) return managerRun(words, options);
  if (LAUNCHERS.has(tool)) return testRun(afterFlags(words.slice(1), PACKAGE_FLAGS), options);
  if (tool === "node") return runnerRun(afterFlags(words.slice(1), NODE_VALUE), options);
  if (/^python[\d.]*$/.test(tool) && words[1] === "-m") return runnerRun(words.slice(2), options);
  return runnerRun(words, options);
}

const QUIET = new Set(["--version", "-v", "--help", "-h", "--list", "--listTests", "--collect-only"]);

const ownConfig = (args: string[], options: Options): boolean =>
  args.some((arg, i) => {
    const [flag = "", value = args[i + 1] ?? ""] = arg.split("=");
    return options.configFlags.includes(flag) && /[/$]/.test(value.replace(/^\.\//, ""));
  });

const targets = (args: string[], options: Options): string[] => {
  const found: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (options.valueFlags.includes(arg) || options.configFlags.includes(arg)) i++;
    else if (arg !== "" && !arg.startsWith("-") && !/^\d+%?$/.test(arg)) found.push(arg);
  }
  return options.subcommands.includes(found[0] ?? "") ? found.slice(1) : found;
};

const isFocused = ({ args }: Run, options: Options): boolean => {
  if (args.some((arg) => QUIET.has(arg) || options.focusFlags.includes(arg.split("=")[0] ?? ""))) return true;
  return ownConfig(args, options) || targets(args, options).some((target) => !options.everything.includes(target));
};

const MAX_SHOWN = 160;

const clipped = (text: string): string => (text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text);

const isEscaped = (commands: SimpleCommand[], escape: string | undefined): boolean =>
  escape !== undefined && commands.some(({ words, assignments }) => assignments.includes(escape) || (words[0] === "export" && words.includes(escape)));

const unfocused = (command: string, options: Options): string[] => {
  const commands = simpleCommands(command);
  if (isEscaped(commands, options.escape)) return [];
  return commands.flatMap(({ words, piped }) => {
    const run = piped ? undefined : testRun(words, options);
    return run === undefined || isFocused(run, options) ? [] : [clipped(words.join(" "))];
  });
};

const judge = (g: Guardrail, options: Options, file: string, command: string): Violation[] =>
  unfocused(command, options).map((words) => ({ guardrail: g.id, file, line: file === "" ? 0 : 1, message: `${words} runs every test.`, doThis: options.advice }));

const check = (g: Guardrail, files: string[], ctx: RunContext): RunResult => {
  const start = readSnapshot(workTime(ctx.cpuTime));
  const options = optionsOf(g);
  const violations = ctx.agentCommand === undefined
    ? files.filter((file) => file.endsWith(".sh")).flatMap((file) => judge(g, options, file, readSnapshot(fileText(join(ctx.root, file), "utf8"))))
    : judge(g, options, "", ctx.agentCommand);
  return { guardrail: g.id, status: violations.length === 0 ? "pass" : "fail", violations, ms: readSnapshot(workTime(ctx.cpuTime)) - start };
};

export const create: CreateShellAdapter = () => ({
  id: "shell",
  independentRules: true,
  emit: () => ({}),
  run: async (gs, files, ctx) => gs.map((g) => check(g, files, ctx)),
});
