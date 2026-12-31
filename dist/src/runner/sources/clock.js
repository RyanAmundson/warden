import { defer, interval, of, timer } from "rxjs";
export const clockTicks = (periodMs) => interval(periodMs);
export const afterDelay = (ms) => timer(ms);
export const wallTime = () => defer(() => of(Date.now()));
export const monotonicTime = () => defer(() => of(performance.now()));
