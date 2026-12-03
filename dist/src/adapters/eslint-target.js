const namespace = "warden-target-evidence";
export const probeId = (id) => `${namespace}/${id}`;
export const isProbe = (id) => id?.startsWith(namespace + "/") === true;
const probe = {
    meta: { schema: [{ type: "string" }], messages: { found: "Matched a rule target." } },
    create(context) {
        let found = false;
        return { [String(context.options[0])](node) {
                if (!found)
                    context.report({ node, messageId: "found" });
                found = true;
            } };
    },
};
export function targetPlugin(entries) {
    const ids = entries.flatMap((entry) => Object.keys(entry.rules ?? {}).filter(isProbe));
    return { [namespace]: { rules: Object.fromEntries(ids.map((id) => [id.slice(namespace.length + 1), probe])) } };
}
