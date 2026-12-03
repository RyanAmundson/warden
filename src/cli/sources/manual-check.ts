import { spawn } from "node:child_process";
import { Observable } from "rxjs";

export const manualCheck = (entry: string, base: string, project: string): Observable<void> =>
  new Observable((subscriber) => {
    const child = spawn(process.execPath, [entry, "check", "--base", base, "--trigger", "manual"], { cwd: project, stdio: "ignore" });
    child.once("error", (error) => subscriber.error(error));
    child.once("close", () => subscriber.complete());
    return () => { if (child.exitCode === null && child.signalCode === null) child.kill(); };
  });
