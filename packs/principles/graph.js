import { posix } from "node:path";
import { append, declaredExports, FRAMEWORK_EXPORTS, lineOfNode, parsed } from "./code.js";

const stemOf = (file) => file.replace(/\.[mc]?[jt]sx?$/, "").replace(/\/index$/, "");

const modifierKinds = (ts, node) => (ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : []).map((m) => m.kind);

const isDefaultExport = (ts, s) => (ts.isExportAssignment(s) && !s.isExportEquals)
  || (modifierKinds(ts, s).includes(ts.SyntaxKind.ExportKeyword) && modifierKinds(ts, s).includes(ts.SyntaxKind.DefaultKeyword));

const listsDefault = (ts, s) => ts.isExportDeclaration(s) && s.exportClause !== undefined && ts.isNamedExports(s.exportClause);

const listedDefault = (ts, s) => s.exportClause.elements.find((e) => e.name.text === "default");

const defaultExport = (ts, ast) => {
  for (const s of ast.statements) {
    if (isDefaultExport(ts, s)) return s;
    if (listsDefault(ts, s)) {
      const listed = listedDefault(ts, s);
      if (listed !== undefined) return listed;
    }
  }
  return undefined;
};

const exportsFrameworkName = (ts, ast) => {
  const named = (s) => {
    if (ts.isVariableStatement(s)) return s.declarationList.declarations.map((d) => d.name.text);
    if (ts.isExportDeclaration(s) && s.exportClause !== undefined && ts.isNamedExports(s.exportClause)) return s.exportClause.elements.map((e) => e.name.text);
    return s.name === undefined ? [] : [s.name.text];
  };
  return ast.statements.some((s) => (ts.isExportDeclaration(s) || s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) && named(s).some((name) => FRAMEWORK_EXPORTS.has(name)));
};

const isNamePosition = (ts, node, parent) => {
  if (ts.isExportSpecifier(parent)) return (parent.propertyName ?? parent.name) !== node;
  if (ts.isPropertyAccessExpression(parent) || ts.isShorthandPropertyAssignment(parent)) return false;
  return parent.name === node || parent.propertyName === node;
};

const declaresValue = (ts, parent) => ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent);

const declaresType = (ts, parent) => ts.isClassLike(parent) || ts.isTypeParameterDeclaration(parent) || ts.isEnumDeclaration(parent) || ts.isTypeAliasDeclaration(parent) || ts.isInterfaceDeclaration(parent) || ts.isModuleDeclaration(parent);

const declaresName = (ts, node, parent) => parent.name === node && (declaresValue(ts, parent) || declaresType(ts, parent));

const keysOf = (ts, elements) => {
  const keys = elements.map((e) => (e.dotDotDotToken !== undefined || ts.isSpreadAssignment(e) ? undefined : (e.propertyName ?? e.name)));
  return keys.every((k) => k !== undefined && (ts.isIdentifier(k) || ts.isStringLiteralLike(k))) ? keys.map((k) => k.text) : undefined;
};

const destructuredKeys = (ts, node, parent) => {
  if (ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name) && ts.skipOuterExpressions(parent.initializer) === node) return keysOf(ts, [...parent.name.elements]);
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isObjectLiteralExpression(parent.left) && ts.skipOuterExpressions(parent.right) === node) return keysOf(ts, [...parent.left.properties]);
  return undefined;
};

const keysRead = (ts, node, parent) => {
  if (ts.isPropertyAccessExpression(parent)) return ts.skipOuterExpressions(parent.expression) === node ? [parent.name.text] : [];
  if (ts.isQualifiedName(parent)) return parent.left === node ? [parent.right.text] : [];
  if (ts.isElementAccessExpression(parent) && ts.skipOuterExpressions(parent.expression) === node && ts.isStringLiteralLike(parent.argumentExpression)) return [parent.argumentExpression.text];
  return destructuredKeys(ts, node, parent);
};

const noteKeys = (found, keys) => {
  if (keys === undefined) found.whole = true;
  else for (const key of keys) found.members.add(key);
};

