import type { Practice } from "./types.js";

export const matchesPracticeId = (practice: Practice, id: string): boolean =>
  practice.id === id || (id === "review-gate" && practice.pack === "review" && practice.id === "review-gate-first");
