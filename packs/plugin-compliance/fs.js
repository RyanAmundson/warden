// The eight rows a plugin's own source files decide.
import { each, inside, lineOf, namesModule, plugins, readsGlobal, relativeTarget, specifiers } from "./rules.js";

const WORLD_MODULES = ["fs", "child_process", "net", "http", "https", "http2", "dgram", "dns", "tls", "os", "worker_threads", "cluster"];
const GLOBAL_OBJECTS = new Set(["window", "globalThis", "self"]);
const WORLD_GLOBALS = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "localStorage", "sessionStorage", "indexedDB"]);

// Git subcommands that change a repository; the host's checkout service owns them.
const GIT_WRITE_VERBS = new Set([
  "add", "am", "apply", "branch", "checkout", "cherry-pick", "clean", "commit", "merge", "mv", "pull",
  "push", "rebase", "reset", "restore", "revert", "rm", "stash", "switch", "tag", "worktree",
]);

// Whether git arguments, after any `-C <dir>`, change a repository. `branch`, `tag`, `stash`, and
// `worktree` also have read forms, such as `branch --show-current` and `worktree list`, which pass.
const isGitWrite = (args) => {
  const rest = args[0] === "-C" ? args.slice(2) : args;
  const [verb, next] = rest;
  if (!verb || !GIT_WRITE_VERBS.has(verb)) return false;
  if (verb === "worktree" || verb === "stash") return next === undefined ? verb === "stash" : !/^(?:list|show)$/.test(next);
  if (verb === "branch" || verb === "tag") {
    return next !== undefined && !/^(?:--show-current|--list|-l|-a|--all|-r|--remotes|-v|-vv|--verbose|--contains|--no-contains|--merged|--no-merged|--points-at|--sort.*|--format.*|-n\d*)$/.test(next);
  }
  return true;
};

const calleeName = (ts, call) => ts.isIdentifier(call.expression) ? call.expression.text
  : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : undefined;

// Names a file imports from `rxjs`, so a local `interval` or `timer` is not mistaken for one.
const rxjsImports = (ts, file) => {
  const names = new Set();
  for (const statement of file.source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === "rxjs"
      && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings)) {
      for (const element of statement.importClause.namedBindings.elements) names.add(element.name.text);
    }
  }
  return names;
};

const imports = (ts, files, decide, doThis) => files.flatMap((file) => specifiers(ts, file).flatMap((found) => {
  const what = decide(found, file);
  return what ? [{ file: file.file, line: found.line, message: `${file.rel}: ${what}`, doThis }] : [];
}));

// Calls of definePlugin in a file, under its own name, an import alias, or a namespace.
const definitions = (ts, file) => {
  const names = new Set(["definePlugin"]);
  for (const statement of file.source.statements) {
    const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined;
    if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) if (element.propertyName?.text === "definePlugin") names.add(element.name.text);
  }
  const calls = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && (ts.isIdentifier(node.expression) ? names.has(node.expression.text) : calleeName(ts, node) === "definePlugin")) calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file.source);
  return calls;
};

const declaration = (input) => plugins(input).flatMap((p) => {
  const found = [];
  if (!p.has.has("plugin.ts")) {
    found.push({ file: p.anchor, message: `${p.folder}: plugin.ts is missing: the plugin declares itself with definePlugin there.`, doThis: `Add ${p.path("plugin.ts")} that exports the result of definePlugin.` });
  } else {
    const file = p.sources.find((source) => source.rel === "plugin.ts");
    const calls = definitions(input.ts, file);
    if (calls.length === 0) found.push({ file: file.file, line: 1, message: `${p.folder}: plugin.ts does not call definePlugin.`, doThis: `Export the result of definePlugin from ${file.file}.` });
    for (const call of calls.slice(1)) found.push({ file: file.file, line: lineOf(file, call), message: `${p.folder}: plugin.ts calls definePlugin more than once.`, doThis: `Keep one definePlugin call in ${file.file}.` });
  }
  if (p.has.has("plugin.json")) {
    found.push({ file: p.path("plugin.json"), line: 1, message: `${p.folder}: plugin.json is a second copy of the declaration.`, doThis: `Move what ${p.path("plugin.json")} declares into plugin.ts, then delete plugin.json.` });
  }
  return found;
});