const namespaceUse = (ts, ast, name) => {
  const found = { whole: false, members: new Set() };
  let rebound = false;
  const visit = (node, parent) => {
    if (ts.isIdentifier(node) && node.text === name) {
      if (declaresName(ts, node, parent)) rebound = true;
      else if (!isNamePosition(ts, node, parent)) noteKeys(found, keysRead(ts, node, parent));
    }
    ts.forEachChild(node, (child) => visit(child, ts.isParenthesizedExpression(node) ? parent : node));
  };
  visit(ast, undefined);
  return { ...found, star: found.whole && !rebound };
};

const usageOf = (input, files) => ({
  input,
  stems: new Map(files.map(({ file }) => [stemOf(file), file])),
  importers: new Map(),
  namespaceMembers: new Map(),
  starred: new Set(),
  defaulted: new Set(),
});

const targetOf = (usage, from, spec) => {
  const resolved = usage.input.imports.get(from)?.find(({ specifier }) => specifier === spec);
  if (resolved !== undefined) return resolved.target;
  return spec?.startsWith(".") ? usage.stems.get(stemOf(posix.normalize(posix.join(posix.dirname(from), spec)))) : undefined;
};

const star = (usage, from, spec) => {
  const target = targetOf(usage, from, spec);
  if (target !== undefined) usage.starred.add(target);
};

const useDefault = (usage, from, spec) => {
  const target = targetOf(usage, from, spec);
  if (target !== undefined && target !== from) usage.defaulted.add(target);
};

const use = (usage, name, file) => usage.importers.set(name, (usage.importers.get(name) ?? new Set()).add(file));

const namedFrom = (ts, clause) => (clause !== undefined && (ts.isNamedImports(clause) || ts.isNamedExports(clause)) ? clause.elements : []);

const bound = (ts, usage, pattern, { file, spec }) => {
  for (const e of pattern.elements) {
    const name = e.propertyName ?? e.name;
    if (e.dotDotDotToken === undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name))) use(usage, name.text, file);
    else star(usage, file, spec);
  }
};

const members = (usage, name, text, file) => {
  for (const m of text.matchAll(new RegExp(`(?<![\\w$])${name.replaceAll("$", "\\$")}\\??\\.([A-Za-z_$][\\w$]*)`, "g"))) use(usage, m[1], file);
};

const leftmost = (ts, name) => (ts.isQualifiedName(name) ? leftmost(ts, name.left) : name.text);

const bare = (ts, node) => (node !== undefined && ts.isParenthesizedExpression(node) ? bare(ts, node.expression) : node);

const loaded = (ts, node) => {
  const call = bare(ts, node);
  return call !== undefined && ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword && call.arguments[0] !== undefined && ts.isStringLiteralLike(call.arguments[0]) ? call : undefined;
};

const awaited = (ts, node) => {
  const inner = bare(ts, node);
  return inner !== undefined && ts.isAwaitExpression(inner) ? loaded(ts, inner.expression) : undefined;
};

const notesDeclaration = (ts, scan, node) => {
  if (!ts.isVariableStatement(node)) return;
  const exported = node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  for (const { name, initializer } of node.declarationList.declarations) {
    const call = awaited(ts, initializer);
    if (!exported && call !== undefined && ts.isIdentifier(name)) scan.declarations.push({ name, call });
  }
};

const notesImportCall = (ts, scan, node) => {
  const call = loaded(ts, node);
  if (call === undefined || call !== node) return;
  scan.calls.push(call);
  useDefault(scan.usage, scan.file, call.arguments[0].text);
};

const notesDestructured = (ts, scan, node) => {
  const from = ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) ? awaited(ts, node.initializer) : undefined;
  if (from === undefined) return;
  scan.named.add(from);
  bound(ts, scan.usage, node.name, { file: scan.file, spec: from.arguments[0].text });
};

const notesMember = (ts, scan, node) => {
  const from = ts.isPropertyAccessExpression(node) ? awaited(ts, node.expression) : undefined;
  if (from === undefined) return;
  scan.named.add(from);
  use(scan.usage, node.name.text, scan.file);
};

