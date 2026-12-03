import type { ESLint, Linter, Rule } from "eslint";

const namespace = "warden-target-evidence";

export const probeId = (id: string): string => `${namespace}/${id}`;
export const isProbe = (id: string | null): boolean => id?.startsWith(namespace + "/") === true;

const probe: Rule.RuleModule = {
  meta: { schema: [{ type: "string" }], messages: { found: "Matched a rule target." } },
  create(context) {
    let found = false;
    return { [String(context.options[0])](node: import("estree").Node) {
      if (!found) context.report({ node, messageId: "found" });
      found = true;
    } };
  },
};

export function targetPlugin(entries: Linter.Config[]): Record<string, ESLint.Plugin> {
  const ids = entries.flatMap((entry) => Object.keys(entry.rules ?? {}).filter(isProbe));
  return { [namespace]: { rules: Object.fromEntries(ids.map((id) => [id.slice(namespace.length + 1), probe])) } };
}
