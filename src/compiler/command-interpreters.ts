import { existingPathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { resolve, sep } from "node:path";
import { argumentFiles, NODE_ENTRY_EXTENSIONS, PACK_PROGRAM, pathInside, refuseCommand, scriptNamed, type CommandCall } from "./command-files.js";
import { addFile, addNodeImports, addProgram, resolveBare, runPackageScript, walk } from "./command-walk.js";

const NPM_ALIASES: Record<string, string> = { test: "test", t: "test", tst: "test", start: "start", stop: "stop", restart: "restart" };

const NPM_RUN = new Set(["run", "run-script", "rum", "urn"]);

const NPM_VALUE_FLAGS = new Set(["--prefix", "-C", "-w", "--workspace"]);

const SCRIPT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/;

const NODE_FILE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader"]);

const NODE_INLINE_FLAGS = new Set(["-e", "-p", "-pe", "--eval", "--print"]);

const NODE_INLINE_BOOL = new Set(["--no-warnings", "--trace-warnings", "--enable-source-maps", "--inspect", "--inspect-brk"]);

const NODE_VALUE_FLAGS = new Set(["--title", "-C", "--conditions", "--input-type", "--env-file", "--tsconfig", "-P", "--project"]);

const TSX_WATCH_VALUE_FLAGS = new Set(["--include", "--exclude", "--ignore"]);

const NODE_BOOL = /^--(?:no-[\w-]+|experimental-[\w-]+|enable-source-maps|trace-[\w-]+|expose-gc|preserve-symlinks(?:-main)?|inspect(?:-brk)?|throw-deprecation|pending-deprecation|frozen-intrinsics|transpile-only|swc|esm)$/;

const SHELL_LETTERS = /^[-+][aefhklmnuvxBCEHPTc]+$/;

const SHELL_LONG = new Set(["--login", "--norc", "--noprofile", "--posix"]);

const DENO_BOOL = /^(?:-A|-q|--quiet|--allow-[\w-]+(?:=.*)?|--no-[\w-]+|--unstable[\w-]*|--check)$/;

const BUILTINS = new Set([":", "true", "false", "exit", "return", "export", "unset", "set", "shift", "read", "local", "readonly", "wait", "echo", "printf", "test", "[", "[[", "pwd", "umask", "ulimit", "type", "hash", "getopts", "break", "continue", "let", "declare", "typeset"]);

const DATA_TOOLS = new Set(["cat", "grep", "egrep", "fgrep", "rg", "ls", "find", "head", "tail", "wc", "sort", "uniq", "cut", "tr", "diff", "cmp", "comm", "git", "eslint", "tsc", "prettier", "jq", "mkdir", "rm", "rmdir", "cp", "mv", "touch", "chmod", "ln", "stat", "file", "du", "date", "sleep", "seq", "basename", "dirname", "realpath", "readlink", "tee", "od", "xxd", "shasum", "sha256sum", "md5", "md5sum", "tar", "gzip", "gunzip", "zip", "unzip", "ruff", "mypy", "black"]);

const RUN_FLAGS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

export interface ScriptFlags {
  inline: Set<string>;
  bool: RegExp;
  valued: Set<string>;
}

export const shell = ({ w, cmd, args, cwd, form }: CommandCall): void => {
  let inline = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--" || SHELL_LONG.has(a)) continue;
    if (SHELL_LETTERS.test(a)) {
      if (a.includes("c")) inline = true;
      continue;
    }
    if (a.startsWith("-") || a.startsWith("+")) return refuseCommand(w, `${form}, with the ${cmd} option ${a}`, argumentFiles(w, cwd, args));
    if (inline) return walk(w, a, cwd);
    return addProgram(w, { cwd, word: a, form, rest: args.slice(i + 1), kind: "shell" });
  }
  refuseCommand(w, `${form}, which reads its commands from standard input`, []);
};

const nodeEntry = (cwd: string, path: string): string => {
  if (path.includes("$")) return path;
  const full = resolve(cwd, path);
  return NODE_ENTRY_EXTENSIONS.map((extension) => full + extension)
    .find((candidate) => readSnapshot(existingPathStatus(candidate))?.isFile() === true) ?? path;
};

const splitFlag = (a: string): [string, string | undefined] =>
  a.startsWith("--") && a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, undefined];

type Step = "next" | "break" | "stop" | "program";

interface NodeScan {
  call: CommandCall;
  watch: boolean;
  index: number;
  flag: string;
  value: string | undefined;
  inline: string | undefined;
  printOnly: boolean;
}

const skipValue = (scan: NodeScan): Step => {
  if (scan.value === undefined) scan.index++;
  return "next";
};

