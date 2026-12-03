import { setImmediate as yieldToEvents } from "node:timers/promises";
import { defer } from "rxjs";
export const nextEventLoopTurn = () => defer(() => yieldToEvents());
