import * as constants from "node:constants";
import { canonicalPath, directoryNames, existingLinkStatus, pathAccess, pathExists, pathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileText } from "../io/sources/file-contents.js";
import { commandText, processText } from "../io/sources/process-output.js";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { findWardenRoot, RecordError } from "../records/load.js";
import { PACK_VAR, brief } from "../adapters/cmd.js";
import { targetOf } from "../adapters/pack-code.js";
import { COMMIT_HOOK } from "../compiler/emit.js";
import { TOOLS, firstLine, olderThan, type PackageScripts, scriptsOf } from "../compiler/lock.js";
import { skillPath, skillTargets, SKILLS_DIR, type SkillHarness } from "../compiler/skills.js";
import type { RecordSet } from "../records/types.js";

export { SKILL_HARNESSES, type SkillHarness } from "../compiler/skills.js";

interface DoctorResult {
  lines: string[];
  next: string | undefined;
}

interface Item {
  name: string;
  problem?: string;
  fix?: string;
}

const wardenRequire = createRequire(import.meta.url);

const executable = (file: string): boolean => {
  try {
    readSnapshot(pathAccess(file, constants.X_OK));
    return readSnapshot(pathStatus(file)).isFile();
  } catch {
    return false;
  }
};

const SHELL_WORDS = new Set([
  "!", "{", "}", "[[", ".", ":", "[", "alias", "bg", "break", "case", "cd", "command", "continue", "declare", "do", "done", "echo", "elif", "else", "esac", "eval", "exec", "exit", "export", "false", "fg", "fi", "for", "function", "getopts", "hash", "if", "jobs", "kill", "let", "local", "printf", "pwd", "read", "readonly", "return", "select", "set", "shift", "source", "test", "then", "time", "times", "trap", "true", "type", "typeset", "ulimit", "umask", "unalias", "unset", "until", "wait", "while",
]);

const declaresScript = (scripts: PackageScripts, script: string): boolean => {
  if (typeof scripts !== "object") {
    throw new RecordError("package.json", "/scripts", `is not a map of scripts, so Warden cannot tell whether "${script}" is declared. Next action: make scripts a map of named scripts in package.json.`);
  }
  return script in scripts;
};

interface CommandQuery {
  id: string;
  command: string;
  root: string;
  scripts: PackageScripts;
  packDir?: string | undefined;
}

