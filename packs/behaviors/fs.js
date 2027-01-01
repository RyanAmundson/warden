// Compares what a project's behavior records claim with the tests that name those behaviors.
import { posix } from "node:path";

const TEST_FILE = /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;
const MARKER = /\[bhv:([^\]\s]+)\]/g;
const COMMENT = /@behavior\s+([\w-]+(?:\.[\w-]+)*)/g;
const CLAIMS = new Set(["tested", "verified"]);
const TITLED = new Set(["it", "test", "describe", "suite"]);
const OFF = new Set(["skip", "todo", "fixme"]);
const OFF_NAMES = { xit: "it", xtest: "test", xdescribe: "describe" };

// The folders that hold a file, nearest first.
const foldersAbove = (file) => {
  const folder = posix.dirname(file);
  return folder === posix.dirname(folder) ? [folder] : [folder, ...foldersAbove(folder)];
};
const isRecord = (file) => posix.basename(file) === ".feature.json"
  || (posix.basename(posix.dirname(file)) === "behaviors" && file.endsWith(".json") && !file.endsWith(".schema.json"));

const lineOfId = (text, id) => {
  const at = text.indexOf(`"id": ${JSON.stringify(id)}`);
  return at === -1 ? 1 : text.slice(0, at).split("\n").length;
};

// Every `behaviors` list in a value, at any depth.
const behaviorLists = (value) => {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [...(key === "behaviors" && Array.isArray(child) ? [child] : []), ...behaviorLists(child)]);
};

function recordsIn(file, text) {
  // A .feature.json describes its own folder. A shared behaviors folder describes no one place.
  const folder = posix.basename(file) === ".feature.json" ? posix.dirname(file) : undefined;
  return behaviorLists(JSON.parse(text)).flat()
    .filter((item) => typeof item?.id === "string")
    .map(({ id, status, testRef }) => ({ id, file, folder, line: lineOfId(text, id), status, testRef, tests: [] }));
}

// `it.skip.each(rows)` as ["it", "skip", "each"].
function calleeParts(ts, node) {
  const parts = [];
  let at = node;
  for (;;) {
    if (ts.isCallExpression(at)) at = at.expression;
    else if (ts.isTaggedTemplateExpression(at)) at = at.tag;
    else if (ts.isPropertyAccessExpression(at)) {
      parts.push(at.name.text);
      at = at.expression;
    } else break;
  }
  if (!ts.isIdentifier(at)) return [];
  const off = OFF_NAMES[at.text];
  return [...(off ? [off, "skip"] : [at.text]), ...parts.reverse()];
}

const bodyOf = (ts, node) => node.arguments.find((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument))?.body;

// `it("title", { skip: true }, run)`. A condition may be false, so only a plain yes or a reason turns the test off.
const offByOption = (ts, node) => node.arguments.slice(1).filter(ts.isObjectLiteralExpression).some(({ properties }) => properties.some((property) =>
  ts.isPropertyAssignment(property) && OFF.has(property.name.getText())
  && (property.initializer.kind === ts.SyntaxKind.TrueKeyword || ts.isStringLiteralLike(property.initializer))));

// `test.skip()` or `test.skip(true, "why")` as a statement of a body, which turns off the test or group around it.
const offInBody = (ts, body) => body !== undefined && ts.isBlock(body) && body.statements.some((statement) => {
  if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) return false;
  const [root, ...rest] = calleeParts(ts, statement.expression);
  const [condition] = statement.expression.arguments;
  return (root === "test" || root === "it") && rest.some((part) => OFF.has(part)) && (condition === undefined || condition.kind === ts.SyntaxKind.TrueKeyword);
});

// A group is off when it is empty, or when it holds tests and none of them runs. Tests made by a helper can't be seen, so they count as running.
function groupIsOff(ts, body) {
  if (body === undefined || !ts.isBlock(body)) return false;
  if (body.statements.length === 0) return true;
  let tests = 0;
  const runs = (node) => {
    const call = titledCall(ts, node);
    if (!call) return ts.forEachChild(node, runs) === true;
    tests += 1;
    return !call.off;
  };
  return !body.statements.some(runs) && tests > 0;
}

