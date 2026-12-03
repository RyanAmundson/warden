import { canonicalPath, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileText } from "../io/sources/file-contents.js";
import { wallTime } from "../runner/sources/clock.js";
import { basename, dirname, join, relative, resolve } from "node:path";
import { COMMAND_REPLACEMENTS, literalCommand } from "../compiler/emit.js";
import { LOCK_PATH, readLock, sha256 } from "../compiler/lock.js";
import type { CommandReplacement } from "../compiler/skills.js";
import { RecordError } from "../records/load.js";
import { appendEvidence } from "../runner/evidence.js";

const NEXT = ". Next action: update Claude Code, then retry the tool call";

interface HookInput {
  hook_event_name?: unknown;
  session_id?: unknown;
  tool_name?: unknown;
  tool_input?: { file_path?: unknown; command?: unknown };
}

const isHookInput = (value: unknown): value is HookInput => typeof value === "object" && value !== null && !Array.isArray(value);

const parseInput = (input: string): HookInput => {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    throw new RecordError("hook input", "", `is not JSON${NEXT}`);
  }
  return isHookInput(value) ? value : {};
};

export function claudeSession(input: string, event: "PostToolUse" | "SessionEnd"): string | undefined {
  const payload = parseInput(input);
  if (payload.hook_event_name !== event || payload.tool_name === "apply_patch") return undefined;
  const { session_id: session } = payload;
  return typeof session === "string" && session.trim() !== "" && session.length <= 200 ? session : undefined;
}

const real = (path: string): string => (readSnapshot(pathExists(path)) ? readSnapshot(canonicalPath(path)) : join(real(dirname(path)), basename(path)));

const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;
const CODEX_NEXT = ". Next action: update Codex, then retry the tool call";

const editedFiles = (parsed: HookInput): string[] => {
  if (parsed.tool_name !== "apply_patch") {
    const file = parsed.tool_input?.file_path;
    if (typeof file !== "string") throw new RecordError("hook input", "/tool_input/file_path", `is missing${NEXT}`);
    return [file];
  }
  const patch = parsed.tool_input?.command;
  if (typeof patch !== "string") throw new RecordError("hook input", "/tool_input/command", `is missing${CODEX_NEXT}`);
  const files = [...patch.matchAll(PATCH_FILE)].map((m) => (m[1] ?? "").trim());
  if (files.length === 0) throw new RecordError("hook input", "/tool_input/command", `names no file to patch${CODEX_NEXT}`);
  return files;
};

export const hookTriggers = (root: string, input: string): string[] =>
  editedFiles(parseInput(input)).map((file) => relative(root, real(resolve(root, file))));

const SEPARATORS = ";&|\n()`";
const BLANKS = new Set([" ", "\t"]);

interface Scan {
  word: string | undefined;
  words: string[];
  commands: string[][];
}

const append = (s: Scan, text: string): void => {
  s.word = (s.word ?? "") + text;
};

const endWord = (s: Scan): void => {
  if (s.word !== undefined) s.words.push(s.word);
  s.word = undefined;
};

const endCommand = (s: Scan): void => {
  endWord(s);
  if (s.words.length > 0) s.commands.push(s.words);
  s.words = [];
};

const backslash = (source: string, i: number, s: Scan): number => {
  if (source[i + 1] !== "\n") append(s, source[i + 1] ?? "");
  return i + 1;
};

const singleQuoted = (source: string, i: number): [string, number] => {
  const end = source.indexOf("'", i + 1);
  const stop = end === -1 ? source.length : end;
  return [source.slice(i + 1, stop), stop];
};

const doubleQuoted = (source: string, open: number): [string, number] => {
  let depth = 0;
  let text = "";
  let i = open;
  for (i++; i < source.length; i++) {
    const d = source.charAt(i);
    if (d === "\\") text += source[++i] ?? "";
    else if (source.startsWith("$(", i)) {
      depth++;
      text += "$(";
      i++;
    } else if (d === ")" && depth > 0) {
      depth--;
      text += d;
    } else if (d === '"' && depth === 0) break;
    else text += d;
  }
  return [text, i];
};