const parameterOf = (ts, callback) => {
  if (callback === undefined || (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback))) return undefined;
  return callback.parameters[0]?.name;
};

const thenSource = (ts, node) => {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== "then") return undefined;
  return loaded(ts, node.expression.expression);
};

const notesThen = (ts, scan, node) => {
  const from = thenSource(ts, node);
  if (from === undefined) return;
  const [callback] = node.arguments;
  const param = parameterOf(ts, callback);
  if (param === undefined) return;
  scan.named.add(from);
  if (ts.isObjectBindingPattern(param)) bound(ts, scan.usage, param, { file: scan.file, spec: from.arguments[0].text });
  else if (ts.isIdentifier(param)) members(scan.usage, param.text, callback.body.getText(scan.ast), scan.file);
};

const notesImportType = (ts, scan, node) => {
  if (!ts.isImportTypeNode(node)) return;
  const literal = ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal) ? node.argument.literal.text : undefined;
  if (literal !== undefined) useDefault(scan.usage, scan.file, literal);
  if (node.qualifier !== undefined) use(scan.usage, leftmost(ts, node.qualifier), scan.file);
  else if (literal !== undefined) star(scan.usage, scan.file, literal);
};

const dynamic = (ts, usage, { file, ast }) => {
  const scan = { usage, file, ast, named: new Set(), calls: [], declarations: [], identifiers: new Map(), receivers: new Set() };
  const visit = (node, parent) => {
    if (ts.isIdentifier(node)) append(scan.identifiers, node.text, { node, parent });
    if (ts.isCallExpression(node)) scan.receivers.add(ts.skipOuterExpressions(node.expression));
    if (ts.isTaggedTemplateExpression(node)) scan.receivers.add(ts.skipOuterExpressions(node.tag));
    notesDeclaration(ts, scan, node);
    notesImportCall(ts, scan, node);
    notesDestructured(ts, scan, node);
    notesMember(ts, scan, node);
    notesThen(ts, scan, node);
    notesImportType(ts, scan, node);
    ts.forEachChild(node, (child) => visit(child, node));
  };
  visit(ast);
  notesNamespaces(ts, scan);
  for (const call of scan.calls) if (!scan.named.has(call)) star(usage, file, call.arguments[0].text);
};

const accessesOf = (ts, scan, name) => scan.identifiers.get(name.text).filter(({ node }) => node !== name).map(({ node, parent }) => {
  if (scan.receivers.has(parent)) return undefined;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return parent.name.text;
  if (ts.isElementAccessExpression(parent) && parent.expression === node && ts.isStringLiteralLike(parent.argumentExpression)) return parent.argumentExpression.text;
  return undefined;
});

const notesNamespaces = (ts, scan) => {
  for (const { name, call } of scan.declarations) {
    const target = targetOf(scan.usage, scan.file, call.arguments[0].text);
    if (target === undefined || target === scan.file) continue;
    const accesses = accessesOf(ts, scan, name);
    if (accesses.includes(undefined)) continue;
    scan.named.add(call);
    const used = scan.usage.namespaceMembers.get(target) ?? new Set();
    for (const member of accesses) used.add(member);
    scan.usage.namespaceMembers.set(target, used);
  }
};

const takesDefault = (ts, clause, used) => clause?.name !== undefined
  || used?.whole === true
  || used?.members.has("default") === true
  || namedFrom(ts, clause?.namedBindings).some((e) => e.propertyName?.text === "default");

const notesNamespaceReads = (usage, ns, { file, text }, used) => {
  if (used === undefined) return;
  members(usage, ns.name.text, text, file);
  for (const member of used.members) use(usage, member, file);
};

const notesImport = (ts, usage, unit, s) => {
  const ns = s.importClause?.namedBindings;
  const used = ns !== undefined && ts.isNamespaceImport(ns) ? namespaceUse(ts, unit.ast, ns.name.text) : undefined;
  for (const e of namedFrom(ts, ns)) use(usage, (e.propertyName ?? e.name).text, unit.file);
  notesNamespaceReads(usage, ns, unit, used);
  if (used?.star) star(usage, unit.file, s.moduleSpecifier.text);
  if (takesDefault(ts, s.importClause, used)) useDefault(usage, unit.file, s.moduleSpecifier.text);
};