const expandedWord = (w: string, packDir: string | undefined): string => {
  if (packDir === undefined) return w;
  const expanded = w.replace(PACK_VAR, () => packDir);
  return expanded === w ? w : expanded.slice(expanded.indexOf(packDir)).replace(/["']/g, "").replace(/;+$/, "");
};

const isAssignment = (word: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);

const firstWord = (words: string[]): string => {
  const [first] = words;
  if (first === undefined) throw new Error(`the first word of "${words.join(" ")}" is missing`);
  return first;
};

const withoutAssignments = (words: string[]): string[] => {
  const kept = [...words];
  while (kept.length > 1 && isAssignment(firstWord(kept))) kept.shift();
  return kept;
};

const scriptOf = (rest: string): string | undefined => (/^npm test(\s|$)/.test(rest) ? "test" : /^npm run ([^\s-]\S*)/.exec(rest)?.[1]);

const onPath = (word: string): boolean => (process.env.PATH ?? "").split(delimiter).some((dir) => dir !== "" && executable(join(dir, word)));

const commandItem = ({ id, command, root, scripts, packDir }: CommandQuery): Item => {
  const name = `cmd ${id}: ${brief(command)}`;
  const raw = command.trim().split(/\s+/);
  const words = raw.map((w) => expandedWord(w, packDir));
  const absent = words.find((w, i) => w !== raw[i] && !readSnapshot(pathExists(w)));
  if (absent !== undefined) return { name, problem: `${absent} does not exist in the pack`, fix: `create ${absent}` };
  const kept = withoutAssignments(words);
  const word = firstWord(kept);
  const rest = kept.join(" ");
  const script = scriptOf(rest);
  if (word.includes("/")) {
    return executable(resolve(root, word)) ? { name } : { name, problem: `${word} is not an executable file in the project`, fix: `create ${word} as an executable file` };
  }
  if (SHELL_WORDS.has(word) || !/^[A-Za-z0-9_.+-]+$/.test(word)) return { name: `${name}  (shell)` };
  if (!onPath(word)) {
    return { name, problem: `${word} is not on PATH`, fix: `install ${word} so it is on PATH` };
  }
  if (script !== undefined && !declaresScript(scripts, script)) {
    return { name, problem: `package.json has no "${script}" script`, fix: `add a "${script}" script to package.json` };
  }
  return { name };
};

const real = (file: string): string | undefined => {
  try {
    return readSnapshot(canonicalPath(file));
  } catch {
    return undefined;
  }
};

const skillItem = (id: string, root: string, harness: SkillHarness): Item => {
  const { path, name: harnessName } = skillTargets[harness];
  const link = `${path}/${id}`;
  const target = real(join(root, SKILLS_DIR, id));
  if (target === undefined || !readSnapshot(pathExists(join(root, skillPath(id))))) return { name: `skill ${id}`, problem: `${skillPath(id)} does not exist`, fix: "run warden compile" };
  if (real(join(root, link)) === target) return { name: `skill ${id}` };
  const entry = readSnapshot(existingLinkStatus(join(root, link)));
  const unlink = entry?.isSymbolicLink() === true ? `unlink ${link} && ` : "";
  const prepare = entry === undefined || unlink !== "" ? "run " : `move ${join(root, link)} to a different path, then run `;
  const repair = `(cd "$(git rev-parse --show-toplevel)" && ${unlink}mkdir -p ${path} && ln -s ../../${SKILLS_DIR}/${id} ${link})`;
  return { name: `skill ${id}`, problem: `${link} does not link to ${SKILLS_DIR}/${id}, so ${harnessName} cannot load the skill`, fix: `${prepare}${repair}` };
};

const toolItem = async (name: string, load: () => unknown): Promise<Item> => {
  try {
    await load();
    return { name: `tool ${name}` };
  } catch (cause) {
    return { name: `tool ${name}`, problem: firstLine((cause instanceof Error ? cause.message : String(cause))), fix: `reinstall Warden so its bundled ${name} loads` };
  }
};

const PLUGIN = "warden@warden";

const PLUGIN_SETUP = `run claude plugin marketplace add RyanAmundson/warden, then claude plugin install ${PLUGIN}`;

export const claudeDir = (): string => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

export interface PluginState {
  state: "enabled" | "missing" | "disabled";
  file: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);

const reason = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

const settingsOf = (file: string): unknown => {
  if (!readSnapshot(pathExists(file))) return undefined;
  try {
    return JSON.parse(readSnapshot(fileText(file, "utf8")));
  } catch (cause) {
    throw new RecordError(file, "", `is not valid JSON (${reason(cause)}). Next action: fix the JSON in ${file}`);
  }
};

export const pluginAction = (p: PluginState): string => (p.state === "disabled" ? `set enabledPlugins "${PLUGIN}" to true in ${p.file}` : PLUGIN_SETUP);

export function pluginState(root: string): PluginState {
  let found: PluginState = { state: "missing", file: join(claudeDir(), "settings.json") };
  for (const file of [join(claudeDir(), "settings.json"), join(root, ".claude/settings.json"), join(root, ".claude/settings.local.json")]) {
    const value = field(field(settingsOf(file), "enabledPlugins"), PLUGIN);
    if (value !== undefined) found = { state: value === true ? "enabled" : "disabled", file };
  }
  return found;
}

const PLUGIN_SCOPES = ["user", "project", "local", "managed"];

const listed = (stdout: string): unknown[] => {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed)) throw new Error("expected a JSON array");
  return parsed;
};

