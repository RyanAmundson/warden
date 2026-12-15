import { useCallback, useSyncExternalStore } from "react";
import { createWatch } from "@angular/core/primitives/signals";

const watchSignal = (read, changed) => {
  let started = false;
  const watch = createWatch(() => {
    read();
    if (started) changed();
    started = true;
  }, (pending) => queueMicrotask(() => pending.run()), false);
  watch.notify();
  return () => watch.destroy();
};

export const useSignal = (read) => {
  const subscribe = useCallback((changed) => watchSignal(read, changed), [read]);
  return useSyncExternalStore(subscribe, read, read);
};
