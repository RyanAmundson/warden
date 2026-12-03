import { fork } from "node:child_process";
import { defer } from "rxjs";
export const reviewDispatch = (work) => defer(async () => {
    const child = fork(new URL("../worker.js", import.meta.url), [], { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], execArgv: [] });
    try {
        await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.send(work, (error) => error ? reject(error) : resolve());
        });
    }
    finally {
        child.unref();
        child.channel?.unref();
    }
});
