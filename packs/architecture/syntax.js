const REACHES = new Map([["setTimeout", "clock"], ["setInterval", "clock"], ["setImmediate", "clock"], ["fetch", "network"], ["XMLHttpRequest", "network"], ["WebSocket", "network"]]);
const HOSTS = new Set(["globalThis", "window", "self", "global"]);
const CLOCK_READERS = new Map([["Date", "now"], ["performance", "now"]]);

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

export const staticText = (node) => {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return undefined;
};

export const allTypes = (specifiers, key) => specifiers.length > 0 && specifiers.every((s) => s[key] === "type");

export const listed = (specifier, names) => names.some((name) => [name, `node:${name}`].some((n) => specifier === n || specifier.startsWith(`${n}/`)));

const inTypePosition = (node) => {
  for (let at = node.parent; at !== undefined && at !== null; at = at.parent) if (at.type === "TSTypeQuery") return true;
  return false;
};

export const propertyName = (member) => {
  if (member.type !== "MemberExpression") return undefined;
  if (!member.computed && member.property.type === "Identifier") return member.property.name;
  return staticText(member.property);
};

const rightOfInstanceof = (id) => id.parent.type === "BinaryExpression" && id.parent.operator === "instanceof" && id.parent.right === id;

export const inValueType = (reference) => reference.isTypeReference || inTypePosition(reference.identifier) || rightOfInstanceof(reference.identifier);

export const reachOf = (id, member) => {
  if (REACHES.has(id.name)) return { node: id, name: id.name, kind: REACHES.get(id.name) };
  if (HOSTS.has(id.name) && REACHES.has(member)) return { node: id.parent, name: `${id.name}.${member}`, kind: REACHES.get(member) };
  return undefined;
};

export const clockReadOf = (id, member) => {
  if (CLOCK_READERS.has(id.name) && member === CLOCK_READERS.get(id.name)) return { node: id.parent, name: `${id.name}.${member}` };
  if (id.name !== "Date") return undefined;
  const parent = id.parent;
  if (parent.type === "NewExpression" && parent.callee === id && parent.arguments.length === 0) return { node: parent, name: "new Date()" };
  if (parent.type === "CallExpression" && parent.callee === id) return { node: parent, name: "Date()" };
  return undefined;
};

export const returnsObservable = (fn) => {
  const type = fn.returnType?.typeAnnotation;
  if (type?.type !== "TSTypeReference") return false;
  return type.typeName.type === "Identifier" ? type.typeName.name === "Observable" : type.typeName.right?.name === "Observable";
};

const isData = (node) => {
  if (node.type === "Literal") return true;
  if (node.type === "TemplateLiteral") return node.expressions.length === 0;
  if (node.type === "UnaryExpression") return isData(node.argument);
  if (node.type === "ArrayExpression") return node.elements.every((e) => e !== null && isData(e));
  if (node.type === "ObjectExpression") return node.properties.every((p) => p.type === "Property" && !p.computed && isData(p.value));
  return ["TSAsExpression", "TSSatisfiesExpression"].includes(node.type) && isData(node.expression);
};

const isFunction = (d) => d.id.type === "Identifier" && d.init !== null && FUNCTIONS.has(d.init.type);

export const localFunctions = (program) => {
  const found = new Map();
  for (const statement of program.body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type === "FunctionDeclaration" && declaration.id !== null) found.set(declaration.id.name, declaration);
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const d of declaration.declarations) if (isFunction(d)) found.set(d.id.name, d.init);
  }
  return found;
};

export const shapeComplaint = (node, value) => {
  if (FUNCTIONS.has(value.type)) return returnsObservable(value) ? undefined : { node: value, messageId: "returns" };
  if (value.type === "ClassDeclaration" || value.type === "ClassExpression") return { node, messageId: "class" };
  if (value.type === "TSEnumDeclaration" && value.declare !== true) return { node, messageId: "enum" };
  return undefined;
};

export const aliasComplaint = (node, value) => {
  if (value.type === "Identifier" || value.type === "MemberExpression") return { node, messageId: "alias" };
  if ((value.type === "ObjectExpression" || value.type === "ArrayExpression") && !isData(value)) return { node, messageId: "object" };
  return undefined;
};

export const namedTypeOf = (node) => {
  const annotation = node.id.typeAnnotation?.typeAnnotation ?? (node.init?.type === "TSSatisfiesExpression" ? node.init.typeAnnotation : undefined);
  if (annotation?.type !== "TSTypeReference") return undefined;
  const { typeName } = annotation;
  return { name: typeName.type === "Identifier" ? typeName.name : typeName.left?.name };
};
