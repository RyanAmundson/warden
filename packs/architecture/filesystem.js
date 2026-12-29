const filesystemWrites = new Set([
  "appendFile", "chmod", "chown", "createWriteStream", "fchmod", "fchown", "fdatasync", "fsync",
  "ftruncate", "futimes", "lchmod", "lchown", "link", "lutimes", "mkdir", "mkdtemp", "mkdtempDisposable", "rename", "rm",
  "rmdir", "symlink", "truncate", "unlink", "utimes", "write", "writeFile", "writev",
]);

const isWrite = (name) => typeof name === "string" && filesystemWrites.has(name.replace(/Sync$/, ""));

const filesystemReads = new Set([
  "access", "close", "exists", "fstat", "lstat", "read", "readdir",
  "readlink", "realpath", "stat",
]);

const isRead = (name) => name === "watch" || filesystemReads.has(name.replace(/Sync$/, ""));

function readFlags(context, flags) {
  if (!flags) return false;
  if (flags.type === "Literal") return flags.value === "r" || flags.value === "rs";
  if (flags.type === "ConditionalExpression") return readFlags(context, flags.consequent) && readFlags(context, flags.alternate);
  if (flags.type === "BinaryExpression" && flags.operator === "|") return readFlags(context, flags.left) && readFlags(context, flags.right);
  return readConstant(context, flags);
}

function readConstant(context, flags) {
  if (flags.type !== "MemberExpression" || flags.computed || flags.object.type !== "Identifier") return false;
  if (!["O_RDONLY", "O_NOFOLLOW", "O_NONBLOCK"].includes(flags.property.name)) return false;
  for (let scope = context.sourceCode.getScope(flags); scope; scope = scope.upper) {
    const binding = scope.set.get(flags.object.name);
    if (!binding) continue;
    const def = binding.defs[0]?.node;
    return def?.type === "ImportNamespaceSpecifier" && def.parent.source.value === "node:constants";
  }
  return false;
}

function safeOptions(options) {
  if (!options) return true;
  if (options.type === "Literal") return typeof options.value === "string";
  if (options.type !== "ObjectExpression") return false;
  return options.properties.every((p) => p.type === "Property" && !p.computed &&
    ["encoding", "start", "end", "signal", "highWaterMark"].includes(p.key.name ?? p.key.value));
}

function readOptions(context, entry) {
  const uses = context.sourceCode.getDeclaredVariables(entry)[0]?.references;
  return uses?.every(({ identifier }) => {
    const call = identifier.parent;
    return call.type === "CallExpression" && call.callee === identifier &&
      !call.arguments.some((arg) => arg.type === "SpreadElement") && safeOptions(call.arguments[1]);
  });
}

// Check the actual imported binding, including aliases. Unknown uses and escaping handles to open fail closed.
function directionalImport(context, entry, write) {
  if (entry.importKind === "type") return true;
  if (entry.type !== "ImportSpecifier") return false;
  const name = entry.imported.name ?? entry.imported.value;
  if (!write && ["readFile", "readFileSync", "createReadStream"].includes(name)) return readOptions(context, entry);
  if (name !== "open" && name !== "openSync") {
    return write ? isWrite(name) : isRead(name);
  }
  return directionalOpen(context, entry, write);
}

function directionalOpen(context, entry, write) {
  const uses = context.sourceCode.getDeclaredVariables(entry)[0]?.references;
  return !!uses?.length && uses.every(({ identifier }) => {
    const call = identifier.parent;
    if (call.type !== "CallExpression" || call.callee !== identifier) return false;
    const flags = call.arguments[1];
    return write ? flags?.type === "Literal" && ["w", "wx", "a", "ax"].includes(flags.value) : readFlags(context, flags);
  });
}

export function filesystemImport(context, node, specifier, write) {
  if (!/^(?:node:)?fs(?:\/promises)?$/.test(specifier)) return false;
  if (node.type === "ImportDeclaration") return node.specifiers.length > 0 && node.specifiers.every((entry) =>
    directionalImport(context, entry, write));
  if (!write) return false;
  if (node.type !== "CallExpression" && node.type !== "ImportExpression") return false;
  const expression = node.parent.type === "AwaitExpression" ? node.parent : node;
  const binding = expression.parent;
  return binding.type === "VariableDeclarator" && binding.init === expression && writeOnlyBinding(binding.id);
}

function writeOnlyBinding(pattern) {
  return pattern.type === "ObjectPattern" && pattern.properties.length > 0 && pattern.properties.every((entry) =>
    entry.type === "Property" && !entry.computed && isWrite(entry.key.name ?? entry.key.value));
}
