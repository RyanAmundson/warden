import { firstValueFrom } from "rxjs";
import { snapshot } from "../src/io/bridges/snapshot.ts";
import { httpResponse } from "../src/io/sources/http-response.ts";
import { wallTime } from "../src/runner/sources/clock.ts";
export { afterDelay, clockTicks } from "../src/runner/sources/clock.ts";
export { dashboardEvents } from "../src/io/sources/dashboard-events.ts";

export const currentTime = () => snapshot(wallTime());
export const request = (url, options) => firstValueFrom(httpResponse(url, options));
import { computed, signal } from "@angular/core";

export { computed } from "@angular/core";

export function signalFields(initial) {
  const fields = {};
  for (const [name, value] of Object.entries(initial)) {
    const field = signal(value);
    Object.defineProperty(fields, name, { enumerable: true, get: field, set: field.set });
  }
  return fields;
}

export function heartbeatClock(start) {
  const offline = signal(false);
  const lastBeat = signal(start);
  const sampledAt = signal(start);
  const age = computed(() => sampledAt() - lastBeat());
  return {
    lost: offline.asReadonly(),
    disconnected() { offline.set(true); },
    recovered() { offline.set(false); },
    received(at) { lastBeat.set(at); },
    isStale(at, threshold) {
      sampledAt.set(at);
      return age() > threshold;
    },
  };
}
