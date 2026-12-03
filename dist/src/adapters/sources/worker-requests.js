import { parentPort } from "node:worker_threads";
import { Observable } from "rxjs";
export const workerRequests = () => new Observable((subscriber) => {
    if (parentPort === null) {
        subscriber.complete();
        return;
    }
    const port = parentPort;
    const receive = (request) => subscriber.next({ request, reply: (value) => port.postMessage(value) });
    port.on("message", receive);
    return () => { port.off("message", receive); };
});
