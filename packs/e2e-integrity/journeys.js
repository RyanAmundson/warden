const roots = new Set(["test", "it", "describe", "suite"]);
const modifiers = new Set(["only", "skip", "fixme", "fail", "todo", "skipIf", "runIf", "fails"]);
const shortcuts = new Set(["xit", "xtest", "xdescribe", "fit", "fdescribe", "this.skip"]);

function aliasesOf(ts, ast) {
  const aliases = new Map();
  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const item of bindings.elements) {
      if (item.propertyName) aliases.set(item.name.text, item.propertyName.text);
    }
  }
  return aliases;
}

function callee({ ts, aliases }, node) {
  const parts = [];
  while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    if (ts.isPropertyAccessExpression(node)) parts.push(node.name.text);
    else if (ts.isStringLiteralLike(node.argumentExpression)) parts.push(node.argumentExpression.text);
    else return "";
    node = node.expression;
  }
  if (node.kind === ts.SyntaxKind.ThisKeyword) parts.push("this");
  else if (ts.isIdentifier(node)) parts.push(aliases.get(node.text) ?? node.text);
  else return "";
  return parts.reverse().join(".");
}

export function finding(source, node, message, doThis) {
  const { file, ast } = source;
  const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
  return { file, line, message, doThis };
}

function disabled(name) {
  const [root, ...props] = name.split(".");
  return shortcuts.has(name) || (roots.has(root) && props.some(prop => modifiers.has(prop)));
}

function inspectCall(source, node) {
  const name = callee(source, node.expression);
  source.calls.set(node, name);
  if (disabled(name)) {
    source.execution.push(finding(source, node, `${name} changes which journeys run or count as failures.`, "Run the full selection and let unexpected outcomes fail the test."));
  }
  if (name !== "test" && name !== "it") return;
  const callback = node.arguments.at(-1);
  if (callback && (source.ts.isArrowFunction(callback) || source.ts.isFunctionExpression(callback))) {
    source.journeys.push({ node, body: callback.body });
  } else if (node.arguments.length === 1) {
    source.execution.push(finding(source, node, "This test has no callback.", "Provide a journey that checks the application outcome."));
  }
}

function parse(input, file) {
  const { ts } = input;
  const ast = ts.createSourceFile(file, input.read(file), ts.ScriptTarget.Latest, true);
  const source = { file, ts, ast, aliases: aliasesOf(ts, ast), calls: new Map(), journeys: [], execution: [] };
  function visit(node) {
    if (ts.isCallExpression(node)) inspectCall(source, node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return source;
}

export function sources(input) {
  const key = "e2e-integrity";
  const parsed = input.cache.get(key) ?? [...input.files].sort().map(file => parse(input, file));
  input.cache.set(key, parsed);
  for (const { ast, file } of parsed) {
    const error = ast.parseDiagnostics[0];
    if (error) input.incomplete(`Cannot parse ${file} at offset ${error.start}. Fix the syntax and rerun the check.`);
  }
  return parsed;
}

export function visitBody({ ts, calls }, body, inspect) {
  function visit(node) {
    if (ts.isFunctionLike(node) && calls.get(node.parent) !== "test.step" && !["then", "should"].includes(node.parent.expression?.name?.text)) return;
    inspect(node);
    ts.forEachChild(node, visit);
  }
  visit(body);
}
