const SUBJECT = /^(Behavior|Replay|Async)?Subject$/;
const RXJS = /^rxjs(\/|$)/;

const fromRxjs = (node) => node?.type === "ImportExpression" && RXJS.test(String(node.source.value));

const keyName = (node) => (node.type === "Identifier" ? node.name : node.value);

const memberName = (node) => (node.computed ? (node.property.value ?? (node.property.expressions?.length === 0 ? node.property.quasis[0].value.cooked : undefined)) : node.property.name);

const bindsSubject = (pattern) => pattern?.type === "ObjectPattern" && pattern.properties.find((p) => p.type === "Property" && !p.computed && SUBJECT.test(keyName(p.key)));

const noSubjects = {
  meta: {
    type: "problem",
    schema: [{ type: "object" }],
    messages: { subject: "Changing state is a signal. Hold the state in signal(), and turn an observable into a signal with toSignal." },
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: "subject" });
    const reportMembers = (variable) => {
      for (const { identifier } of variable.references) {
        const at = identifier.parent;
        if (at.type === "MemberExpression" && at.object === identifier && SUBJECT.test(String(memberName(at)))) report(at);
      }
    };
    return {
      ImportDeclaration(node) {
        if (node.importKind === "type" || !RXJS.test(node.source.value)) return;
        for (const s of node.specifiers) {
          if (s.type === "ImportSpecifier" && s.importKind !== "type" && SUBJECT.test(keyName(s.imported))) report(s);
          if (s.type === "ImportNamespaceSpecifier") context.sourceCode.getDeclaredVariables(s).forEach(reportMembers);
        }
      },
      ExportNamedDeclaration(node) {
        if (node.source === null || node.exportKind === "type" || !RXJS.test(node.source.value)) return;
        for (const s of node.specifiers) if (s.exportKind !== "type" && SUBJECT.test(keyName(s.local))) report(s);
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== "type" && /^rxjs(\/internal\/.*Subject)?$/.test(node.source.value)) report(node);
      },
      MemberExpression(node) {
        if (node.object.type === "AwaitExpression" && fromRxjs(node.object.argument) && SUBJECT.test(String(memberName(node)))) report(node);
      },
      VariableDeclarator(node) {
        if (node.init?.type !== "AwaitExpression" || !fromRxjs(node.init.argument)) return;
        const found = bindsSubject(node.id);
        if (found) report(found);
        if (node.id.type === "Identifier") context.sourceCode.getDeclaredVariables(node).forEach(reportMembers);
      },
      "CallExpression[callee.type='MemberExpression'][callee.property.name='then']"(node) {
        const [callback] = node.arguments;
        if (!fromRxjs(node.callee.object) || !/^(Arrow)?Function(Expression)?/.test(callback?.type ?? "")) return;
        const [parameter] = callback.params;
        const found = bindsSubject(parameter);
        if (found) report(found);
        if (parameter?.type === "Identifier") context.sourceCode.getDeclaredVariables(callback).filter((v) => v.name === parameter.name).forEach(reportMembers);
      },
    };
  },
};

export default { "no-subjects": noSubjects };
