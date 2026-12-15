import { finding, sources } from "./journeys.js";

const actions = new Set([
  "goto", "visit", "reload", "goBack", "goForward", "click", "dblclick", "fill", "clear", "type",
  "press", "pressSequentially", "check", "uncheck", "select", "selectOption", "setInputFiles",
  "hover", "focus", "blur", "tap", "dragTo", "scrollIntoView", "scrollIntoViewIfNeeded",
]);

function tokens({ ts, ast }, node) {
  if (ts.isStringLiteralLike(node)) return ["string", node.text];
  const children = node.getChildren(ast);
  if (!children.length) return [node.kind, node.getText(ast)];
  return children.map(child => tokens({ ts, ast }, child));
}

function action(source, statement) {
  const { ts, calls, ast } = source;
  const expression = ts.isExpressionStatement(statement) ? statement.expression : statement;
  const call = ts.isAwaitExpression(expression) ? expression.expression : expression;
  if (!ts.isCallExpression(call)) return [null];
  if (calls.get(call) === "test.step") {
    const callback = call.arguments[1];
    if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return sequence(source, callback.body);
    return [null];
  }
  if (!ts.isPropertyAccessExpression(call.expression) || !actions.has(call.expression.name.text)) return [null];
  const line = ast.getLineAndCharacterOfPosition(statement.end).line + 1;
  return [{ statement, line, key: JSON.stringify(tokens(source, call)) }];
}

function sequence(source, body) {
  const statements = source.ts.isBlock(body) ? body.statements : [body];
  return statements.flatMap(statement => action(source, statement));
}

function range(source, steps, index, length) {
  const start = steps[index].statement.getStart(source.ast);
  const line = source.ast.getLineAndCharacterOfPosition(start).line + 1;
  return `${source.file}:${line}-${steps[index + length - 1].line}`;
}

function repeated(source, steps, seen) {
  const found = [];
  const fresh = new Map();
  for (let i = 0; i + 1 < steps.length; i++) {
    if (!steps[i] || !steps[i + 1]) continue;
    const key = JSON.stringify([steps[i].key, steps[i + 1].key]);
    const first = seen.get(key);
    if (!first) {
      if (!fresh.has(key)) fresh.set(key, { source, steps, index: i });
      continue;
    }
    let length = 2;
    while (steps[i + length] && steps[i + length].key === first.steps[first.index + length]?.key) length++;
    const origin = range(first.source, first.steps, first.index, length);
    const copy = range(source, steps, i, length);
    const report = finding(source, steps[i].statement, `${length} browser actions repeat at ${origin} and ${copy}.`,
      "Extract only these actions into one shared helper. Keep each journey's other steps and assertions in its test.");
    found.push({ ...report, endLine: steps[i + length - 1].line });
    i += length - 2;
  }
  for (const [key, value] of fresh) seen.set(key, value);
  return found;
}

export function sharedSteps(input) {
  const seen = new Map();
  const found = [];
  let count = 0;
  for (const source of sources(input)) {
    for (const { body } of source.journeys) {
      count++;
      found.push(...repeated(source, sequence(source, body), seen));
    }
  }
  if (count < 2) input.notApplicable("Fewer than two inline journeys in scope.");
  return found;
}
