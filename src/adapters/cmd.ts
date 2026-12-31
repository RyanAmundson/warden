import { directoryItems, existingPathStatus } from "../io/sources/paths.js";
import { snapshot } from "../io/bridges/snapshot.js";
import { isRepository, worktreeFiles } from "../runner/changed.js";
import { dirname, join } from "node:path";
import { lastValueFrom } from "rxjs";
import { reviewExecution } from "../runner/sources/review-execution.js";
import { commandExecution, workerExecution, type Spawned, type SpawnOptions } from "./sources/command-execution.js";
import { RecordError, findWardenRoot } from "../records/load.js";
import type { Guardrail } from "../records/types.js";
import { tlcEnvironment } from "../runner/tlc.js";
import { sharedPackCommand } from "./pack-commands.js";
import { targetOf } from "./pack-code.js";
import { type Adapter, type RunContext, type RunResult, limitedByClock } from "./types.js";

interface Outcome extends Pick<Spawned, "output" | "code" | "killed" | "ms"> {
  command: string;
}

export const spawnBudgeted = (file: string, args: string[], shell: boolean, options: SpawnOptions): Promise<Spawned> =>
  lastValueFrom(commandExecution(file, args, shell, options));

export const runInProcess = (words: string[], options: SpawnOptions): Promise<Pick<Spawned, "output" | "code" | "killed" | "ms">> =>
  lastValueFrom(workerExecution(words, options));

const PACK_SCRIPT = /^node "\$WARDEN_PACK_DIR\/([\w.-]+)"((?: [\w./=:@%+,-]+)*)$/;

export const bundledScript = (command: string, packDir: string | undefined): string[] | undefined => {
  const m = PACK_SCRIPT.exec(command);
  if (m === null || packDir === undefined || dirname(packDir) !== join(findWardenRoot(), "packs")) return undefined;
  return [join(packDir, m[1] ?? ""), ...(m[2] ?? "").split(" ").slice(1)];
};

const OUTPUT_LINES = 20;

const PACK_DIR = "WARDEN_PACK_DIR";

const BASE_VAR = "WARDEN_BASE";

const SETTINGS_VAR = "WARDEN_SETTINGS";

export const PACK_VAR = /\$(?:\{WARDEN_PACK_DIR\}|WARDEN_PACK_DIR(?![A-Za-z0-9_]))/g;

const shellWord = (path: string): string => (/^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);

const withPackDir = (command: string, packDir: string | undefined): string => (packDir === undefined ? command : `export ${PACK_DIR}=${shellWord(packDir)}; ${command}`);

export const COMMAND_CHARS = 200;

export const brief = (command: string): string => {
  const line = command.trim().split("\n")[0] ?? "";
  return line.length > COMMAND_CHARS || line !== command.trim() ? `${line.slice(0, COMMAND_CHARS)} …` : line;
};

export const runIt = (g: Guardrail): string => {
  const command = withPackDir(targetOf(g), g.packDir);
  if (brief(command) === command.trim()) return `run \`${command}\` and fix what it reports.`;
  const where = g.packDir === undefined ? "" : ` in ${join(g.packDir, "pack.yaml")}, from the project root with ${PACK_DIR}=${shellWord(g.packDir)}`;
  return `run the implementation command of Guardrail ${g.id}${where}, and fix what it reports.`;
};

const tail = (output: string): string[] => output.trimEnd().split("\n").filter((l) => l !== "").slice(-OUTPUT_LINES);

const isBundledReview = (g: Guardrail): boolean => ["review-candidate-tests", "review-regression-witness"].includes(g.id) && g.packDir === join(findWardenRoot(), "packs", "review");

const spawnOptions = (g: Guardrail, ctx: RunContext): SpawnOptions => ({
  cwd: ctx.root,
  budgetMs: limitedByClock(ctx) ? g.budgetMs : undefined,
  cpuTime: ctx.cpuTime,
  env: {
    ...tlcEnvironment(g),
    ...(g.packDir === undefined ? {} : { [PACK_DIR]: g.packDir }),
    ...(ctx.base === undefined ? {} : { [BASE_VAR]: isBundledReview(g) ? ctx.comparisonCommit ?? ctx.base : ctx.base }),
    [SETTINGS_VAR]: JSON.stringify(ctx.settingsOf?.(g) ?? {}),
    ...(ctx.checkPaths === undefined ? {} : { WARDEN_CHECK_PATHS: JSON.stringify(ctx.checkPaths) }),
    ...(ctx.snapshotGlobs === undefined ? {} : { WARDEN_SNAPSHOT_GLOBS: JSON.stringify(ctx.snapshotGlobs) }),
  },
  signal: ctx.signal,
});

