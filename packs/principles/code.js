const DECLARATION = /\.d\.[mc]?ts$/;
const TEST = /\.(test|spec|stories)\.[^/]+$/;

export const FRAMEWORK_EXPORTS = new Set(["metadata", "generateMetadata", "viewport", "generateViewport", "generateStaticParams", "generateImageMetadata", "generateSitemaps", "dynamic", "dynamicParams", "revalidate", "fetchCache", "runtime", "preferredRegion", "maxDuration", "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "config", "middleware", "loader", "action", "clientLoader", "clientAction", "meta", "links", "headers", "handle", "shouldRevalidate", "ErrorBoundary", "HydrateFallback", "Layout", "load", "prerender", "ssr", "csr", "trailingSlash", "entries"]);

const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

export const isTestFile = (file) => TEST.test(file);

export const sourceFiles = ({ files, read }, list = files) =>
  [...list]
    .filter((f) => CODE.test(f) && !DECLARATION.test(f))
    .sort()
    .map((file) => ({ file, text: read(file), reported: !TEST.test(file) }));

export const parsed = (input, list = input.files) => sourceFiles(input, list).map((f) => ({ ...f, ast: input.ts.createSourceFile(f.file, f.text, input.ts.ScriptTarget.Latest) }));

export const append = (map, key, value) => {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
};

export const lineOfNode = (ast, node) => ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;

const modifiersOf = (ts, node) => (ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : []);

const namedDeclaration = (ts, s) => ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s);

const listsNames = (ts, s) => ts.isExportDeclaration(s) && s.moduleSpecifier === undefined && s.exportClause !== undefined && ts.isNamedExports(s.exportClause);

const variableNames = (ts, ast, s) => s.declarationList.declarations.filter((d) => ts.isIdentifier(d.name)).map((d) => ({ name: d.name.text, line: lineOfNode(ast, d) }));

const declarationNames = (ts, ast, s, exported) => (namedDeclaration(ts, s) && s.name !== undefined && exported(s) ? [{ name: s.name.text, line: lineOfNode(ast, s) }] : []);

const specifierNames = (ts, ast, s) => s.exportClause.elements.filter((e) => e.name.text !== "default").map((e) => ({ name: e.name.text, line: lineOfNode(ast, e) }));

const namesIn = (ts, ast, s, exported) => [
  ...(ts.isVariableStatement(s) && exported(s) ? variableNames(ts, ast, s) : []),
  ...declarationNames(ts, ast, s, exported),
  ...(listsNames(ts, s) ? specifierNames(ts, ast, s) : []),
];

export const declaredExports = (ts, ast, allowed = []) => {
  const exported = (node) => {
    const kinds = modifiersOf(ts, node).map((m) => m.kind);
    return kinds.includes(ts.SyntaxKind.ExportKeyword) && !kinds.includes(ts.SyntaxKind.DefaultKeyword);
  };
  const out = ast.statements.flatMap((s) => namesIn(ts, ast, s, exported));
  const names = new Set([...FRAMEWORK_EXPORTS, ...allowed]);
  return out.filter((e) => !names.has(e.name) && names.add(e.name));
};
