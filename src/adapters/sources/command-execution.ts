import { type ChildProcess, spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { Observable } from "rxjs";

export interface Spawned {
  stdout: string;
  stderr: string;
  output: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  killed: boolean;
  ms: number;
}

export interface SpawnOptions {
  cwd: string;
  budgetMs: number | undefined;
  env: Record<string, string>;
  signal: AbortSignal | undefined;
  cpuTime?: boolean | undefined;
}

const codeOf = (cause: unknown): unknown => (typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined);

const commandEnvironment = (overrides: SpawnOptions["env"]): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  delete env.WARDEN_BASE;
  delete env.WARDEN_PACK_DIR;
  delete env.WARDEN_SETTINGS;
  delete env.WARDEN_CHECK_PATHS;
  delete env.WARDEN_SNAPSHOT_GLOBS;
  return { ...env, ...overrides };
};

const CPU_FD = 3;

const REPORT_CPU = `"$@" ${CPU_FD}>&-; code=$?; times >&${CPU_FD}; exit $code`;

const cpuMsOf = (times: string): number | undefined => {
  const parts = [...times.matchAll(/(\d+)m([\d.]+)s/g)];
  return parts.length === 4 ? parts.reduce((ms, [, minutes, seconds]) => ms + (Number(minutes) * 60 + Number(seconds)) * 1000, 0) : undefined;
};

const killGroup = (pid: number | undefined): boolean => {
  if (pid === undefined) return true;
  try {
    process.kill(-pid, "SIGKILL");
  } catch (cause) {
    const code = codeOf(cause);
    if (code === "EPERM") return false;
    if (code !== "ESRCH") throw cause;
  }
  return true;
};

const launch = (file: string, args: string[], shell: boolean, options: SpawnOptions): { child: ChildProcess; cpuMs: () => number | undefined } => {
  const common = { cwd: options.cwd, env: commandEnvironment(options.env), detached: true };
  if (options.cpuTime !== true) return { child: spawn(file, args, { ...common, shell, stdio: ["ignore", "pipe", "pipe"] }), cpuMs: () => undefined };
  const command = shell ? ["/bin/sh", "-c", file] : [file, ...args];
  const child = spawn("/bin/sh", ["-c", REPORT_CPU, "sh", ...command], { ...common, stdio: ["ignore", "pipe", "pipe", "pipe"] });
  let times = "";
  child.stdio[CPU_FD]?.on("data", (chunk: Buffer) => {
    times += chunk.toString();
  });
  return { child, cpuMs: () => cpuMsOf(times) };
};

export const commandExecution = (file: string, args: string[], shell: boolean, options: SpawnOptions): Observable<Spawned> =>
  new Observable((subscriber) => {
    options.signal?.throwIfAborted();
    const start = performance.now();
    const { child, cpuMs } = launch(file, args, shell, options);
    let stdout = "";
    let stderr = "";
    let output = "";
    let killed = false;
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      output += chunk.toString();
    });
    const timer =
      options.budgetMs === undefined
        ? undefined
        : setTimeout(() => {
            killed = killGroup(child.pid);
          }, options.budgetMs);
    let closed = false;
    const abort = (): void => subscriber.error(options.signal?.reason);
    options.signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (err) => {
      subscriber.error(err);
    });
    child.on("close", (code, exitSignal) => {
      closed = true;
      subscriber.next({ stdout, stderr, output, code, signal: exitSignal, killed, ms: cpuMs() ?? performance.now() - start });
      subscriber.complete();
    });
    return () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (!closed) killGroup(child.pid);
    };
  });

const BOOT = [
  'const { workerData } = require("node:worker_threads");',
  "process.cwd = () => workerData.cwd;",
  "process.argv[1] = workerData.script;",
  'import(require("node:url").pathToFileURL(workerData.script).href);',
].join("\n");

export const workerExecution = (words: string[], options: SpawnOptions): Observable<Pick<Spawned, "output" | "code" | "killed" | "ms">> =>
  new Observable((subscriber) => {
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
    let exited = false;
    const abort = (): void => subscriber.error(options.signal?.reason);
    options.signal?.addEventListener("abort", abort, { once: true });
    const ended = Promise.all([new Promise((r) => w.stdout.on("end", r)), new Promise((r) => w.stderr.on("end", r))]);
    w.on("exit", (code) => {
      exited = true;
      clearTimeout(timer);
      void ended.then(() => {
        subscriber.next({ output, code, killed, ms: performance.now() - start });
        subscriber.complete();
      });
    });
    return () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (!exited) stop();
    };
  });
