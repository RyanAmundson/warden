import { fork } from "node:child_process";
import { defer, type Observable } from "rxjs";
import type { Work } from "../worker.js";

export const reviewDispatch = (work: Work): Observable<void> => defer(async () => {
  const child = fork(new URL("../worker.js", import.meta.url), [], { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], execArgv: [] });
  try {
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.send(work, (error) => error ? reject(error) : resolve());
    });
  } finally {
    child.unref();
    child.channel?.unref();
  }
});
