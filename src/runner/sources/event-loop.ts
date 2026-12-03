import { setImmediate as yieldToEvents } from "node:timers/promises";
import { defer, type Observable } from "rxjs";

export const nextEventLoopTurn = (): Observable<void> => defer(() => yieldToEvents());
