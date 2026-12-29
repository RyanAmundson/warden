import { argumentFiles, type Command, refuseCommand } from "./command-files.js";

export const ASSIGNMENT = /^[A-Za-z_]\w*=/;

const XARGS_VALUE = new Set(["-n", "-L", "-P", "-s", "-I", "-d", "-E", "-a"]);

const XARGS_BOOL = new Set(["-0", "-r", "-t", "-p", "-x", "--null", "--no-run-if-empty", "--verbose"]);

const TIMEOUT_VALUE = new Set(["-s", "-k", "--signal", "--kill-after"]);

const TIMEOUT_BOOL = new Set(["-v", "--verbose", "--preserve-status", "--foreground"]);

const ENV_VALUE = new Set(["-u", "--unset"]);

interface FlagSpec {
  valued: Set<string>;
  bool: Set<string>;
  extra?: ((a: string) => boolean) | undefined;
}

const NO_FLAGS: FlagSpec = { valued: new Set(), bool: new Set() };

const EXEC_FLAGS: FlagSpec = { valued: new Set(["-a"]), bool: new Set(["-c", "-l", "-p"]) };

const WRAPPERS = new Map<string, FlagSpec>([
  ["nice", { valued: new Set(["-n", "--adjustment"]), bool: new Set(), extra: (a) => /^-\d+$/.test(a) }],
  ["nohup", NO_FLAGS],
  ["caffeinate", { valued: new Set(["-t", "-w"]), bool: new Set(["-d", "-i", "-m", "-s", "-u"]) }],
  ["xargs", { valued: XARGS_VALUE, bool: XARGS_BOOL }],
  ["timeout", { valued: TIMEOUT_VALUE, bool: TIMEOUT_BOOL }],
  ["env", { valued: ENV_VALUE, bool: new Set(["-i", "-", "--ignore-environment"]) }],
  ["exec", EXEC_FLAGS],
  ["time", EXEC_FLAGS],
  ["command", EXEC_FLAGS],
]);

const flagName = (a: string): string => (a.includes("=") ? a.slice(0, a.indexOf("=")) : a);

const flagStep = (spec: FlagSpec, a: string): number => {
  if (spec.valued.has(flagName(a))) return a.includes("=") ? 1 : 2;
  return spec.bool.has(a) || (spec.extra?.(a) ?? false) ? 1 : 0;
};

interface Wrapper {
  head: string;
  rest: string[];
}

const skipFlags = (command: Command, wrapper: Wrapper, spec: FlagSpec): string[] | undefined => {
  const { rest } = wrapper;
  let i = 0;
  while (i < rest.length && (rest[i] ?? "").startsWith("-")) {
    const a = rest[i] ?? "";
    if (a === "--") return rest.slice(i + 1);
    const step = flagStep(spec, a);
    if (step === 0) {
      refuseCommand(command.w, `${command.form}, with the ${wrapper.head} option ${a}`, argumentFiles(command.w, command.cwd, rest));
      return undefined;
    }
    i += step;
  }
  return rest.slice(i);
};

const wrapperTail = (head: string, after: string[]): string[] => {
  if (head === "timeout") return after.slice(1);
  if (head === "env") return after.slice(Math.max(0, after.findIndex((x) => !ASSIGNMENT.test(x))));
  return after;
};

export const unwrap = (command: Command, words: string[]): string[] | undefined => {
  const head = words[0];
  const spec = head === undefined ? undefined : WRAPPERS.get(head);
  if (head === undefined || spec === undefined) return words;
  const rest = words.slice(1);
  if (head === "command" && (rest[0] === "-v" || rest[0] === "-V")) return [];
  const after = skipFlags(command, { head, rest }, spec);
  return after === undefined ? undefined : wrapperTail(head, after);
};
