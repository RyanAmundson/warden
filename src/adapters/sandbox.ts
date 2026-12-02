import { type ChildProcess, type ChildProcessByStdio, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { Socket } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { RecordError, findWardenRoot } from "../records/load.js";
import type { PackEntry } from "./pack-code.js";

const CHILD = fileURLToPath(new URL(`./sandbox-child${extname(fileURLToPath(import.meta.url))}`, import.meta.url));

const STDERR_LINES = 20;

interface Failure {
  file: string;
  pointer: string;
  message: string;
}

type Reply<T> = { read: string } | { load: string } | { crash: string } | { failure: Failure } | { done: T };

type Reader = (file: string) => string;

type Loader = (file: string) => unknown;

interface Box {
  proc: ChildProcessByStdio<Socket, null, Socket>;
  replies: Socket;
  guard: ChildProcess;
  packDir: string;
  stderr: string[];
  exited: boolean;
  onReply?: ((line: string) => void) | undefined;
  onExit?: (() => void) | undefined;
  queue: Promise<unknown>;
}

interface SandboxCall {
  signal?: AbortSignal | undefined;
  load?: Loader | undefined;
}

interface Run {
  box: Box;
  blamed: PackEntry;
  job: object;
  read: Reader;
  signal: AbortSignal | undefined;
  load: Loader | undefined;
  tag: string;
}

interface Setter<T> {
  finish: () => void;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

const GUARD = 'process.stdin.on("end", () => { try { process.kill(Number(process.argv[1]), "SIGKILL"); } catch {} process.exit(0); }); process.stdin.resume();';

const boxes = new Map<string, Box>();

const hops = (path: string): string[] => {
  const seen = [path];
  for (let at = path; lstatSync(at).isSymbolicLink(); ) {
    at = resolve(dirname(at), readlinkSync(at));
    seen.push(at);
  }
  return [...seen, realpathSync(path)];
};

const TOOLS = ["eslint", "typescript-eslint", "typescript", "marked"];

const installDirs = (): string[] => {
  const root = findWardenRoot();
  const require = createRequire(import.meta.url);
  const modules = join(root, "node_modules");
  const toolDirs = TOOLS.map((name) => dirname(dirname(require.resolve(`${name}/package.json`))));
  return [root, ...(existsSync(modules) ? [modules] : []), ...toolDirs].flatMap(hops);
};

const idle = (b: Box, quiet: boolean): void => {
  for (const handle of [b.proc, b.proc.stdin, b.replies, b.proc.stderr]) {
    if (quiet) handle.unref();
    else handle.ref();
  }
};

const stop = (b: Box): void => {
  if (boxes.get(b.packDir) === b) boxes.delete(b.packDir);
  b.exited = true;
  b.guard.kill("SIGKILL");
  b.proc.kill("SIGKILL");
};

process.on("exit", () => {
  for (const b of boxes.values()) stop(b);
});

const isPiped = (proc: ChildProcess): proc is ChildProcessByStdio<Socket, null, Socket> => proc.stdin instanceof Socket && proc.stderr instanceof Socket;

const start = (packDir: string): Box => {
  const dirs = new Set([...installDirs(), ...hops(packDir)]);
  const child = spawn(process.execPath, ["--permission", "--no-experimental-sqlite", ...[...dirs].map((d) => `--allow-fs-read=${d}`), CHILD], { stdio: ["pipe", "ignore", "pipe", "pipe"], env: {} });
  const replies = child.stdio[3];
  if (!isPiped(child) || !(replies instanceof Socket)) {
    child.kill("SIGKILL");
    throw new Error("Warden could not open the sandbox reply pipe");
  }
  const proc = child;
  const guard = spawn(process.execPath, ["-e", GUARD, String(proc.pid)], { stdio: ["pipe", "ignore", "ignore"], env: {} });
  guard.unref();
  if (guard.stdin instanceof Socket) guard.stdin.unref();
  guard.stdin.on("error", () => undefined);
  const b: Box = { proc, replies, guard, packDir, stderr: [], exited: false, queue: Promise.resolve() };
  createInterface({ input: replies }).on("line", (line) => b.onReply?.(line)).on("close", () => {
    if (!b.exited) stop(b);
  });
  createInterface({ input: proc.stderr }).on("line", (line) => {
    b.stderr.push(line);
    if (b.stderr.length > STDERR_LINES) b.stderr.shift();
  });
  proc.stdin.on("error", () => undefined);
  proc.on("close", () => {
    if (boxes.get(packDir) === b) boxes.delete(packDir);
    b.exited = true;
    guard.kill("SIGKILL");
    b.onExit?.();
  });
  boxes.set(packDir, b);
  idle(b, true);
  return b;
};

const boxFor = (packDir: string): Box => boxes.get(packDir) ?? start(packDir);

const crashed = (entry: PackEntry, detail: string): RecordError =>
  new RecordError(entry.packFile, entry.pointer, `Guardrail ${entry.guardrail}: ${entry.implementation} in ${entry.file} stopped Warden's sandbox: ${oneLine(detail)}. Next action: fix ${entry.name} in ${entry.file}, then run warden compile.`);

const oneLine = (text: string): string => text.trim().replace(/\s*\n\s*/g, " ").replace(/\.$/, "");

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isFailure = (value: unknown): value is Failure =>
  isRecord(value) && typeof value.file === "string" && typeof value.pointer === "string" && typeof value.message === "string";

const isReply = <T>(reply: Reply<T>): boolean =>
  "read" in reply ? typeof reply.read === "string"
  : "load" in reply ? typeof reply.load === "string"
  : "crash" in reply ? typeof reply.crash === "string"
  : "failure" in reply ? isFailure(reply.failure)
  : "done" in reply;

const replyTo = <T>(text: string): Reply<T> | undefined => {
  const reply: Reply<T> | null = JSON.parse(text);
  if (reply === null || typeof reply !== "object" || Object.keys(reply).length !== 1) return undefined;
  return isReply(reply) ? reply : undefined;
};

const decodeReply = <T>(line: string, tag: string): Reply<T> | undefined => {
  const prefix = `${tag} `;
  if (!line.startsWith(prefix)) return undefined;
  try {
    return replyTo<T>(line.slice(prefix.length));
  } catch {
    return undefined;
  }
};

const messageOf = (cause: unknown): unknown => (isRecord(cause) ? cause.message : undefined);

const textOf = (read: Reader, file: string): { text: string } | { error: unknown } => {
  try {
    return { text: read(file) };
  } catch (cause) {
    return { error: messageOf(cause) };
  }
};

const valueOf = (load: Loader | undefined, file: string): { value: unknown } | { error: unknown } => {
  try {
    if (load === undefined) throw new Error("this adapter loads no modules");
    return { value: load(file) };
  } catch (cause) {
    return { error: messageOf(cause) };
  }
};

const settle = <T>(line: string, run: Run, s: Setter<T>): void => {
  const reply = decodeReply<T>(line, run.tag);
  if (reply === undefined) {
    s.finish();
    stop(run.box);
    s.reject(crashed(run.blamed, "it sent an invalid reply for the active request"));
  } else if ("read" in reply) run.box.proc.stdin.write(`${JSON.stringify(textOf(run.read, reply.read))}\n`);
  else if ("load" in reply) run.box.proc.stdin.write(`${JSON.stringify(valueOf(run.load, reply.load))}\n`);
  else {
    s.finish();
    if ("failure" in reply) s.reject(new RecordError(reply.failure.file, reply.failure.pointer, reply.failure.message));
    else if ("crash" in reply) s.reject(crashed(run.blamed, reply.crash));
    else s.resolve(reply.done);
  }
};

const ask = <T>(run: Run): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const b = run.box;
    run.signal?.throwIfAborted();
    if (b.exited) {
      reject(crashed(run.blamed, b.stderr.at(-1) ?? "it exited"));
      return;
    }
    const finish = (): void => {
      b.onReply = undefined;
      b.onExit = undefined;
      run.signal?.removeEventListener("abort", abort);
      idle(b, true);
    };
    const abort = (): void => {
      finish();
      stop(b);
      reject(run.signal?.reason);
    };
    run.signal?.addEventListener("abort", abort, { once: true });
    b.onExit = () => {
      finish();
      reject(crashed(run.blamed, b.stderr.at(-1) ?? "it exited"));
    };
    run.tag = randomUUID();
    b.onReply = (line) => settle(line, run, { finish, resolve, reject });
    idle(b, false);
    b.proc.stdin.write(`${JSON.stringify({ tag: run.tag, job: run.job })}\n`);
  });

export function inSandbox<T>(blamed: PackEntry, job: object, read: Reader, call: SandboxCall = {}): Promise<T> {
  const run: Run = { box: boxFor(realpathSync(blamed.packDir)), blamed, job, read, signal: call.signal, load: call.load, tag: "" };
  const next = run.box.queue.then(() => ask<T>(run), () => ask<T>(run));
  run.box.queue = next.catch(() => undefined);
  return next;
}
