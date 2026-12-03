import { execFile, type ExecFileOptions } from "node:child_process";
import { Observable } from "rxjs";

export const commandReply = (file: string, args: string[], options: ExecFileOptions, input?: string): Observable<{ stdout: string; stderr: string }> =>
  new Observable((subscriber) => {
    const child = execFile(file, args, { ...options, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) subscriber.error(Object.assign(error, { stdout, stderr }));
      else {
        subscriber.next({ stdout, stderr });
        subscriber.complete();
      }
    });
    if (input !== undefined) {
      child.stdin?.on("error", (error) => subscriber.error(error));
      child.stdin?.end(input);
    }
    return () => { if (child.exitCode === null && child.signalCode === null) child.kill(); };
  });
