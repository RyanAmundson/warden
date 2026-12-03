import type { Guardrail, Practice } from "./types.js";
import { ruleSplits } from "./splits.js";

export function matchesRule(practice: Practice, guardrail: Guardrail, id: string): boolean {
  if (practice.id === id || guardrail.id === id) return true;
  const split = ruleSplits.get(id);
  return split?.pack === practice.pack && split.practice === practice.id && Object.hasOwn(split.replacements, guardrail.id);
}
