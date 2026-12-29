import { computed, signal } from "@angular/core";
import { currentRoute } from "./route.js";

const pointed = signal(undefined);

export const held = computed(() => pointed() ?? currentRoute().project);

export const hold = (project) => pointed.set(project);

export const release = (project) => pointed.update((now) => (now === project ? undefined : now));