const enabledHere = (entry: unknown, root: string): boolean => {
  if (field(entry, "id") !== PLUGIN || field(entry, "enabled") !== true) return false;
  const projectPath = field(entry, "projectPath");
  return typeof projectPath !== "string" || real(projectPath) === real(root);
};

const scopeRank = (scope: unknown): number => (typeof scope === "string" ? PLUGIN_SCOPES.indexOf(scope) : -1);

const installedHere = (installed: unknown[], root: string): unknown[] =>
  installed.filter((entry) => enabledHere(entry, root)).sort((a, b) => scopeRank(field(b, "scope")) - scopeRank(field(a, "scope")));

const scopeOf = (file: string, root: string): string => (file === join(root, ".claude/settings.local.json") ? "local" : file === join(root, ".claude/settings.json") ? "project" : "user");

const looksLikeRelease = (version: unknown): boolean => /^\d+\.\d+\.\d+$/.test(String(version));

const releaseVersion = (version: unknown): string => {
  if (typeof version !== "string") throw new Error(`claude plugin list --json reports the version of ${PLUGIN} as ${JSON.stringify(version)}`);
  return version;
};

const expectedVersion = (): string => {
  const version: unknown = field(JSON.parse(readSnapshot(fileText(join(findWardenRoot(), "package.json"), "utf8"))), "version");
  if (typeof version !== "string") throw new Error(`Warden's package.json declares the version ${JSON.stringify(version)}`);
  return version;
};

const updateFix = (scope: unknown, expected: string): string =>
  scope === "managed"
    ? `ask the Claude Code administrator to update ${PLUGIN} to ${expected} or later and restart Claude Code`
    : `run claude plugin marketplace update warden, then claude plugin update ${PLUGIN}${typeof scope === "string" && PLUGIN_SCOPES.includes(scope) ? ` --scope ${scope}` : ""}, and restart Claude Code`;

const pluginVersionItem = (root: string, plugin: PluginState): Item => {
  const name = `Claude plugin ${PLUGIN}`;
  const result = readSnapshot(processText("claude", ["plugin", "list", "--json"], { cwd: root, encoding: "utf8", timeout: 5_000 }));
  if (result.status !== 0) {
    return { name, problem: `Claude Code could not list installed plugins (${result.error?.message ?? (result.stderr.trim() || result.signal || result.status)})`, fix: "run claude plugin list --json and fix the reported error" };
  }
  let installed: unknown[];
  try {
    installed = listed(result.stdout);
  } catch (cause) {
    return { name, problem: `Claude Code returned an unreadable plugin list (${reason(cause)})`, fix: "update Claude Code to a version that supports claude plugin list --json" };
  }
  const actual = installedHere(installed, root)[0];
  if (actual === undefined) {
    return { name, problem: `is enabled in ${plugin.file} but absent from Claude Code's installed plugin list`, fix: `${PLUGIN_SETUP} --scope ${scopeOf(plugin.file, root)}` };
  }
  const version = field(actual, "version");
  if (!looksLikeRelease(version)) return { name, problem: "does not report a release version", fix: `install a released version of ${PLUGIN}` };
  const expected = expectedVersion();
  const released = releaseVersion(version);
  if (!olderThan(released, expected)) return { name: `${name} ${released}` };
  return { name, problem: `installed version ${released} is older than Warden CLI ${expected}`, fix: updateFix(field(actual, "scope"), expected) };
};

const hooksPath = (root: string): string | undefined => {
  const r = readSnapshot(processText("git", ["config", "--get", "core.hooksPath"], { cwd: root, encoding: "utf8" }));
  return r.status === 0 ? r.stdout.trim() : undefined;
};

export const HOOKS_DIR = dirname(COMMIT_HOOK);

const hooksDir = (root: string): string => resolve(root, readSnapshot(commandText("git", ["rev-parse", "--git-path", "hooks"], { cwd: root, encoding: "utf8" })).trim());

