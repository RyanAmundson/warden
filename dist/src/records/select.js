import { ruleSplits } from "./splits.js";
export function matchesRule(practice, guardrail, id) {
    if (practice.id === id || guardrail.id === id)
        return true;
    const split = ruleSplits.get(id);
    return split?.pack === practice.pack && split.practice === practice.id && Object.hasOwn(split.replacements, guardrail.id);
}
