import { execFile } from "node:child_process";
import { join } from "node:path";
import { Observable, defer } from "rxjs";
import type { Detection } from "../../runner/daemon-state.js";

export interface Sample {
  pressure: string;
  skipped: number;
  processes: { pid: number; project: string; root: string; owner: string; tool: string; target: string; mib: number; missing: boolean }[];
  alerts: (Detection & { pids: number[] })[];
}

export type ResourceReport = Partial<Sample> & { status: string; at?: string; projects?: string[] };

export function sampleResources(python: string, root: string, roots: Record<string, string>): Observable<Sample & { at: string }> {
  return new Observable((subscriber) => {
    const child = execFile(python, ["-I", "-B", join(root, "bin/warden-resources.py")],
      { timeout: 5000, maxBuffer: 524288, cwd: root }, (error, stdout) => {
        if (error) return subscriber.error(new Error("Resource sampling failed. Check macOS, the Python path and psutil."));
        try {
          subscriber.next({ ...JSON.parse(stdout), at: new Date().toISOString() });
          subscriber.complete();
        } catch (cause) {
          subscriber.error(cause);
        }
      });
    child.stdin?.on("error", () => subscriber.error(new Error("Could not send project roots to the sampler.")));
    child.stdin?.end(JSON.stringify(roots));
    return () => { if (child.exitCode === null && child.signalCode === null) child.kill(); };
  });
}

export const readResources = (port: number): Observable<ResourceReport> => defer(async () => {
  const response = await fetch("http://127.0.0.1:" + port + "/api/resources", { signal: AbortSignal.timeout(3000), redirect: "error" });
  if (!response.ok) throw new Error("Resource report unavailable. Check the installed daemon version.");
  return JSON.parse(await response.text());
});
