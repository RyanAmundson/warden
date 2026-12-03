import { spawn } from "node:child_process";
import { defer, type Observable } from "rxjs";

export interface GitRecords {
  root: string;
  args: string[];
  environment: NodeJS.ProcessEnv;
  delimiter: string;
  receive: (record: string) => void;
  input?: string | undefined;
}

export const gitRecordScan = ({ root, args, environment, delimiter, receive, input }: GitRecords): Observable<string | undefined> => defer(async () => {
  const child = spawn("git", args, { cwd: root, env: environment, stdio: ["pipe", "pipe", "pipe"] });
  let error = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    if (error.length < 4096) error += chunk.slice(0, 4096 - error.length);
  });
  const completed = new Promise<string | undefined>((done) => {
    child.once("error", (cause) => done(cause.message));
    child.once("close", (code, signal) => done(code === 0 ? undefined : error.trim() || `git stopped with ${signal ?? `exit ${code}`}`));
  });
  const written = new Promise<void>((resolve, reject) => {
    child.stdin.once("error", reject);
    child.stdin.end(input, resolve);
  });
  const inputError = written.catch((cause: NodeJS.ErrnoException) => cause);
  try {
    let remainder = "";
    const out: AsyncIterable<string> = child.stdout.setEncoding("utf8");
    for await (const chunk of out) {
      const rows = (remainder + chunk).split(delimiter);
      const last = rows.pop();
      if (last === undefined) throw new Error(`git ${args.join(" ")} returned a chunk that splits into no records`);
      remainder = last;
      for (const line of rows) receive(line);
    }
    if (remainder !== "") receive(remainder);
  } catch (cause) {
    child.kill();
    await completed;
    throw cause;
  }
  return (await completed) ?? (await inputError)?.message;
});