// `it("title")`: a title with no body is a test still to be written. `it.each(rows)` also has one argument, and gives no title.
const isUnwritten = (ts, node, rest) => node.arguments.length === 1 && rest.at(-1) !== "each"
  && textOf(ts, ts.isTemplateExpression(node.arguments[0]) ? node.arguments[0].head : node.arguments[0]) !== undefined;

// `test.skip(condition, "why")`, whose second argument is the reason.
const isConditionalSkip = (ts, node) => node.arguments[1] !== undefined && ts.isStringLiteralLike(node.arguments[1]);

const givesTitle = (ts, node, [root, ...rest]) => TITLED.has(root) && !rest.includes("step") && !isConditionalSkip(ts, node)
  && (node.arguments.length > 1 || rest.includes("todo") || isUnwritten(ts, node, rest));

const isGroup = ([root, ...rest]) => root === "describe" || root === "suite" || rest.includes("describe");

// A call that gives a test or a group its title. `test.step` gives none.
function titledCall(ts, node) {
  if (!ts.isCallExpression(node)) return undefined;
  const parts = calleeParts(ts, node);
  if (!givesTitle(ts, node, parts)) return undefined;
  const group = isGroup(parts);
  const body = bodyOf(ts, node);
  const markedOff = parts.slice(1).some((part) => OFF.has(part)) || isUnwritten(ts, node, parts.slice(1)) || offByOption(ts, node);
  return { off: markedOff || offInBody(ts, body) || (group && groupIsOff(ts, body)), group };
}

const textOf = (ts, node) => ts.isStringLiteralLike(node) || node.kind === ts.SyntaxKind.TemplateHead
  || node.kind === ts.SyntaxKind.TemplateMiddle || node.kind === ts.SyntaxKind.TemplateTail ? node.text : undefined;

const lineAt = (source, position) => source.getLineAndCharacterOfPosition(position).line + 1;

// The tests whose titles hold a marker. A table of titles above the tests counts. A string inside a test's body does not.
function namedInTitles(ts, file, source) {
  const found = [];
  const visit = (node, off, inBody) => {
    const call = titledCall(ts, node);
    if (call) {
      const isOff = off || call.off;
      visit(node.expression, isOff, inBody);
      node.arguments.forEach((argument, index) => visit(argument, isOff, inBody || (index > 0 && !call.group)));
      return;
    }
    const text = inBody ? undefined : textOf(ts, node);
    if (text !== undefined) {
      for (const [, id] of text.matchAll(MARKER)) found.push({ id, file, line: lineAt(source, node.getStart(source)), off });
    }
    ts.forEachChild(node, (child) => visit(child, off, inBody));
  };
  visit(source, false, false);
  return found;
}

