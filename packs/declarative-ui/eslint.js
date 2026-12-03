const FUNCTIONS = new Set(["FunctionExpression", "ArrowFunctionExpression"]);

const calledName = (call) => {
  if (call?.type !== "CallExpression") return undefined;
  if (call.callee.type === "Identifier") return call.callee.name;
  return call.callee.type === "MemberExpression" && !call.callee.computed ? call.callee.property.name : undefined;
};

const inEffectBody = (call) => {
  let at = call.parent;
  if (at.type === "ExpressionStatement") at = at.parent.type === "BlockStatement" ? at.parent.parent : undefined;
  return at !== undefined && FUNCTIONS.has(at.type) && /^use(Layout)?Effect$/.test(calledName(at.parent) ?? "") && at.parent.arguments[0] === at;
};

const variableOf = (scope, name) => {
  for (let at = scope; at !== null; at = at.upper) {
    const found = at.set.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
};

const setsState = (context, id) => {
  if (/^set(?!Timeout|Interval|Immediate)[A-Z]/.test(id.name)) return true;
  return variableOf(context.sourceCode.getScope(id), id.name)?.defs.some(({ node }) =>
    node.type === "VariableDeclarator" && node.id.type === "ArrayPattern" && node.id.elements[1]?.type === "Identifier" && node.id.elements[1].name === id.name &&
    /^use(State|Reducer)$/.test(calledName(node.init) ?? "")) ?? false;
};

const setInEffect = {
  meta: {
    type: "problem",
    schema: [{ type: "object" }],
    messages: { set: "A react-effect never sets view-state directly. Compute the value while rendering, or with useMemo." },
  },
  create(context) {
    return {
      "CallExpression[callee.type='Identifier']"(node) {
        if (inEffectBody(node) && setsState(context, node.callee)) context.report({ node, messageId: "set" });
      },
    };
  },
};

const QUERIES = new Set(["querySelector", "querySelectorAll", "getElementById", "getElementsByClassName", "getElementsByTagName"]);
const MARKUP = new Set(["innerHTML", "outerHTML", "className"]);
const CLASS_LIST = new Set(["add", "remove", "toggle", "replace"]);
const ATTRIBUTES = new Set(["setAttribute", "removeAttribute", "toggleAttribute"]);

const nameOf = (member) => (member.computed ? (member.property.type === "Literal" ? member.property.value : undefined) : member.property.name);

const isDocument = (node) => (node.type === "Identifier" && node.name === "document") ||
  (node.type === "MemberExpression" && nameOf(node) === "document" && node.object.type === "Identifier" && ["window", "globalThis", "self"].includes(node.object.name));

const isPlainObject = (context, node) => node.type === "Identifier" &&
  (variableOf(context.sourceCode.getScope(node), node.name)?.defs.some((d) => d.node.type === "VariableDeclarator" && d.node.init?.type === "ObjectExpression") ?? false);

const domQueries = {
  meta: { type: "problem", schema: [{ type: "object" }], messages: { query: "Read view elements through the framework instead of querying the document." } },
  create(context) {
    return { MemberExpression(node) {
      if (isDocument(node.object) && QUERIES.has(nameOf(node))) context.report({ node, messageId: "query" });
    } };
  },
};

const domWrites = {
  meta: {
    type: "problem",
    schema: [{ type: "object" }],
    messages: { dom: "A view changes the DOM only by rendering. Render the markup or className from state." },
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: "dom" });
    return {
      "AssignmentExpression[left.type='MemberExpression']"({ left }) {
        if (MARKUP.has(nameOf(left)) && !isPlainObject(context, left.object)) report(left);
      },
      "CallExpression[callee.type='MemberExpression']"(node) {
        const name = nameOf(node.callee);
        const { object } = node.callee;
        if (name === "insertAdjacentHTML" || (CLASS_LIST.has(name) && object.type === "MemberExpression" && nameOf(object) === "classList") ||
          (ATTRIBUTES.has(name) && node.arguments[0]?.type === "Literal" && node.arguments[0].value === "class")) report(node);
      },
    };
  },
};

export default { "set-in-effect": setInEffect, "dom-queries": domQueries, "dom-writes": domWrites };
