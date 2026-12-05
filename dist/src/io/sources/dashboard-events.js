import { Observable } from "rxjs";
export const dashboardEvents = (url) => new Observable((subscriber) => {
    const stream = new EventSource(url);
    for (const type of ["open", "error", "evidence", "tamper", "alerts", "projects", "heartbeat"]) {
        stream.addEventListener(type, (event) => subscriber.next({
            type, data: "data" in event && typeof event.data === "string" ? event.data : undefined, open: stream.readyState === EventSource.OPEN, closed: stream.readyState === EventSource.CLOSED,
        }));
    }
    return () => stream.close();
});