const isolation = (input) => {
  const { ts, settings } = input;
  const host = settings.hostImports.map((source) => new RegExp(source));
  return plugins(input).flatMap((p) => imports(ts, p.sources, ({ specifier }, file) => {
    if (specifier.startsWith(".")) {
      const target = relativeTarget(file.file, specifier);
      return inside(target, p.folder) || settings.sharedCode.some((folder) => inside(target, folder)) ? undefined : `imports ${specifier}, outside the plugin and its shared code`;
    }
    return host.some((re) => re.test(specifier)) ? `imports ${specifier}, which is host code or another plugin` : undefined;
  }, "Import the SDK, an npm package, shared library code, or the plugin's own files instead."));
};

const legacy = (input) => {
  const bridges = input.settings.legacyImports.map((source) => new RegExp(source));
  return plugins(input).flatMap((p) => imports(input.ts, p.sources, ({ specifier }) =>
    bridges.some((re) => re.test(specifier)) ? `imports the legacy bridge ${specifier}` : undefined, "Reach the host through the SDK's own exports instead of this bridge."));
};

const world = (input) => {
  const { ts, settings } = input;
  const modules = [...WORLD_MODULES, ...settings.worldModules];
  const doThis = "Declare a host source or call a host service for this data or effect.";
  return plugins(input).flatMap((p) => {
    const production = p.sources.filter((file) => file.production);
    return [
      // A type-only import loads nothing.
      ...imports(ts, production, ({ specifier, typeOnly }) =>
        !typeOnly && namesModule(specifier.replace(/^node:/, ""), modules) ? `imports ${specifier}` : undefined, doThis),
      ...each(ts, production, (node) => {
        if (ts.isIdentifier(node) && WORLD_GLOBALS.has(node.text) && readsGlobal(ts, node)) return `uses ${node.text}`;
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "process" && node.name.text === "env") return "reads process.env";
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && GLOBAL_OBJECTS.has(node.expression.text)
          && WORLD_GLOBALS.has(node.name.text)) return `uses ${node.expression.text}.${node.name.text}`;
        return undefined;
      }, doThis),
    ];
  });
};

const enclosingFunctions = (ts, node) => {
  const names = new Map();
  for (let at = node.parent; at; at = at.parent) {
    if (!ts.isFunctionLike(at)) continue;
    if (at.name && ts.isIdentifier(at.name)) names.set(at.name.text, at);
    else if ((ts.isVariableDeclaration(at.parent) || ts.isPropertyDeclaration(at.parent) || ts.isPropertyAssignment(at.parent)) && ts.isIdentifier(at.parent.name)) names.set(at.parent.name.text, at);
  }
  return names;
};

// Whether a setTimeout call schedules the function it is in: by name, or through a callback that calls that name with no arguments.
// ponytail: a callback that passes arguments, in a function that branches, reads as a bounded retry.
const reschedules = (ts, call) => {
  const [callback] = call.arguments;
  if (!callback) return false;
  const names = enclosingFunctions(ts, call);
  const named = (node) => ts.isIdentifier(node) ? names.get(node.text)
    : ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword ? names.get(node.name.text) : undefined;
  if (named(callback)) return true;
  const branches = (node) => ts.isIfStatement(node) || ts.isConditionalExpression(node) || ts.isCatchClause(node) || ts.forEachChild(node, branches) === true || undefined;
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return false;
  const visit = (node) => (ts.isCallExpression(node) && named(node.expression) !== undefined && (node.arguments.length === 0 || branches(named(node.expression)) !== true)) || ts.forEachChild(node, visit) === true || undefined;
  return visit(callback.body) === true;
};

const polling = (input) => {
  const { ts } = input;
  return plugins(input).flatMap((p) => p.sources.filter((file) => file.production).flatMap((file) => {
    const rx = rxjsImports(ts, file);
    return each(ts, [file], (node) => {
      if (!ts.isCallExpression(node)) return undefined;
      const name = calleeName(ts, node);
      if (name === "setInterval" || name === "createPoller") return `polls with ${name}`;
      if (name === "setTimeout" && reschedules(ts, node)) return "polls with a setTimeout that schedules itself";
      if (ts.isIdentifier(node.expression) && rx.has(node.expression.text)
        && (node.expression.text === "interval" || (node.expression.text === "timer" && node.arguments.length > 1))) return `polls with rxjs ${node.expression.text}`;
      return undefined;
    }, "Declare a source with a trigger and let the host refresh it.");
  }));
};

