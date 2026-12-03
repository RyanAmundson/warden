import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { Observable } from "rxjs";
import type { TscReply, TscRequest } from "../../adapters/tsc-config.js";

const WORKER = new URL(`../../adapters/tsc-worker${extname(fileURLToPath(import.meta.url))}`, import.meta.url);

let worker: Worker | undefined;
let busy = false;

export const compilerReply = (request: TscRequest, budgetMs: number | undefined, signal?: AbortSignal): Observable<{ reply?: TscReply; ms: number }> =>
  new Observable((subscriber) => {
    signal?.throwIfAborted();
    if (busy) throw new Error("the tsc adapter checks one program at a time; await the previous run");
    busy = true;
    const w = (worker ??= new Worker(WORKER));
    const start = performance.now();
    const settle = (lost: boolean): number => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      w.off("message", onReply).off("error", onError).off("exit", onExit);
      busy = false;
      if (lost) worker = undefined;
      else w.unref();
      return performance.now() - start;
    };
    const onReply = (reply: TscReply): void => { subscriber.next({ reply, ms: settle(false) }); subscriber.complete(); };
    const onError = (cause: Error): void => {
      settle(true);
      subscriber.error(new Error(`tsc ended with ${cause.message}`));
    };
    const onExit = (code: number): void => {
      settle(true);
      subscriber.error(new Error(`tsc ended with exit code ${code}`));
    };
    const onAbort = (): void => {
      settle(true);
      void w.terminate();
      subscriber.error(signal?.reason);
    };
    const timer =
      budgetMs === undefined
        ? undefined
        : setTimeout(() => {
            const ms = settle(true);
            void w.terminate();
            subscriber.next({ ms });
            subscriber.complete();
          }, budgetMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    w.ref();
    w.on("message", onReply).on("error", onError).on("exit", onExit);
    try { w.postMessage(request); } catch (cause) { settle(true); void w.terminate(); throw cause; }
    return () => { if (busy && worker === w && w.listeners("message").includes(onReply)) { settle(true); void w.terminate(); } };
  });