// `@behavior <id>` in a comment directly above a test or a group.
function namedInComments(ts, file, source, text) {
  const found = [];
  const seen = new Set();
  const visit = (node, off) => {
    const call = titledCall(ts, node);
    const isOff = off || Boolean(call?.off);
    if (call) {
      const statement = ts.findAncestor(node, ts.isStatement) ?? node;
      for (const range of ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? []) {
        if (seen.has(range.pos)) continue;
        seen.add(range.pos);
        for (const match of text.slice(range.pos, range.end).matchAll(COMMENT)) {
          found.push({ id: match[1], file, line: lineAt(source, range.pos + match.index), off: isOff });
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, isOff));
  };
  visit(source, false);
  return found;
}

function linksIn(ts, file, text) {
  const marked = text.includes("[bhv:");
  const commented = text.includes("@behavior");
  if (!marked && !commented) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  return [...(marked ? namedInTitles(ts, file, source) : []), ...(commented ? namedInComments(ts, file, source, text) : [])];
}

// The records of each id, also by folder, so finding the nearest one doesn't search them all for every test.
const recordsById = (records) => new Map([...Map.groupBy(records, (record) => record.id)]
  .map(([id, items]) => [id, { items, byFolder: Map.groupBy(items, (record) => record.folder) }]));

// The behavior an id means in one test file: the nearest feature that holds the file, or else the only one with that id.
function resolve(known, file) {
  if (known === undefined) return "unknown";
  const nearest = foldersAbove(file).map((folder) => known.byFolder.get(folder)).find((items) => items !== undefined) ?? [];
  if (nearest.length === 1) return nearest[0];
  return nearest.length === 0 && known.items.length === 1 ? known.items[0] : "shared";
}

// Every readable record, and a finding for each file that does not parse.
function readRecords(texts) {
  const records = [];
  const broken = [];
  for (const [file, text] of texts.filter(([name]) => isRecord(name))) {
    try {
      records.push(...recordsIn(file, text));
    } catch (cause) {
      broken.push({ file, line: 1, message: `This file does not parse, so its behaviors cannot be checked: ${cause.message}`, doThis: `Fix the JSON in ${file}.` });
    }
  }
  return { records, broken };
}

// Gives each record the tests that name it. Returns every id a test names, and the names that mean no one record.
function linkTests(ts, texts, records) {
  const byId = recordsById(records);
  const loose = [];
  const named = new Set();
  for (const link of texts.filter(([name]) => !isRecord(name)).flatMap(([file, text]) => linksIn(ts, file, text))) {
    named.add(link.id);
    const target = resolve(byId.get(link.id), link.file);
    if (typeof target === "string") loose.push({ ...link, why: target });
    else target.tests.push(link);
  }
  return { loose, named };
}

const sameFiles = (before, now) => before.size === now.length && now.every((file) => before.has(file));
const sameTexts = (before, now) => before.length === now.length && before.every(([file, text], index) => file === now[index][0] && text === now[index][1]);

// Both rules ask for the same reading, so the second one reuses it when nothing changed.
let last;
function linked({ ts, read, settings, files, all }) {
  const skipped = new Set(["node_modules", ...(settings.skipFolders ?? [])]);
  const texts = files
    .filter((file) => (isRecord(file) || TEST_FILE.test(file)) && !file.split("/").some((part) => skipped.has(part)))
    .map((file) => [file, read(file)]);
  if (last && sameTexts(last.texts, texts) && sameFiles(last.all, all)) return last;
  const { records, broken } = readRecords(texts);
  last = { texts, records, broken, ...linkTests(ts, texts, records), all: new Set(all) };
  return last;
}

function claim(record, all, named) {
  const { id, file, line, status, testRef, tests } = record;
  const says = `${id} says "${status}", but`;
  const running = tests.filter((test) => !test.off);
  if (tests.length === 0 && named.has(id)) {
    return [{
      file, line,
      message: `${says} the tests that name it mean another record with the same id, or could mean either.`,
      doThis: "Give each behavior its own id, or keep one record if both say the same thing.",
    }];
  }
  if (running.length === 0) {
    const [off] = tests;
    return [{
      file, line,
      message: off ? `${says} the only test that names it is skipped: ${off.file}:${off.line}.` : `${says} no test names it.`,
      doThis: `If a test proves it, put [bhv:${id}] in that test's title. If none does, set the status to implemented, or to defined if the code doesn't do it.`,
    }];
  }
  const ref = typeof testRef === "string" ? testRef.replace(/#.*$|:\d+$/, "") : undefined;
  if (ref === undefined || running.some((test) => test.file === ref)) return [];
  return [{
    file, line,
    message: `${id} gives ${ref} as its test, but that file does not ${all.has(ref) ? "name it" : "exist"}.`,
    doThis: `Set testRef to ${running[0].file}#${id}.`,
  }];
}

const LOOSE = {
  unknown: { says: "which no record has", doThis: "Correct the id, record the behavior, or take the name out of the test." },
  shared: { says: "which more than one record has, so it counts for none", doThis: "Give each behavior its own id, or move the test into the folder of the feature it means." },
};

export default {
  "claims-hold": (input) => {
    const { records, broken, named, all } = linked(input);
    return [...broken, ...records.filter((record) => CLAIMS.has(record.status)).flatMap((record) => claim(record, all, named))];
  },
  "names-exist": (input) => linked(input).loose.map(({ id, file, line, why }) => ({
    file, line, message: `This test names the behavior ${id}, ${LOOSE[why].says}.`, doThis: LOOSE[why].doThis,
  })),
};