const notesImportEquals = (ts, usage, file, s) => {
  const reference = ts.isImportEqualsDeclaration(s) ? s.moduleReference : undefined;
  const target = reference !== undefined && ts.isExternalModuleReference(reference) && ts.isStringLiteralLike(reference.expression) ? reference.expression.text : undefined;
  if (target !== undefined) useDefault(usage, file, target);
};

const reexportsDefault = (ts, s) => s.exportClause === undefined || ts.isNamespaceExport(s.exportClause)
  || namedFrom(ts, s.exportClause).some((e) => (e.propertyName ?? e.name).text === "default");

const notesExport = (ts, usage, file, s) => {
  if (!ts.isExportDeclaration(s) || s.moduleSpecifier === undefined) return;
  if (reexportsDefault(ts, s)) useDefault(usage, file, s.moduleSpecifier.text);
  for (const e of namedFrom(ts, s.exportClause)) use(usage, (e.propertyName ?? e.name).text, file);
  if (ts.isStringLiteral(s.moduleSpecifier) && (s.exportClause === undefined || ts.isNamespaceExport(s.exportClause))) star(usage, file, s.moduleSpecifier.text);
};

const notesStatements = (ts, usage, unit) => {
  for (const s of unit.ast.statements) {
    if (ts.isImportDeclaration(s)) notesImport(ts, usage, unit, s);
    notesImportEquals(ts, usage, unit.file, s);
    notesExport(ts, usage, unit.file, s);
  }
};

const notesRequires = (usage, files) => {
  for (const { file, text } of files) {
    for (const m of text.matchAll(/\brequire\s*\(\s*["']([^"']+)["']/g)) useDefault(usage, file, m[1]);
  }
};

const importedFiles = (input) => {
  const imported = new Set();
  for (const [from, edges] of input.imports) for (const { target } of edges) if (target !== from) imported.add(target);
  return imported;
};

const notesUnknownEdges = (usage, files) => {
  const known = new Set(files.map(({ file }) => file));
  for (const [from, edges] of usage.input.imports) {
    if (known.has(from)) continue;
    for (const { target } of edges) usage.defaulted.add(target);
  }
};

const unusedExports = (input) => {
  const { ts } = input;
  const files = parsed(input, input.all);
  const checked = new Set(input.files);
  const entryPoints = new Set(input.settings.entryPoints ?? []);
  const usage = usageOf(input, files);
  const contractExports = input.settings.contractExports ?? [];
  const unused = (name, file) => {
    if (!imported.has(file) || usage.starred.has(file) || usage.namespaceMembers.get(file)?.has(name)) return false;
    const by = usage.importers.get(name);
    return by === undefined || (by.size === 1 && by.has(file));
  };
  const unusedDefault = (file, ast) => {
    if (!imported.has(file) || usage.starred.has(file) || usage.defaulted.has(file) || contractExports.includes("default")) return [];
    const node = defaultExport(ts, ast);
    if (node === undefined || exportsFrameworkName(ts, ast)) return [];
    return [{ file, line: lineOfNode(ast, node), message: "The default export is not imported by any other file.", doThis: "Remove the default export, or import it where it is needed." }];
  };
  for (const unit of files) {
    if (/\bimport\s*[(/]/.test(unit.text)) dynamic(ts, usage, unit);
    notesStatements(ts, usage, unit);
  }
  notesRequires(usage, files);
  notesUnknownEdges(usage, files);
  const imported = importedFiles(input);
  return files
    .filter((f) => f.reported && checked.has(f.file) && !entryPoints.has(f.file))
    .flatMap(({ file, ast }) => [
      ...declaredExports(ts, ast, contractExports)
        .filter(({ name }) => unused(name, file))
        .map(({ name, line }) => ({ file, line, message: `${name} is exported, but no other file imports it.`, doThis: `Remove the export keyword from ${name}, or delete ${name} if this file does not use it either.` })),
      ...unusedDefault(file, ast),
    ]);
};

export default {
  "unused-exports": unusedExports,
};