const inlineStep = (scan: NodeScan): Step => {
  const { args, cmd } = scan.call;
  if (cmd !== "node") return "stop";
  const print = scan.flag === "-p" || scan.flag === "--print";
  const next = args[scan.index + 1];
  if (print && (next === undefined || next.startsWith("-"))) {
    scan.printOnly = true;
    return "next";
  }
  scan.inline = scan.flag === "--eval" && scan.value !== undefined ? scan.value : args[++scan.index];
  return scan.inline === undefined ? "stop" : "next";
};

const fileStep = (scan: NodeScan): Step => {
  const { w, cwd, form } = scan.call;
  const spec = scan.value ?? scan.call.args[++scan.index];
  if (spec !== undefined) {
    if (PACK_PROGRAM.test(spec)) {
      const kind = scan.flag === "-r" || scan.flag === "--require" ? "node" : undefined;
      addProgram(w, { cwd, word: spec, form, rest: [], kind });
    } else if (/^\.{0,2}\//.test(spec)) addProgram(w, { cwd, word: spec, form, rest: [] });
  }
  return "next";
};

const afterInline = (scan: NodeScan, a: string): Step => {
  if (a === "--" || a === "-" || !a.startsWith("-")) return "break";
  if (NODE_INLINE_BOOL.has(scan.flag)) return "next";
  const { w, form, cmd } = scan.call;
  refuseCommand(w, `${form}, with the ${cmd} option ${a}`, []);
  return "stop";
};

const flagStep = (scan: NodeScan): Step | undefined => {
  const { flag, watch } = scan;
  if (watch && TSX_WATCH_VALUE_FLAGS.has(flag)) return skipValue(scan);
  if (watch && flag === "--clear-screen") return "next";
  if (NODE_INLINE_FLAGS.has(flag)) return inlineStep(scan);
  if (NODE_FILE_FLAGS.has(flag)) return fileStep(scan);
  if (NODE_VALUE_FLAGS.has(flag)) return skipValue(scan);
  return undefined;
};

const nodeStep = (scan: NodeScan, a: string): Step => {
  const { w, form, cmd, args, cwd } = scan.call;
  const flagged = flagStep(scan);
  if (flagged !== undefined) return flagged;
  if (scan.inline !== undefined) return afterInline(scan, a);
  if ((a.startsWith("--") && scan.value !== undefined) || NODE_BOOL.test(a)) return "next";
  if (a.startsWith("-")) {
    refuseCommand(w, `${form}, with the ${cmd} option ${a}`, argumentFiles(w, cwd, args));
    return "stop";
  }
  return "program";
};

const runNodeProgram = (scan: NodeScan, a: string): void => {
  const { w, cmd, args, cwd, form } = scan.call;
  const program = cmd === "node" ? nodeEntry(cwd, a) : a;
  const kind = cmd === "node" && !/\.(?:json|node)$/.test(program) ? "node" : undefined;
  addProgram(w, { cwd, word: program, form, rest: args.slice(scan.index + 1), kind });
};

const finishNode = (scan: NodeScan): void => {
  const { w, cwd, form } = scan.call;
  if (scan.inline !== undefined) return addNodeImports(w, cwd, scan.inline);
  if (scan.printOnly) return;
  refuseCommand(w, scan.watch ? `${form}, which names no script to watch` : `${form}, which reads its program from standard input`, []);
};

export const nodeLike = (call: CommandCall): void => {
  const { args } = call;
  const scan: NodeScan = { call, watch: call.cmd === "tsx" && args[0] === "watch", index: 0, flag: "", value: undefined, inline: undefined, printOnly: false };
  for (scan.index = scan.watch ? 1 : 0; scan.index < args.length; scan.index++) {
    const a = args[scan.index] ?? "";
    const [flag, value] = splitFlag(a);
    scan.flag = flag;
    scan.value = value;
    const step = nodeStep(scan, a);
    if (step === "program") return runNodeProgram(scan, a);
    if (step === "break") break;
    if (step === "stop") return;
  }
  finishNode(scan);
};

export const scripted = (call: CommandCall, flags: ScriptFlags): void => {
  const { w, cmd, args, cwd, form } = call;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (flags.inline.has(a)) return refuseCommand(w, `${cmd} ${a} with inline code`, []);
    if (flags.valued.has(a)) {
      i++;
      continue;
    }
    if (flags.bool.test(a) || [...flags.valued].some((v) => a.startsWith(v) && a.length > v.length)) continue;
    if (a.startsWith("-")) return refuseCommand(w, `${form}, with the ${cmd} option ${a}`, argumentFiles(w, cwd, args));
    return addProgram(w, { cwd, word: a, form, rest: args.slice(i + 1) });
  }
  refuseCommand(w, `${form}, which reads its program from standard input`, []);
};

