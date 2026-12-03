import { setImmediate as yieldToEvents } from "node:timers/promises";
import { type Observable, defer, interval, of, timer } from "rxjs";

export const clockTicks = (periodMs: number): Observable<number> => interval(periodMs);

export const afterDelay = (ms: number): Observable<number> => timer(ms);

export const nextEventLoopTurn = (): Observable<void> => defer(() => yieldToEvents());

export const wallTime = (): Observable<number> => defer(() => of(Date.now()));

export const monotonicTime = (): Observable<number> => defer(() => of(performance.now()));
