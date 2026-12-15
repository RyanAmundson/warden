import { finding, sources, visitBody } from "./journeys.js";
import { sharedSteps } from "./shared-steps.js";

const equality = new Set(["toBe", "toEqual", "toStrictEqual", "equal", "eq", "eql"]);

function constant(ts, node) {
  if (!node) return true;
  const value = ts.skipOuterExpressions(node);
  return ts.isLiteralExpression(value) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(value.kind);
}

function receiver(ts, expression) {
  while (ts.isPropertyAccessExpression(expression)) expression = expression.expression;
  return expression;
}

function comparison(ts, matcher, actual, expected) {
  if (constant(ts, actual)) return false;
  if (!equality.has(matcher) || !ts.isIdentifier(actual)) return true;
  return !expected || !ts.isIdentifier(expected) || actual.text !== expected.text;
}

function asserted(source, call) {
  const { ts, calls, ast } = source;
  const name = calls.get(call);
  if (name === "assert" || name.startsWith("assert.")) return comparison(ts, name.slice(7), call.arguments[0], call.arguments[1]);
  if (!ts.isPropertyAccessExpression(call.expression)) return false;
  const matcher = call.expression.name.text;
  const base = receiver(ts, call.expression);
  if (matcher === "should" && base.getText(ast).startsWith("cy.")) return !!call.arguments[0] && !ts.isFunctionLike(call.arguments[0]);
  if (!["expect", "expect.soft", "expect.poll"].includes(calls.get(base))) return false;
  return comparison(ts, matcher, base.arguments[0], call.arguments[0]);
}

function outcomes(source) {
  const found = [];
  for (const { node, body } of source.journeys) {
    let checked = false;
    visitBody(source, body, child => {
      if (source.ts.isCallExpression(child) && asserted(source, child)) checked = true;
    });
    if (!checked) found.push(finding(source, node, "This journey has no recognized outcome assertion.",
      "Assert an observed application result in this journey or a test step."));
  }
  return found;
}

function discarded(ts, value) {
  return constant(ts, value) || value.getText() === "undefined"
    || (ts.isCallExpression(value) && /^console\.(log|warn|error|debug|info)$/.test(value.expression.getText()));
}

function ignored(ts, body) {
  if (!ts.isBlock(body)) return discarded(ts, body);
  return body.statements.every(statement => ts.isEmptyStatement(statement)
    || ((ts.isReturnStatement(statement) || ts.isExpressionStatement(statement)) && discarded(ts, statement.expression)));
}

function swallows(ts, node) {
  if (ts.isCatchClause(node)) return ignored(ts, node.block);
  if (!ts.isCallExpression(node) || node.expression.name?.text !== "catch") return false;
  const callback = node.arguments[0];
  return callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) && ignored(ts, callback.body);
}

function hiddenFailures(source) {
  const found = [];
  for (const { body } of source.journeys) {
    visitBody(source, body, node => {
      if (swallows(source.ts, node)) found.push(finding(source, node, "This catch discards a journey failure.",
        "Let the error propagate or check the expected failure explicitly."));
    });
  }
  return found;
}

function stubbedIntercept(ts, args) {
  const response = args.at(-1);
  if (args.length < 2 || ts.isFunctionLike(response)) return false;
  if (args.length === 2 && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(args[0].text)) return false;
  return true;
}

function routeHandler({ ts, calls }, call, name) {
  const [target, method] = name.split(".");
  if (!["fulfill", "abort", "reply", "destroy"].includes(method)) return false;
  const handler = ts.findAncestor(call, ts.isFunctionLike);
  if (!handler || handler.parameters[0]?.name.text !== target) return false;
  return ["page.route", "context.route", "browserContext.route", "cy.intercept"].includes(calls.get(handler.parent));
}

function mock(source, call, name) {
  if (name === "cy.intercept") return stubbedIntercept(source.ts, call.arguments);
  if (["cy.stub", "page.setContent", "page.routeFromHAR", "context.routeFromHAR", "browserContext.routeFromHAR"].includes(name)) return true;
  return /^(route|req|request)\.(fulfill|abort|reply)$/.test(name) || routeHandler(source, call, name);
}

function mocks(source) {
  const found = [];
  for (const [call, name] of source.calls) {
    if (mock(source, call, name)) found.push(finding(source, call, `${name} replaces or blocks application behavior.`,
      "Exercise the live application path. Keep simulated responses in a separate test."));
  }
  return found;
}

const perFile = check => input => sources(input).flatMap(check);

export default {
  execution: perFile(source => source.execution),
  outcome: perFile(outcomes),
  "hidden-failure": perFile(hiddenFailures),
  mock: perFile(mocks),
  "shared-steps": sharedSteps,
};