const quoted = (s: Scan, [text, stop]: [string, number]): number => {
  append(s, text);
  return stop;
};

const startsComment = (s: Scan, c: string): boolean => c === "#" && s.word === undefined;

const commentEnd = (source: string, i: number): number => {
  const end = source.indexOf("\n", i);
  return end === -1 ? source.length : end - 1;
};

const groupStart = (s: Scan, i: number): number => {
  endCommand(s);
  return i + 1;
};

export function shellCommands(source: string): string[][] {
  const s: Scan = { word: undefined, words: [], commands: [] };
  for (let i = 0; i < source.length; i++) {
    const c = source.charAt(i);
    if (c === "\\") i = backslash(source, i, s);
    else if (c === "'") i = quoted(s, singleQuoted(source, i));
    else if (c === '"') i = quoted(s, doubleQuoted(source, i));
    else if (startsComment(s, c)) i = commentEnd(source, i);
    else if (BLANKS.has(c)) endWord(s);
    else if (SEPARATORS.includes(c)) endCommand(s);
    else if (source.startsWith("$(", i)) i = groupStart(s, i);
    else append(s, c);
  }
  endCommand(s);
  return s.commands;
}

const WRAPPERS = new Set(["env", "command", "exec", "nohup", "time", "sudo"]);
const GIT_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"]);
const COMMIT_VALUE_SHORT = new Set(["m", "F", "C", "c", "t"]);
const COMMIT_VALUE_LONG = new Set(["--message", "--file", "--author", "--date", "--reuse-message", "--reedit-message", "--fixup", "--squash", "--cleanup", "--template", "--trailer", "--pathspec-from-file"]);
const NO_VERIFY = "--no-verify";

interface Option {
  skipsHook?: string | undefined;
  takesValue: boolean;
}

const PLAIN: Option = { takesValue: false };

const wordAt = (words: string[], i: number): string => words[i] ?? "";

const wrappersEnd = (words: string[]): number => {
  let i = 0;
  while (i < words.length && (WRAPPERS.has(wordAt(words, i)) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(wordAt(words, i)))) i++;
  return i;
};

const gitArgument = (words: string[], start: number): number => {
  let i = start;
  for (; wordAt(words, i).startsWith("-"); i++) if (GIT_VALUE.has(wordAt(words, i))) i++;
  return i;
};

const longOption = (w: string): Option => {
  const name = w.split("=")[0] ?? "";
  if (name.length > "--no-".length && NO_VERIFY.startsWith(name)) return { skipsHook: w, takesValue: false };
  return { takesValue: !w.includes("=") && COMMIT_VALUE_LONG.has(w) };
};

const shortOption = (w: string): Option => {
  for (let j = 1; j < w.length; j++) {
    const c = w[j] ?? "";
    if (c === "n") return { skipsHook: w, takesValue: false };
    if (c === "u" || c === "S") return PLAIN;
    if (COMMIT_VALUE_SHORT.has(c)) return { takesValue: j === w.length - 1 };
  }
  return PLAIN;
};

const optionOf = (w: string): Option => (!w.startsWith("-") ? PLAIN : w.startsWith("--") ? longOption(w) : shortOption(w));

const hookSkippingFlag = (words: string[], start: number): string | undefined => {
  for (let i = start; i < words.length; i++) {
    const w = wordAt(words, i);
    if (w === "--") return undefined;
    const option = optionOf(w);
    if (option.skipsHook !== undefined) return option.skipsHook;
    if (option.takesValue) i++;
  }
  return undefined;
};

export function skipsCommitHook(words: string[]): string | undefined {
  const git = wrappersEnd(words);
  if (basename(wordAt(words, git)) !== "git") return undefined;
  const first = gitArgument(words, git + 1);
  if (wordAt(words, first) !== "commit") return undefined;
  return hookSkippingFlag(words, first + 1);
}

