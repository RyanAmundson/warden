import { Observable } from "rxjs";

interface DashboardEvent {
  type: string;
  data?: string | undefined;
  open: boolean;
  closed: boolean;
}

export const dashboardEvents = (url: string): Observable<DashboardEvent> => new Observable((subscriber) => {
  const stream = new EventSource(url);
  for (const type of ["open", "error", "evidence", "tamper", "alerts", "projects", "heartbeat"]) {
    stream.addEventListener(type, (event) => subscriber.next({
      type, data: "data" in event && typeof event.data === "string" ? event.data : undefined, open: stream.readyState === EventSource.OPEN, closed: stream.readyState === EventSource.CLOSED,
    }));
  }
  return () => stream.close();
});
