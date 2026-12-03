import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { type Observable, defer, finalize, from } from "rxjs";
import { RecordError } from "../../records/load.js";

const exec = promisify(execFile);

async function readHeader(root: string, oid: string, size: number, options: { env: NodeJS.ProcessEnv; signal: AbortSignal }): Promise<string> {
  const child = spawn("git", ["cat-file", "blob", oid], { cwd: root, ...options, stdio: ["ignore", "pipe", "ignore"] });
  const header = Buffer.alloc(size);
  let length = 0;
  let stopped = false;
  const completed = new Promise<boolean>((done) => {
    child.once("error", () => done(false));
    child.once("close", (code, signal) => done(code === 0 || (stopped && (signal === "SIGTERM" || signal === "SIGPIPE"))));
  });
  try {
    const out: AsyncIterable<Buffer> = child.stdout;
    for await (const chunk of out) {
      length += chunk.copy(header, length, 0, size - length);
      if (length === size) {
        stopped = child.kill();
        break;
      }
    }
  } finally {
    if (length < size && child.exitCode === null && child.signalCode === null) child.stdout.resume();
    if (!await completed) throw new RecordError(root, "", `Git could not read blob ${oid}. Next action: verify the comparison commit is available locally, then rerun the check.`);
  }
  return header.toString("utf8", 0, length);
}

export function blobPrefix(root: string, oid: string, size: number, environment: NodeJS.ProcessEnv): Observable<string> {
  return defer(() => {
    const abort = new AbortController();
    return from(readHeader(root, oid, size, { env: environment, signal: abort.signal })).pipe(finalize(() => abort.abort()));
  });
}

export function enrolledBlob(root: string, spec: string, environment: NodeJS.ProcessEnv): Observable<Buffer> {
  return defer(() => {
    const abort = new AbortController();
    const read = exec("git", ["cat-file", "blob", spec], { cwd: root, env: environment, encoding: "buffer", maxBuffer: 256 * 1024 * 1024, signal: abort.signal });
    return from(read.then(({ stdout }) => stdout)).pipe(finalize(() => abort.abort()));
  });
}