const withoutFlag = (flag: string): string =>
  flag.startsWith("--") || flag === "-n" ? `without ${flag}` : `with ${flag.replace("n", "")} in place of ${flag}`;

const errnoCode = (cause: unknown): unknown => (typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined);

const optionalText = (file: string): string | undefined => {
  try {
    return readSnapshot(fileText(file, "utf8"));
  } catch (cause) {
    if (errnoCode(cause) === "ENOENT") return undefined;
    throw cause;
  }
};

const drift = (file: string): RecordError =>
  new RecordError(file, "", "Command replacements differ from the compiled lock. Next action: ask the user to restore the generated policy or run warden compile.");

const replacementsAreRequired = (root: string, required: boolean): boolean => {
  if (required) return true;
  const lockText = optionalText(join(root, LOCK_PATH));
  const expected = lockText?.includes(JSON.stringify(COMMAND_REPLACEMENTS)) === true;
  return expected && readLock(root).generated?.[COMMAND_REPLACEMENTS] !== undefined;
};

const projectOf = (root: string, text: string, file: string): string => {
  const lock = readLock(root);
  const project = lock.config?.project;
  if (lock.generated?.[COMMAND_REPLACEMENTS] === sha256(text) && typeof project === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(project)) return project;
  throw drift(file);
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isReplacement = (value: unknown): value is CommandReplacement =>
  isRecord(value) && typeof value.command === "string" && typeof value.capability === "string" && typeof value.replacement === "string";

const replacementsIn = (text: string, file: string): CommandReplacement[] => {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed.replacements) || !parsed.replacements.every(isReplacement)) throw drift(file);
  return parsed.replacements;
};

const replacementRefusal = (root: string, source: string, required: boolean): string | undefined => {
  const command = literalCommand(source);
  if (command === "warden compile") return undefined;
  const file = join(root, COMMAND_REPLACEMENTS);
  const text = optionalText(file);
  if (text === undefined) {
    if (replacementsAreRequired(root, required)) throw drift(file);
    return undefined;
  }
  const project = projectOf(root, text, file);
  const rule = replacementsIn(text, file).find((entry) => entry.command === command);
  if (rule === undefined) return undefined;
  const next = `use the registered Capability, starting with ${rule.replacement}.`;
  appendEvidence(project, { at: new Date(readSnapshot(wallTime())).toISOString(), kind: "tampered", root, detail: `capability-replacement:${rule.capability}`, next });
  return `${rule.command} is replaced by Capability ${rule.capability}. Next action: ${next}`;
};

const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "apply_patch"]);

const isFileTool = (name: unknown): boolean => typeof name === "string" && FILE_TOOLS.has(name);

export function guardFinding(root: string, input: string, requireReplacements = false): string | undefined {
  const parsed = parseInput(input);
  if (parsed.tool_name === "Bash") {
    const command = parsed.tool_input?.command;
    if (typeof command !== "string") throw new RecordError("hook input", "/tool_input/command", `is missing${NEXT}`);
    for (const words of shellCommands(command)) {
      const flag = skipsCommitHook(words);
      if (flag !== undefined) return `${flag} skips the pre-commit hook that runs Warden's commit check. Next action: run the git commit again ${withoutFlag(flag)}.`;
    }
    return replacementRefusal(root, command, requireReplacements);
  }
  if (!isFileTool(parsed.tool_name)) return undefined;
  const file = hookTriggers(root, input).find((f) => f === ".warden" || f.startsWith(".warden/"));
  if (file === undefined) return undefined;
  return `${file} is a Warden record, and only a person changes Warden's records. Next action: tell the user what to change in ${file}, so they edit it and run warden compile.`;
}

export const agentNote = (event: "PreToolUse" | "PostToolUse", text: string): string =>
  `${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } })}\n`;
