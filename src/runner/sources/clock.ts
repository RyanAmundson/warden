import { type Observable, defer, interval, map, of, timer, zip } from "rxjs";

export const clockTicks = (periodMs: number): Observable<number> => interval(periodMs);

export const afterDelay = (ms: number): Observable<number> => timer(ms);

export const wallTime = (): Observable<number> => defer(() => of(Date.now()));

export const monotonicTime = (): Observable<number> => defer(() => of(performance.now()));

export const threadCpuTime = (): Observable<number> => defer(() => {
  const { user, system } = process.threadCpuUsage();
  return of((user + system) / 1000);
});

export const workTime = (cpuTime: boolean | undefined): Observable<number> => (cpuTime === true ? threadCpuTime() : monotonicTime());

export const cpuShareSince = (start: { wall: number; cpu: number }): Observable<number> =>
  zip(monotonicTime(), threadCpuTime()).pipe(map(([wall, cpu]) => Math.min(1, (cpu - start.cpu) / Math.max(wall - start.wall, Number.EPSILON))));