const execute = (run: string, g: Guardrail, ctx: RunContext): Promise<Outcome> => {
  const command = withPackDir(run, g.packDir);
  const options = spawnOptions(g, ctx);
  const words = ctx.cpuTime === true ? undefined : bundledScript(run, g.packDir);
  const ran = words === undefined ? spawnBudgeted(run, [], true, options) : runInProcess(words, options);
  return ran.then((result) => ({ command, ...result }));
};

const usageError = (g: Guardrail, command: string, output: string): RecordError => {
  const last = tail(output).at(-1) ?? "";
  const said = last.includes("Next action:") ? last : `${last === "" ? "it printed nothing" : last}. Next action: ${runIt(g)}`;
  return new RecordError(g.packDir === undefined ? "" : join(g.packDir, "pack.yaml"), `/guardrails/${g.id}/implementation`, `${command} exited with 2, an error in its environment or usage, not a violation: ${said}`);
};

const hasReviewInputs = (g: Guardrail, ctx: RunContext): boolean =>
  isBundledReview(g) && ctx.comparisonCommit !== undefined && ctx.settingsOf !== undefined;

function hasFileInFolder(folder: string, relative: string, pattern: RegExp): boolean {
  return snapshot(directoryItems(folder, { withFileTypes: true })).some((entry) => {
    const path = join(relative, entry.name);
    if (entry.isFile()) return pattern.test(path);
    return entry.isDirectory() && entry.name !== ".git" && entry.name !== "node_modules" && hasFileInFolder(join(folder, entry.name), path, pattern);
  });
}

function hasProjectFile(root: string, expression: string): boolean {
  const pattern = new RegExp(expression);
  if (!isRepository(root)) return hasFileInFolder(root, "", pattern);
  return worktreeFiles(root).some((file) => pattern.test(file) && snapshot(existingPathStatus(join(root, file)))?.isFile());
}

function successful(g: Guardrail, output: string, ms: number, root: string): RunResult {
  const absent = g.target?.projectFilePattern && !hasProjectFile(root, g.target.projectFilePattern);
  const reason = absent ? g.target?.description : /^WARDEN_NOT_APPLICABLE (.+)$/m.exec(output)?.[1];
  return { guardrail: g.id, violations: [], ms, ...(reason ? { status: "not-applicable", problem: reason } : { status: "pass" }) };
}

const runOne = async (g: Guardrail, ctx: RunContext): Promise<RunResult> => {
  if (hasReviewInputs(g, ctx)) return lastValueFrom(reviewExecution(g, ctx, spawnBudgeted));
  const shared = sharedPackCommand(g, ctx, spawnOptions(g, ctx), spawnBudgeted);
  if (shared) return shared;
  const { command, code, killed, ms, output } = await execute(targetOf(g), g, ctx);
  if (killed) {
    const base = ctx.comparisonCommit ?? ctx.base;
    const review = isBundledReview(g) && base !== undefined;
    const recovery = review ? { recovery: `run warden review verify --base ${shellWord(base)} to verify the committed change in bounded scopes.` } : {};
    return { guardrail: g.id, status: "killed", violations: [], ms, command, ...recovery };
  }
  if (code === 0) return successful(g, output, ms, ctx.root);
  if (code === 2) throw usageError(g, command, output);
  return {
    guardrail: g.id,
    status: "fail",
    violations: [{ guardrail: g.id, file: "", line: 0, message: [`${brief(command)} exited with ${code}`, ...tail(output)].join("\n") }],
    ms,
  };
};

export const cmdAdapter: Adapter = {
  id: "cmd",
  independentRules: true,
  emit: () => ({}),
  run: (gs, _files, ctx) => {
    const run = ctx.selectedGuardrails ? ctx : { ...ctx, selectedGuardrails: gs };
    return Promise.all(gs.map((g) => runOne(g, run)));
  },
};
