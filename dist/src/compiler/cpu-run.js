import { LoadStopped } from "../adapters/module-loading.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { runGuardrails } from "../runner/run.js";
import { monotonicTime } from "../runner/sources/clock.js";
export const HANG_MS = 600_000;
export class DidNotFinish extends Error {
    constructor(id, hangMs) {
        super(`Guardrail ${id} did not finish within ${hangMs / 1000} seconds by the clock, so Warden stopped it.`);
    }
}
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
export const waitWarning = ({ guardrail, budgetMs, cpuMs, clockMs }) => clockMs > budgetMs && cpuMs <= budgetMs
    ? `Guardrail ${guardrail} took ${seconds(clockMs)} by the clock on an example, over its ${seconds(budgetMs)} budget, and ${seconds(cpuMs)} of CPU time. Either this computer is busy or the rule waits. Next action: if this repeats, find what ${guardrail} waits for.`
    : undefined;
export async function runOnCpuTime(set, g, files, { ctx, hangMs = HANG_MS }) {
    const start = readSnapshot(monotonicTime());
    const hang = AbortSignal.timeout(hangMs);
    const signal = ctx.signal === undefined ? hang : AbortSignal.any([ctx.signal, hang]);
    try {
        const results = await runGuardrails(set, [g], files, { ...ctx, cpuTime: true, hangMs, signal });
        return { results, clockMs: readSnapshot(monotonicTime()) - start };
    }
    catch (cause) {
        if (cause instanceof LoadStopped)
            throw new DidNotFinish(g.id, cause.afterMs);
        if (hang.aborted && ctx.signal?.aborted !== true)
            throw new DidNotFinish(g.id, hangMs);
        throw cause;
    }
}
