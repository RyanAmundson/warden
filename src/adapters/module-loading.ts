import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { processText } from "../io/sources/process-output.js";
import { wardenHome } from "../runner/evidence.js";
import { monotonicTime } from "../runner/sources/clock.js";
import type { RunContext } from "./types.js";
import type { SpawnSyncReturns } from "node:child_process";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LOADER = fileURLToPath(new URL(`./module-loader${extname(fileURLToPath(import.meta.url))}`, import.meta.url));

const LOAD_TIMEOUT_MS = 120_000;

const loadError = (stderr: string): string => {
  const lines = stderr.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return lines.find((line) => /^[A-Za-z]*Error\b/.test(line)) ?? lines.at(-1) ?? "it printed nothing";
};

export interface Loading {
  cpuMs: number;
  stoppedAfterMs?: number;
}

export class LoadStopped extends Error {
  readonly afterMs: number;

  constructor(afterMs: number) {
    super(`a module did not load within ${afterMs} ms`);
    this.afterMs = afterMs;
  }
}

const CPU_FD = 4;

const cpuMsOf = (output: unknown): number | undefined => {
  const cpuMs = typeof output === "string" ? Number(output.split("\n").at(-1)) : 0;
  return Number.isFinite(cpuMs) && cpuMs > 0 ? cpuMs : undefined;
};

const isTimeout = (cause: Error | undefined): boolean => cause !== undefined && "code" in cause && cause.code === "ETIMEDOUT";

const resultOf = (file: string, child: SpawnSyncReturns<string>, written: string): { value: unknown } | { error: string } => {
  if (child.error !== undefined) return { error: `${file} did not load: ${child.error.message}` };
  if (child.status !== 0) return { error: `${file} did not load: ${loadError(child.stderr)}` };
  if (written === "") return { error: `${file} did not load: it exited before Warden's loader wrote its exports` };
  return { value: JSON.parse(written) };
};

export const moduleLoader = ({ root, cpuTime, hangMs = LOAD_TIMEOUT_MS }: RunContext, loading: Loading): ((file: string) => unknown) => {
  const timeout = Math.min(hangMs, LOAD_TIMEOUT_MS);
  const measured = cpuTime === true;
  const loaded = new Map<string, { value: unknown } | { error: string }>();
  return (file) => {
    let result = loaded.get(file);
    if (result === undefined) {
      const start = readSnapshot(monotonicTime());
      const child = readSnapshot(processText(process.execPath, [LOADER, join(root, file), join(wardenHome(), "transpiled"), ...(measured ? [String(CPU_FD)] : [])], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout, stdio: ["ignore", "ignore", "pipe", "pipe", ...(measured ? ["pipe" as const] : [])] }));
      const written = typeof child.output[3] === "string" ? child.output[3] : "";
      loading.cpuMs += cpuMsOf(child.output[CPU_FD]) ?? readSnapshot(monotonicTime()) - start;
      if (isTimeout(child.error)) loading.stoppedAfterMs = timeout;
      result = resultOf(file, child, written);
      loaded.set(file, result);
    }
    if ("error" in result) throw new Error(result.error);
    return result.value;
  };
};
