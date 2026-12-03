import { computed, signal } from "@angular/core";

export function heartbeatClock(start) {
  const lastBeat = signal(start);
  const sampledAt = signal(start);
  const age = computed(() => sampledAt() - lastBeat());
  return {
    received(at) { lastBeat.set(at); },
    isStale(at, threshold) {
      sampledAt.set(at);
      return age() > threshold;
    },
  };
}
