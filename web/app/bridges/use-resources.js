import { useMemo } from "react";
import { computed } from "@angular/core";
import { useSignal } from "./use-signal.js";
import { resource } from "../store/resources.js";

export const useResources = (paths) => {
  const key = paths.join("\n");
  const read = useMemo(() => {
    const states = paths.map(resource);
    return computed(() => states.map((state) => state()));
  }, [key]);
  return useSignal(read);
};