// Whether text is part of an error's message, which no one runs.
const isErrorMessage = (ts, node) => {
  let at = node;
  while ((ts.isBinaryExpression(at.parent) && at.parent.operatorToken.kind === ts.SyntaxKind.PlusToken) || ts.isParenthesizedExpression(at.parent)
    || ts.isConditionalExpression(at.parent) || ts.isTemplateSpan(at.parent) || ts.isTemplateExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent;
  const { parent } = at;
  if ((!ts.isNewExpression(parent) && !ts.isCallExpression(parent)) || parent.expression === at || !ts.isIdentifier(parent.expression)) return false;
  return (ts.isNewExpression(parent) ? /^(?:[A-Z]\w*)?Error$/ : /^(?:Aggregate|Eval|Range|Reference|Syntax|Type|URI)?Error$/).test(parent.expression.text);
};

const gitWrites = (input) => {
  const { ts } = input;
  return plugins(input).flatMap((p) => each(ts, p.sources.filter((file) => file.production), (node) => {
    const command = ts.isStringLiteralLike(node) ? node.text
      : ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map((span) => `<expr>${span.literal.text}`).join("") : "";
    if (/^git\s/.test(command) && isGitWrite(command.split(/\s+/).slice(1)) && !isErrorMessage(ts, node)) return `runs "${command.slice(0, 40)}"`;
    if (ts.isCallExpression(node)) {
      const [first, second] = node.arguments;
      if (first && second && ts.isStringLiteralLike(first) && first.text === "git" && ts.isArrayLiteralExpression(second)) {
        // A non-literal element, such as the directory after -C, reads as a placeholder.
        const args = second.elements.map((element) => (ts.isStringLiteralLike(element) ? element.text : "<expr>"));
        if (isGitWrite(args)) return `runs git ${(args[0] === "-C" ? args[2] : args[0]) ?? ""}`;
      }
    }
    return undefined;
  }, "Call the host's checkout service for this git write."));
};

const consoleOutput = (input) => {
  const { ts, settings } = input;
  const allowed = new Set(settings.consoleFolders);
  return plugins(input).flatMap((p) => each(ts, p.sources.filter((file) => file.production && !file.rel.split("/").slice(0, -1).some((dir) => allowed.has(dir))), (node) => {
    if (!ts.isIdentifier(node) || node.text !== "console") return undefined;
    const onGlobal = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node && ts.isIdentifier(node.parent.expression) && GLOBAL_OBJECTS.has(node.parent.expression.text);
    if (!onGlobal && !readsGlobal(ts, node)) return undefined;
    const use = onGlobal ? node.parent.parent : node.parent;
    if (ts.isTypeOfExpression(use) || ((ts.isPropertyAccessExpression(use) || ts.isElementAccessExpression(use)) && ts.isTypeOfExpression(use.parent))) return undefined;
    if (ts.isPropertyAccessExpression(use)) return `console.${use.name.text}`;
    return ts.isElementAccessExpression(use) && ts.isStringLiteralLike(use.argumentExpression) ? `console.${use.argumentExpression.text}` : "console";
  }, "Publish through the host's log, notice, or error feed."));
};

const documents = (input) => plugins(input).flatMap((p) => {
  const found = ["README.md", "CONTRACT.md", "CHANGELOG.md"]
    .filter((name) => !p.has.has(name))
    .map((name) => ({ file: p.anchor, message: `${p.folder}: ${name} is missing.`, doThis: `Add ${p.path(name)}.` }));
  if (!p.has.has("package.json")) return [...found, { file: p.anchor, message: `${p.folder}: package.json is missing, so the plugin has no version.`, doThis: `Add ${p.path("package.json")} with a version.` }];
  let version;
  try {
    version = JSON.parse(input.read(p.path("package.json"))).version;
  } catch (cause) {
    return [...found, { file: p.path("package.json"), line: 1, message: `${p.folder}: package.json does not parse: ${cause.message}`, doThis: `Fix the JSON in ${p.path("package.json")}.` }];
  }
  if (typeof version !== "string") return [...found, { file: p.path("package.json"), line: 1, message: `${p.folder}: package.json declares no version.`, doThis: `Add a version to ${p.path("package.json")}.` }];
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (p.has.has("CHANGELOG.md") && !new RegExp(`^## \\[?${escaped}\\]?(?:\\s|$)`, "m").test(input.read(p.path("CHANGELOG.md")))) {
    found.push({ file: p.path("CHANGELOG.md"), line: 1, message: `${p.folder}: CHANGELOG.md has no heading for version ${version}.`, doThis: `Add a "## ${version}" heading to ${p.path("CHANGELOG.md")}.` });
  }
  return found;
});

export default {
  declaration,
  isolation,
  legacy,
  world,
  polling,
  "git-writes": gitWrites,
  console: consoleOutput,
  documents,
};
