import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { RecordError, findWardenRoot } from "../records/load.js";
import type { Guardrail } from "../records/types.js";
import { targetOf } from "./pack-code.js";
import type { Adapter, RunContext, RunResult } from "./types.js";

interface Spawned {
  stdout: string;
  stderr: string;
  output: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  killed: boolean;
  ms: number;
}

interface SpawnOptions {
  cwd: string;
  budgetMs: number | undefined;
  env: Record<string, string>;
  signal: AbortSignal | undefined;
}

interface Outcome extends Pick<Spawned, "output" | "code" | "killed" | "ms"> {
  command: string;
}

const codeOf = (cause: unknown): unknown => (typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined);

const commandEnvironment = (overrides: SpawnOptions["env"]): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  delete env.WARDEN_BASE;
  delete env.WARDEN_PACK_DIR;
  delete env.WARDEN_SETTINGS;
  return { ...env, ...overrides };
};

const killGroup = (pid: number | undefined): void => {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch (cause) {
    if (codeOf(cause) !== "ESRCH") throw cause;
  }
};

const spawnBudgeted = (file: string, args: string[], shell: boolean, options: SpawnOptions): Promise<Spawned> =>
  new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn(file, args, { cwd: options.cwd, shell, env: commandEnvironment(options.env), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let output = "";
    let killed = false;
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      output += chunk.toString();
    });
    const timer =
      options.budgetMs === undefined
        ? undefined
        : setTimeout(() => {
            killed = true;
            killGroup(child.pid);
          }, options.budgetMs);
    const abort = (): void => killGroup(child.pid);
    options.signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (err) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      reject(err);
    });
    child.on("close", (code, exitSignal) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      resolve({ stdout, stderr, output, code, signal: exitSignal, killed, ms: performance.now() - start });
    });
  });

const BOOT = [
  'const { workerData } = require("node:worker_threads");',
  "process.cwd = () => workerData.cwd;",
  "process.argv[1] = workerData.script;",
  'import(require("node:url").pathToFileURL(workerData.script).href);',
].join("\n");

export const runInProcess = (words: string[], options: SpawnOptions): Promise<Pick<Spawned, "output" | "code" | "killed" | "ms">> =>
  new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const start = performance.now();
    const script = words[0];
    const argv = words.slice(1);
    const w = new Worker(BOOT, { eval: true, argv, env: commandEnvironment(options.env), stdout: true, stderr: true, workerData: { script, cwd: options.cwd } });
    let output = "";
    let killed = false;
    const collect = (chunk: Buffer): void => {
      output += chunk.toString();
    };
    w.stdout.on("data", collect);
    w.stderr.on("data", collect);
    w.on("error", (cause: Error) => collect(Buffer.from(`${cause.stack ?? cause.message}\n`)));
    const stop = (): void => {
      w.unref();
      void w.terminate();
    };
    const timer =
      options.budgetMs === undefined
        ? undefined
        : setTimeout(() => {
            killed = true;
            stop();
          }, options.budgetMs);
    const abort = (): void => {
      clearTimeout(timer);
      stop();
      reject(options.signal?.reason);
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    const ended = Promise.all([new Promise((r) => w.stdout.on("end", r)), new Promise((r) => w.stderr.on("end", r))]);
    w.on("exit", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      void ended.then(() => resolve({ output, code, killed, ms: performance.now() - start }));
    });
  });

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

const spawnOptions = (g: Guardrail, ctx: RunContext): SpawnOptions => ({
  cwd: ctx.root,
  budgetMs: ctx.unbudgeted === true ? undefined : g.budgetMs,
  env: {
    ...(g.packDir === undefined ? {} : { [PACK_DIR]: g.packDir }),
    ...(ctx.base === undefined ? {} : { [BASE_VAR]: ctx.base }),
    [SETTINGS_VAR]: JSON.stringify(ctx.settingsOf?.(g) ?? {}),
  },
  signal: ctx.signal,
});

const execute = (run: string, g: Guardrail, ctx: RunContext): Promise<Outcome> => {
  const command = withPackDir(run, g.packDir);
  const options = spawnOptions(g, ctx);
  const words = bundledScript(run, g.packDir);
  const ran = words === undefined ? spawnBudgeted(run, [], true, options) : runInProcess(words, options);
  return ran.then((result) => ({ command, ...result }));
};

const usageError = (g: Guardrail, command: string, output: string): RecordError => {
  const last = tail(output).at(-1) ?? "";
  const said = last.includes("Next action:") ? last : `${last === "" ? "it printed nothing" : last}. Next action: ${runIt(g)}`;
  return new RecordError(g.packDir === undefined ? "" : join(g.packDir, "pack.yaml"), `/guardrails/${g.id}/implementation`, `${command} exited with 2, an error in its environment or usage, not a violation: ${said}`);
};

const runOne = async (g: Guardrail, ctx: RunContext): Promise<RunResult> => {
  const { command, code, killed, ms, output } = await execute(targetOf(g), g, ctx);
  if (killed) return { guardrail: g.id, status: "killed", violations: [], ms, command };
  if (code === 0) return { guardrail: g.id, status: "pass", violations: [], ms };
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
  run: (gs, _files, ctx) => Promise.all(gs.map((g) => runOne(g, ctx))),
};
