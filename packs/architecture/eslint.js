import { relative, sep } from "node:path";
import { allTypes, aliasComplaint, clockReadOf, inValueType, listed, localFunctions, namedTypeOf, propertyName, reachOf, returnsObservable, shapeComplaint, staticText } from "./syntax.js";
import { groupOf, isCompositionRoot, resolveFrom, sameModule, stem } from "./groups.js";

const meta = (messages) => ({ type: "problem", schema: [{ type: "object" }], messages });

const fileOf = (context) => relative(context.cwd, context.filename).split(sep).join("/");

const settingsOf = (context) => context.options[0].settings;

const references = (visit) => ({
  ImportDeclaration(node) {
    visit(node, node.source.value, node.importKind === "type" || allTypes(node.specifiers, "importKind"));
  },
  ExportAllDeclaration(node) {
    visit(node, node.source.value, node.exportKind === "type");
  },
  ExportNamedDeclaration(node) {
    if (node.source !== null) visit(node, node.source.value, node.exportKind === "type" || allTypes(node.specifiers, "exportKind"));
  },
  ImportExpression(node) {
    const text = staticText(node.source);
    if (text !== undefined) visit(node, text, false);
  },
  CallExpression(node) {
    if (node.callee.type !== "Identifier" || node.callee.name !== "require") return;
    const text = staticText(node.arguments[0]);
    if (text !== undefined) visit(node, text, false);
  },
  TSImportEqualsDeclaration(node) {
    if (node.moduleReference.type === "TSExternalModuleReference") visit(node, node.moduleReference.expression.value, node.importKind === "type");
  },
});

const SINK = /(^|\/)sinks(\/|$)/;
const SOURCE = /(^|\/)sources(\/|$)/;

const filesystemWrites = new Set([
  "appendFile", "chmod", "chown", "copyFile", "cp", "createWriteStream", "fchmod", "fchown", "fdatasync", "fsync",
  "ftruncate", "futimes", "lchmod", "lchown", "link", "lutimes", "mkdir", "mkdtemp", "mkdtempDisposable", "rename", "rm",
  "rmdir", "symlink", "truncate", "unlink", "utimes", "write", "writeFile", "writev",
]);

const isWrite = (name) => typeof name === "string" && filesystemWrites.has(name.replace(/Sync$/, ""));

function writeOnlyFilesystemImport(node, specifier) {
  if (!/^(?:node:)?fs(?:\/promises)?$/.test(specifier)) return false;
  if (node.type === "ImportDeclaration") return node.specifiers.length > 0 && node.specifiers.every((entry) =>
    entry.importKind === "type" || entry.type === "ImportSpecifier" && isWrite(entry.imported.name ?? entry.imported.value));
  if (node.type !== "CallExpression" && node.type !== "ImportExpression") return false;
  const expression = node.parent.type === "AwaitExpression" ? node.parent : node;
  const binding = expression.parent;
  return binding.type === "VariableDeclarator" && binding.init === expression && writeOnlyBinding(binding.id);
}

function writeOnlyBinding(pattern) {
  return pattern.type === "ObjectPattern" && pattern.properties.length > 0 && pattern.properties.every((entry) =>
    entry.type === "Property" && !entry.computed && isWrite(entry.key.name ?? entry.key.value));
}

const worldModules = {
  meta: meta({ world: "{{name}} reaches the world. Move reads into an Observable source and filesystem writes into a sink with named write-only imports." }),
  create(context) {
    const settings = settingsOf(context);
    const file = fileOf(context);
    if (isCompositionRoot(file, settings)) return {};
    return references((node, specifier, typeOnly) => {
      if (SINK.test(file) && writeOnlyFilesystemImport(node, specifier)) return;
      if (!typeOnly && listed(specifier, settings.world)) context.report({ node, messageId: "world", data: { name: specifier } });
    });
  },
};

const worldGlobals = {
  meta: meta({
    clock: "{{name}} reads the clock, and only a source does. Move it into the sources folder of its group, and take the time from a source as an Observable.",
    network: "{{name}} reaches the network, and only a source does. Move this call into the sources folder of its group.",
  }),
  create(context) {
    if (isCompositionRoot(fileOf(context), settingsOf(context))) return {};
    const report = (node, name, kind = "clock") => context.report({ node, messageId: kind, data: { name } });
    return {
      "Program:exit"(program) {
        const scope = context.sourceCode.getScope(program);
        const implicit = scope.variables.filter((v) => v.defs.length === 0).flatMap((v) => v.references);
        for (const reference of [...scope.through, ...implicit]) {
          const id = reference.identifier;
          if (inValueType(reference)) continue;
          const member = id.parent.type === "MemberExpression" && id.parent.object === id ? propertyName(id.parent) : undefined;
          const reach = reachOf(id, member) ?? clockReadOf(id, member);
          if (reach !== undefined) report(reach.node, reach.name, reach.kind);
        }
      },
    };
  },
};