export const hooksUnused = (root: string): boolean =>
  hooksPath(root) === undefined && (!readSnapshot(pathExists(hooksDir(root))) || readSnapshot(directoryNames(hooksDir(root))).every((f) => f.endsWith(".sample")));

export const commitHookItem = (root: string): Item => {
  const name = `git pre-commit hook: ${COMMIT_HOOK}`;
  const dir = hooksDir(root);
  const chained = dir !== resolve(root, HOOKS_DIR);
  const preCommit = join(dir, "pre-commit");
  const shown = relative(root, preCommit).startsWith("..") ? preCommit : relative(root, preCommit);
  if (chained && !(readSnapshot(pathExists(preCommit)) && readSnapshot(fileText(preCommit, "utf8")).includes(COMMIT_HOOK))) {
    if (hooksUnused(root)) return { name, problem: "git runs no Warden commit check", fix: `run git config core.hooksPath ${HOOKS_DIR}` };
    return { name, problem: `git runs hooks from ${dirname(shown)}, and its pre-commit does not run Warden's`, fix: `make ${shown} an executable script that runs ${COMMIT_HOOK}` };
  }
  if (!executable(join(root, COMMIT_HOOK))) return { name, problem: "is not executable, so git skips it", fix: `run chmod +x ${COMMIT_HOOK}` };
  return { name };
};

const toolItems = async (): Promise<Item[]> => {
  const items: Item[] = [];
  for (const tool of TOOLS) items.push(await toolItem(tool, () => wardenRequire.resolve(tool)));
  items.push(await toolItem("warden eslint plugin", () => import("../../eslint-plugin/index.js")));
  return items;
};

const commandItems = (set: RecordSet): Item[] => {
  const scripts = scriptsOf(set.root);
  return set.packs
    .flatMap((p) => p.practices.flatMap((x) => x.guardrails))
    .flatMap((g) => (g.implementation.startsWith("cmd:") ? [commandItem({ id: g.id, command: targetOf(g), root: set.root, scripts, packDir: g.packDir })] : []));
};

const explicitItems = (set: RecordSet, harness: SkillHarness): Item[] => {
  const items = set.packs.flatMap((p) => p.capabilities).flatMap((c) => (c.kind === "skill" ? [skillItem(c.id, set.root, harness)] : []));
  items.push(commitHookItem(set.root));
  return items;
};

const pluginNote = (plugin: PluginState | undefined): string[] =>
  plugin === undefined || plugin.state === "enabled"
    ? []
    : [`note  Claude plugin ${PLUGIN} is ${plugin.state === "missing" ? "not installed" : `disabled in ${plugin.file}`}, so Claude Code edits are not checked; to check them, ${pluginAction(plugin)}`];

const nextAction = (failed: Item | undefined, harness: SkillHarness): string | undefined =>
  failed?.fix === undefined ? undefined : `${failed.fix}, then run warden doctor${harness === "claude" ? "" : ` --harness ${harness}`}`;

export async function doctor(set: RecordSet, explicit = false, harness: SkillHarness = "claude"): Promise<DoctorResult> {
  const items = [...await toolItems(), ...commandItems(set), ...(explicit ? explicitItems(set, harness) : [])];
  const plugin = explicit && harness === "claude" ? pluginState(set.root) : undefined;
  if (plugin?.state === "enabled") items.push(pluginVersionItem(set.root, plugin));
  const note = pluginNote(plugin);
  const failed = items.find((i) => i.fix !== undefined);
  return {
    lines: [...items.map((i) => (i.problem === undefined ? `ok    ${i.name}` : `FAIL  ${i.name}  ${i.problem}`)), ...note],
    next: nextAction(failed, harness),
  };
}

export const formatDoctor = ({ lines, next }: DoctorResult): string => [...lines, ...(next === undefined ? [] : [`Next action: ${next}`])].join("\n");
