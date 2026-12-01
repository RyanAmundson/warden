const nameOf = (member) => (member.computed ? undefined : member.key.type === "Identifier" ? member.key.name : member.key.type === "Literal" ? String(member.key.value) : undefined);

const isPrivate = (node) => node.accessibility === "private" && (node.decorators ?? []).length === 0;

const declared = (body) => {
  const found = new Map();
  for (const member of body.body) {
    if ((member.type === "PropertyDefinition" || member.type === "MethodDefinition") && isPrivate(member) && member.kind !== "constructor" && member.kind !== "set") {
      const name = nameOf(member);
      if (name !== undefined && !found.has(name)) found.set(name, member);
    }
    if (member.type !== "MethodDefinition" || member.kind !== "constructor") continue;
    for (const parameter of member.value.params) {
      if (parameter.type !== "TSParameterProperty" || !isPrivate(parameter)) continue;
      const id = parameter.parameter.type === "AssignmentPattern" ? parameter.parameter.left : parameter.parameter;
      if (id.type === "Identifier" && !found.has(id.name)) found.set(id.name, parameter);
    }
  }
  return found;
};

const onlyWritten = (member) => {
  const at = member.parent;
  return at.type === "AssignmentExpression" && at.operator === "=" && at.left === member && at.parent.type === "ExpressionStatement";
};

const reads = (id) => {
  const at = id.parent;
  if (at.type === "MemberExpression") return at.property === id && !onlyWritten(at);
  if (at.type === "TSQualifiedName") return at.right === id;
  return at.type === "Property" && at.key === id && !at.computed && at.parent.type === "ObjectPattern";
};

const unusedPrivate = {
  meta: {
    type: "problem",
    schema: [{ type: "object" }],
    messages: { unused: "Private member {{name}} is never read in its class. Delete {{name}}." },
  },
  create(context) {
    return {
      ClassBody(body) {
        const members = declared(body);
        if (members.size === 0) return;
        const keys = context.sourceCode.visitorKeys;
        const visit = (node) => {
          if (node.type === "Identifier" && reads(node)) members.delete(node.name);
          if (node.type === "Literal" && typeof node.value === "string" && (node.parent.type !== "PropertyDefinition" && node.parent.type !== "MethodDefinition" || node.parent.key !== node)) members.delete(node.value);
          for (const key of keys[node.type] ?? []) for (const child of [node[key]].flat()) if (child) visit(child);
        };
        visit(body);
        for (const [name, node] of members) {
          if (node.type === "TSParameterProperty" && context.sourceCode.getDeclaredVariables(node.parent).some((v) => v.name === name && v.references.some((r) => r.isRead()))) members.delete(name);
        }
        for (const [name, node] of members) context.report({ node, messageId: "unused", data: { name } });
      },
    };
  },
};

export default { "unused-private": unusedPrivate };