const sourceReferences = (message, violates) => ({
  meta: meta({ violation: message }),
  create(context) {
    const settings = settingsOf(context);
    return references((node, specifier, typeOnly) => {
      if (!typeOnly && violates(node, specifier, settings)) context.report({ node, messageId: "violation" });
    });
  },
});

const sourceShape = {
  meta: meta({
    alias: "A source exports no alias of another value. Export a function that returns an Observable.",
    object: "A source exports no object of functions or other values. Export each function at its declaration, with an Observable return type.",
    list: "A source exports no local value that is not a function returning an Observable. Export each function at its declaration, with an Observable return type.",
    class: "A source exports no class. Export a function that returns an Observable.",
    enum: "A source exports no enum. Move the enum out of the sources folder, and import it from there.",
    returns: "Every function a source exports declares an Observable return type. Declare this function's return type as Observable<...>, and return the data through it.",
  }),
  create(context) {
    const exported = (node, value) => {
      if (value === null || value === undefined) return;
      const found = shapeComplaint(node, value) ?? aliasComplaint(node, value);
      if (found !== undefined) context.report(found);
    };
    let functions = new Map();
    const exportedDeclaration = (node) => {
      if (node.declaration?.type === "VariableDeclaration") {
        for (const d of node.declaration.declarations) exported(node, d.init);
        return;
      }
      if (node.declaration !== null && node.declaration.type !== "TSTypeAliasDeclaration" && node.declaration.type !== "TSInterfaceDeclaration") exported(node, node.declaration);
    };
    const exportedSpecifiers = (node) => {
      if (node.source !== null || node.exportKind === "type") return;
      for (const s of node.specifiers) {
        if (s.exportKind === "type") continue;
        const fn = functions.get(s.local.name);
        if (fn === undefined) context.report({ node: s, messageId: "list" });
        else if (!returnsObservable(fn)) context.report({ node: s, messageId: "returns" });
      }
    };
    return {
      Program(program) {
        functions = localFunctions(program);
      },
      "ExportNamedDeclaration:exit"(node) {
        exportedDeclaration(node);
        exportedSpecifiers(node);
      },
      ExportDefaultDeclaration(node) {
        exported(node, node.declaration);
      },
    };
  },
};

const sinkImportsNoSource = {
  meta: meta({ source: "A sink imports no source. Let the composition root pipe the source's Observable into this sink." }),
  create(context) {
    return references((node, specifier, typeOnly) => {
      if (!typeOnly && SOURCE.test(specifier)) context.report({ node, messageId: "source" });
    });
  },
};

function namedFilesystemReads(node, specifier) {
  if (!/^(?:node:)?fs(?:\/promises)?$/.test(specifier)) return false;
  if (node.type !== "ImportDeclaration" && node.type !== "ExportNamedDeclaration") return false;
  return node.specifiers.length > 0 && node.specifiers.every((entry) => {
    if (entry.importKind === "type" || entry.exportKind === "type") return true;
    if (entry.type !== "ImportSpecifier" && entry.type !== "ExportSpecifier") return false;
    const binding = entry.imported ?? entry.local;
    const name = binding.name ?? binding.value;
    return name !== "promises" && name !== "default" && !isWrite(name);
  });
}

const storeWritesOnlyInSinks = {
  meta: meta({ store: "{{name}} writes a store, and only a sink does. Move this write into the sinks folder of its group." }),
  create(context) {
    const settings = settingsOf(context);
    if (isCompositionRoot(fileOf(context), settings)) return {};
    return references((node, specifier, typeOnly) => {
      if (typeOnly || !listed(specifier, settings.sinkModules)) return;
      if (settings.filesystemWritesOnly && namedFilesystemReads(node, specifier)) return;
      context.report({ node, messageId: "store", data: { name: specifier } });
    });
  },
};

