const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

const importedName = (context, id) => {
  const definition = variableOf(context.sourceCode.getScope(id), id.name)?.defs.find((d) => d.type === "ImportBinding");
  return definition?.node.type === "ImportSpecifier" ? definition.node.imported.name : undefined;
};

const bare = (node) => (node?.type === "TSAsExpression" || node?.type === "TSSatisfiesExpression" ? bare(node.expression) : node);

const isSubject = (context, value) => {
  const node = bare(value);
  if (node?.type !== "NewExpression") return false;
  if (node.callee.type === "Identifier") return /Subject$/.test(importedName(context, node.callee) ?? node.callee.name);
  return node.callee.type === "MemberExpression" && /^(Behavior|Replay|Async)?Subject$/.test(String(node.callee.computed ? node.callee.property.value : node.callee.property.name));
};

const isSubscribeCall = (node) => node?.type === "CallExpression" && node.callee.type === "MemberExpression" && !node.callee.computed && node.callee.property.name === "subscribe";

const inSubscribeCallback = (node) => {
  for (let at = node.parent; at !== null && at !== undefined; at = at.parent) {
    if (!FUNCTIONS.has(at.type)) continue;
    const argument = at.parent.type === "Property" && at.parent.value === at && at.parent.parent.type === "ObjectExpression" ? at.parent.parent : at;
    if (isSubscribeCall(argument.parent) && argument.parent.arguments.includes(argument)) return true;
  }
  return false;
};

const variableOf = (scope, name) => {
  for (let at = scope; at !== null; at = at.upper) {
    const found = at.set.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
};

const subjectVariable = (context, id) => {
  const variable = variableOf(context.sourceCode.getScope(id), id.name);
  return variable?.defs.some((d) => d.node.type === "VariableDeclarator" && d.node.id === d.name && isSubject(context, d.node.init)) ?? false;
};

const subjectField = (context, member) => {
  const key = member.property;
  for (let at = member.parent; at !== null && at !== undefined; at = at.parent) {
    if (at.type !== "ClassBody") continue;
    return at.body.some((p) => p.type === "PropertyDefinition" && !p.computed && p.key.type === key.type && p.key.name === key.name && isSubject(context, p.value));
  }
  return false;
};

const isSubjectReceiver = (context, receiver) => {
  if (receiver.type === "Identifier") return subjectVariable(context, receiver);
  return receiver.type === "MemberExpression" && !receiver.computed && receiver.object.type === "ThisExpression" && subjectField(context, receiver);
};

const noRelay = {
  meta: {
    type: "problem",
    schema: [{ type: "object" }],
    messages: { relay: "A subscribe callback never pushes into a subject. Derive the value with an operator in pipe, and expose that observable." },
  },
  create(context) {
    return {
      "CallExpression[callee.type='MemberExpression'][callee.computed=false][callee.property.name='next']"(node) {
        if (inSubscribeCallback(node) && isSubjectReceiver(context, node.callee.object)) context.report({ node, messageId: "relay" });
      },
      "CallExpression[callee.type='MemberExpression'][callee.computed=false][callee.property.name='subscribe']"(node) {
        if (node.arguments.length > 0 && isSubjectReceiver(context, node.arguments[0])) context.report({ node, messageId: "relay" });
      },
    };
  },
};

const hidden = (node) => node.accessibility === "private" || node.accessibility === "protected" || node.key?.type === "PrivateIdentifier";

const returnsSubject = (context, body) => {
  if (body === null) return undefined;
  for (const statement of body.body) {
    if (statement.type === "ReturnStatement" && statement.argument !== null && (isSubject(context, statement.argument) || isSubjectReceiver(context, bare(statement.argument)))) return statement;
  }
  return undefined;
};

const noExposedSubjects = {
  meta: {
    type: "problem",
    schema: [{ type: "object" }],
    messages: { exposed: "A subject is never exported or public. Make the subject private, and expose subject.asObservable()." },
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: "exposed" });
    const exposes = (value) => isSubject(context, value) || (value?.type === "Identifier" && subjectVariable(context, value));
    return {
      "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator"(node) {
        if (exposes(bare(node.init))) report(node);
      },
      "ExportNamedDeclaration[source=null] > ExportSpecifier"(node) {
        if (node.local.type === "Identifier" && subjectVariable(context, node.local)) report(node);
      },
      ExportDefaultDeclaration(node) {
        if (exposes(bare(node.declaration))) report(node);
      },
      PropertyDefinition(node) {
        if (!hidden(node) && isSubject(context, node.value)) report(node);
      },
      TSParameterProperty(node) {
        if (!hidden(node) && node.parameter.type === "AssignmentPattern" && isSubject(context, node.parameter.right)) report(node);
      },
      MethodDefinition(node) {
        if (hidden(node) || node.kind === "constructor") return;
        const found = returnsSubject(context, node.value.body ?? null);
        if (found !== undefined) report(found);
      },
    };
  },
};

const SIGNAL = /^(signal|computed|effect|linkedSignal)$/;

const keyName = (node) => (node.type === "Identifier" ? node.name : node.value);

const noSignalImports = {
  meta: {
    type: "problem",
    schema: [{ type: "object" }],
    messages: { signal: "Changing state is an observable. Hold the state in an Observable, and use toSignal from @angular/core/rxjs-interop only at a signal boundary." },
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: "signal" });
    const preact = (node) => node.source !== null && /^@preact.signals/.test(node.source.value);
    const angular = (node) => node.source !== null && node.source.value === "@angular/core";
    const visit = (node, names) => {
      if (preact(node)) report(node);
      else if (angular(node)) for (const [specifier, name] of names) if (SIGNAL.test(name)) report(specifier);
    };
    return {
      ImportDeclaration(node) {
        visit(node, node.specifiers.filter((s) => s.type === "ImportSpecifier").map((s) => [s, keyName(s.imported)]));
        const namespace = angular(node) ? node.specifiers.find((s) => s.type === "ImportNamespaceSpecifier") : undefined;
        if (namespace === undefined) return;
        for (const { identifier } of context.sourceCode.getDeclaredVariables(namespace).flatMap((v) => v.references)) {
          const at = identifier.parent;
          if (at.type === "MemberExpression" && at.object === identifier && SIGNAL.test(String(at.computed ? at.property.value : at.property.name))) report(at);
        }
      },
      ExportNamedDeclaration(node) {
        visit(node, node.specifiers.map((s) => [s, keyName(s.local)]));
      },
      ExportAllDeclaration(node) {
        if (preact(node)) report(node);
      },
    };
  },
};

export default { "no-signal-imports": noSignalImports, "no-relay": noRelay, "no-exposed-subjects": noExposedSubjects };