export const fileFlag = (call: CommandCall): void => {
  const { w, args, cwd, form } = call;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "-f" || a === "--file") addProgram(w, { cwd, word: args[++i] ?? "", form, rest: [] });
    else if (a.startsWith("--file=")) addProgram(w, { cwd, word: a.slice("--file=".length), form, rest: [] });
    else if (/^-f./.test(a)) addProgram(w, { cwd, word: a.slice(2), form, rest: [] });
  }
};

export const deno = (call: CommandCall): void => {
  const { w, args, cwd, form } = call;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "-c" || a === "--config") {
      i++;
      continue;
    }
    if (DENO_BOOL.test(a) || a.startsWith("--config=")) continue;
    if (a.startsWith("-")) return refuseCommand(w, `${form}, with the deno option ${a}`, argumentFiles(w, cwd, args));
    return addProgram(w, { cwd, word: a, form, rest: args.slice(i + 1) });
  }
  refuseCommand(w, `${form}, which names no program`, []);
};

export const bun = (call: CommandCall): void => {
  const { w, args, cwd, form } = call;
  const rest = args.filter((a) => a !== "--bun" && a !== "--smol" && a !== "--silent");
  const flag = rest.find((a) => a.startsWith("-"));
  if (flag !== undefined) return refuseCommand(w, `${form}, with the bun option ${flag}`, argumentFiles(w, cwd, args));
  const [first, second] = rest;
  const target = first === "run" ? second : first;
  if (target === undefined || (first !== "run" && ["test", "t", "x", "install", "add", "build", "exec"].includes(target))) {
    return refuseCommand(w, `${form}, a bun subcommand Warden does not resolve`, argumentFiles(w, cwd, args));
  }
  if (first === "run" && typeof scriptNamed(w.scripts, target) === "string") return runPackageScript(w, target);
  addProgram(w, { cwd, word: target, form, rest: [] });
};

export const npm = (call: CommandCall): void => {
  const { w, args, cwd, form } = call;
  const flag = args.find((a) => NPM_VALUE_FLAGS.has(a.split("=")[0] ?? ""));
  if (flag !== undefined) return refuseCommand(w, `${form}, with the npm option ${flag}`, argumentFiles(w, cwd, args));
  const [sub, name] = args.filter((a) => !a.startsWith("-"));
  if (sub === undefined) return;
  if (NPM_RUN.has(sub)) {
    if (name !== undefined) runPackageScript(w, name);
    return;
  }
  if (sub in NPM_ALIASES) return runPackageScript(w, NPM_ALIASES[sub] ?? "");
  refuseCommand(w, `${form}, an npm subcommand Warden does not resolve`, argumentFiles(w, cwd, args));
};

const literalScript = (call: CommandCall, sub: string | undefined, name: string | undefined): name is string =>
  (sub === "run" || (call.cmd === "pnpm" && sub === "run-script")) && name !== undefined && SCRIPT_NAME.test(name) && typeof scriptNamed(call.w.scripts, name) === "string" && call.args.length === 2 && resolve(call.cwd) === resolve(call.w.root);

export const localPackageRunner = (call: CommandCall): void => {
  const [sub, name] = call.args;
  if (!literalScript(call, sub, name)) {
    return refuseCommand(call.w, `${call.form}, which must run a literal ${call.cmd} script name declared in the root package.json without extra arguments`, argumentFiles(call.w, call.cwd, call.args));
  }
  runPackageScript(call.w, name, call.cmd);
};

const outsideNodeModules = (realRoot: string, real: string): boolean =>
  pathInside(realRoot, real)?.split(sep).includes("node_modules") === false;

const dataTool = ({ w, cmd, args, cwd, form }: CommandCall): void => {
  if (cmd === "find" && args.some((a) => RUN_FLAGS.has(a))) refuseCommand(w, `${form}, which runs a program for each file`, argumentFiles(w, cwd, args));
};

export const bare = (call: CommandCall): void => {
  const { w, cmd, args, cwd, form } = call;
  const own = resolveBare(w, cmd).filter((real) => outsideNodeModules(w.realRoot, real));
  for (const real of own) addFile(w, w.realRoot, real);
  if (own.length > 0 || BUILTINS.has(cmd)) return;
  if (DATA_TOOLS.has(cmd)) return dataTool(call);
  refuseCommand(w, `${form}, an unrecognized program`, argumentFiles(w, cwd, args));
};