const groupBoundaries = {
  meta: meta({ port: "{{target}} is inside group {{group}}. Import the group through its port, {{port}}." }),
  create(context) {
    const settings = settingsOf(context);
    let file;
    return references((node, specifier) => {
      if (!specifier.startsWith(".")) return;
      file ??= fileOf(context);
      const target = resolveFrom(file, specifier);
      const group = groupOf(`${target}/`, settings);
      if (group === undefined || groupOf(file, settings)?.dir === group.dir || sameModule(target, group.port)) return;
      const factory = stem(target).slice(group.dir.length + 1);
      if ((factory === "create" || /^adapters\/[^/]+\/create$/.test(factory)) && isCompositionRoot(file, settings)) return;
      context.report({ node, messageId: "port", data: { target, group: group.name, port: group.port } });
    });
  },
};

const TYPE_ONLY = new Set(["TSTypeAliasDeclaration", "TSInterfaceDeclaration"]);

const portShape = {
  meta: meta({ runtime: "A port declares only types. Move this code into the group's implementation, and export only its type from {{port}}." }),
  create(context) {
    const file = fileOf(context);
    const group = groupOf(file, settingsOf(context));
    if (group === undefined || !sameModule(file, group.port)) return {};
    const declared = (d) => TYPE_ONLY.has(d.type) || d.type === "TSDeclareFunction" || d.declare === true;
    const typed = (s) => {
      if (declared(s)) return true;
      if (s.type === "ImportDeclaration") return s.importKind === "type" || allTypes(s.specifiers, "importKind");
      if (s.type === "ExportAllDeclaration") return s.exportKind === "type";
      if (s.type !== "ExportNamedDeclaration") return false;
      if (s.declaration !== null) return declared(s.declaration);
      return s.exportKind === "type" || allTypes(s.specifiers, "exportKind");
    };
    return {
      Program(program) {
        for (const s of program.body) if (!typed(s)) context.report({ node: s, messageId: "runtime", data: { port: group.port } });
      },
    };
  },
};

const FACTORY = /^(adapters\/[^/]+\/)?create$/;

const implementsPort = {
  meta: meta({ factory: "This implementation's create is not typed by its port. Write export const create: <factory type> = ..., with the factory type imported as a type from {{port}}." }),
  create(context) {
    const file = fileOf(context);
    const group = groupOf(file, settingsOf(context));
    if (group === undefined || !FACTORY.test(stem(file).slice(group.dir.length + 1))) return {};
    const portTypes = new Set();
    let typed = false;
    return {
      ImportDeclaration(node) {
        const target = resolveFrom(file, node.source.value);
        if (target === undefined || !sameModule(target, group.port)) return;
        for (const s of node.specifiers) portTypes.add(s.local.name);
      },
      "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator"(node) {
        if (node.id.type !== "Identifier" || node.id.name !== "create") return;
        const named = namedTypeOf(node);
        if (named !== undefined) typed = portTypes.has(named.name);
      },
      "Program:exit"(program) {
        if (!typed) context.report({ node: program, loc: { line: 1, column: 0 }, messageId: "factory", data: { port: group.port } });
      },
    };
  },
};

const ADAPTER = /^(.*\/)?adapters\/([^/]+)\//;

const adapterIsolation = {
  meta: meta({ sibling: "An adapter imports no other adapter. Move the shared code into the group's implementation, and import it from there." }),
  create(context) {
    const file = fileOf(context);
    const own = ADAPTER.exec(file);
    if (own === null) return {};
    return references((node, specifier) => {
      const target = resolveFrom(file, specifier);
      const other = target === undefined ? null : ADAPTER.exec(`${target}/`);
      if (other !== null && (other[1] !== own[1] || other[2] !== own[2])) context.report({ node, messageId: "sibling" });
    });
  },
};

export default {
  "world-modules": worldModules,
  "world-globals": worldGlobals,
  "source-observable-exports": sourceShape,
  "source-no-sink-imports": sourceReferences("A source imports no sink. Connect its Observable to the sink in the composition root.", (_, specifier) => SINK.test(specifier)),
  "source-no-world-exports": sourceReferences("A source re-exports no world module. Expose its data through an Observable.", (node, specifier, settings) =>
    (node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") && listed(specifier, settings.world)),
  "sink-imports-no-source": sinkImportsNoSource,
  "store-writes-only-in-sinks": storeWritesOnlyInSinks,
  "group-boundaries": groupBoundaries,
  "port-shape": portShape,
  "implements-port": implementsPort,
  "adapter-isolation": adapterIsolation,
};
