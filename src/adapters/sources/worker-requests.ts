import { parentPort } from "node:worker_threads";
import { Observable } from "rxjs";

export const workerRequests = <T>(): Observable<{ request: T; reply: (value: unknown) => void }> =>
  new Observable((subscriber) => {
    if (parentPort === null) { subscriber.complete(); return; }
    const port = parentPort;
    const receive = (request: T): void => subscriber.next({ request, reply: (value) => port.postMessage(value) });
    port.on("message", receive);
    return () => { port.off("message", receive); };
  });
