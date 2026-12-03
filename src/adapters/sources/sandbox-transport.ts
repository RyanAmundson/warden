import { readSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net, { Server, Socket } from "node:net";
import os from "node:os";
import { defer, of, type Observable } from "rxjs";

interface SandboxTransport {
  nextLine(): string | undefined;
  send(tag: string, value: unknown): void;
}

const refuse = (owner: object, key: string, what: string): void => {
  Object.defineProperty(owner, key, {
    value: () => {
      throw new Error(`Warden's sandbox refuses ${what}: pack code may not use ${key}`);
    },
    writable: false,
    configurable: false,
  });
};

const isConstructed = (value: unknown): value is { constructor: { name: string; prototype: object } } => typeof value === "object" && value !== null && typeof Reflect.get(value, "constructor") === "function";

const restrictProcess = (): void => {
  const stderrHandle: unknown = Reflect.get(process.stderr, "_handle");
  const pipe = isConstructed(stderrHandle) ? stderrHandle.constructor : undefined;
  if (pipe?.name !== "Pipe") throw new Error(`Warden's sandbox found stderr on ${pipe?.name ?? "no handle"}, not a Pipe, so it cannot lock raw sockets. Next action: spawn the sandbox child with stdio set to pipe.`);

  refuse(Socket.prototype, "connect", "socket connections");
  refuse(pipe.prototype, "connect", "socket connections");
  refuse(Server.prototype, "listen", "socket servers");
  refuse(Server.prototype, "_listen2", "socket servers");
  refuse(net, "_createServerHandle", "socket servers");
  refuse(pipe.prototype, "bind", "socket servers");
  refuse(pipe.prototype, "listen", "socket servers");
  refuse(process, "kill", "process signals");
  refuse(process, "_kill", "process signals");
  refuse(os, "setPriority", "process priorities");
  syncBuiltinESMExports();
};

export const sandboxTransport = (): Observable<SandboxTransport> => defer(() => {
  restrictProcess();

  const pause = new Int32Array(new SharedArrayBuffer(4));

  const { stringify } = JSON;
  const encode = Buffer.from.bind(Buffer);
  const writeReply = writeSync;
  const readInput = readSync;
  const block = Atomics.wait;

  const codeOf = (cause: unknown): unknown => (typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined);

  const send = (tag: string, value: unknown): void => {
    const line = encode(`${tag} ${stringify(value)}\n`);
    for (let at = 0; at < line.length; ) {
      try {
        at += writeReply(3, line, at);
      } catch (cause) {
        if (codeOf(cause) !== "EAGAIN") throw cause;
        block(pause, 0, 0, 1);
      }
    }
  };

  let buffered = Buffer.alloc(0);
  const chunk = Buffer.alloc(1 << 16);

  const nextLine = (): string | undefined => {
    for (;;) {
      const at = buffered.indexOf(10);
      if (at !== -1) {
        const line = buffered.subarray(0, at).toString("utf8");
        buffered = buffered.subarray(at + 1);
        return line;
      }
      let n: number;
      try {
        n = readInput(0, chunk, 0, chunk.length, null);
      } catch (cause) {
        if (codeOf(cause) !== "EAGAIN") throw cause;
        block(pause, 0, 0, 1);
        continue;
      }
      if (n === 0) return undefined;
      buffered = Buffer.concat([buffered, chunk.subarray(0, n)]);
    }
  };

  return of({ nextLine, send });
});
