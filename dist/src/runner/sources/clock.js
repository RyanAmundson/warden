import { defer, interval, map, of, timer, zip } from "rxjs";
export const clockTicks = (periodMs) => interval(periodMs);
export const afterDelay = (ms) => timer(ms);
export const wallTime = () => defer(() => of(Date.now()));
export const monotonicTime = () => defer(() => of(performance.now()));
export const threadCpuTime = () => defer(() => {
    const { user, system } = process.threadCpuUsage();
    return of((user + system) / 1000);
});
export const workTime = (cpuTime) => (cpuTime === true ? threadCpuTime() : monotonicTime());
export const cpuShareSince = (start) => zip(monotonicTime(), threadCpuTime()).pipe(map(([wall, cpu]) => Math.min(1, (cpu - start.cpu) / Math.max(wall - start.wall, Number.EPSILON))));
