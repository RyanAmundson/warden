// Compares what a project's behavior records claim with the tests that name those behaviors.
import { posix } from "node:path";

const TEST_FILE = /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;
const MARKER = /\[bhv:([^\]\s]+)\]/g;
const COMMENT = /@behavior\s+([\w.-]+)/g;
const CLAIMS = new Set(["tested", "verified"]);
const TITLED = new Set(["it", "test", "describe", "suite"]);
const OFF = new Set(["skip", "todo", "fixme"]);
const OFF_NAMES = { xit: "it", xtest: "test", xdescribe: "describe" };

const holds = (file, folder) => folder === "." || file.startsWith(`${folder}/`);
const isRecord = (file) => posix.basename(file) === ".feature.json"
  || (posix.basename(posix.dirname(file)) === "behaviors" && file.endsWith(".json") && !file.endsWith(".schema.json"));

const lineOfId = (text, id) => {
  const at = text.indexOf(`"id": ${JSON.stringify(id)}`);
  return at === -1 ? 1 : text.slice(0, at).split("\n").length;
};

function recordsIn(file, text) {
  const found = [];
  // A .feature.json describes its own folder. A shared behaviors folder describes no one place.
  const folder = posix.basename(file) === ".feature.json" ? posix.dirname(file) : undefined;
  const walk = (value) => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "behaviors" && Array.isArray(child)) {
        for (const item of child) {
          if (typeof item?.id === "string") found.push({ id: item.id, file, folder, line: lineOfId(text, item.id), status: item.status, testRef: item.testRef, tests: [] });
        }
      }
      walk(child);
    }
  };
  walk(JSON.parse(text));
  return found;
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

// A call that gives a test or a group its title. `test.step` and `test.skip(condition)` in a body give none.
function titledCall(ts, node) {
  if (!ts.isCallExpression(node)) return undefined;
  const [root, ...rest] = calleeParts(ts, node);
  if (!TITLED.has(root) || rest.includes("step")) return undefined;
  if (node.arguments.length < 2 && !rest.includes("todo")) return undefined;
  return { off: rest.some((part) => OFF.has(part)), group: root === "describe" || root === "suite" || rest.includes("describe") };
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

// The behavior an id means in one test file: the nearest feature that holds the file, or else the only one with that id.
function resolve(candidates, file) {
  if (candidates === undefined) return "unknown";
  const around = candidates.filter((item) => item.folder !== undefined && holds(file, item.folder));
  const depth = Math.max(...around.map((item) => item.folder.length));
  const nearest = around.filter((item) => item.folder.length === depth);
  if (nearest.length === 1) return nearest[0];
  return nearest.length === 0 && candidates.length === 1 ? candidates[0] : "shared";
}

// Both rules ask for the same reading, so the second one reuses it when nothing changed.
let last;
function linked({ ts, read, settings, files, all }) {
  const skipped = new Set(["node_modules", ...(settings.skipFolders ?? [])]);
  const texts = files
    .filter((file) => (isRecord(file) || TEST_FILE.test(file)) && !file.split("/").some((part) => skipped.has(part)))
    .map((file) => [file, read(file)]);
  if (last?.texts.length === texts.length && last.texts.every(([file, text], index) => file === texts[index][0] && text === texts[index][1])) return last;
  const records = [];
  const broken = [];
  for (const [file, text] of texts) {
    if (!isRecord(file)) continue;
    try {
      records.push(...recordsIn(file, text));
    } catch (cause) {
      broken.push({ file, line: 1, message: `This file does not parse, so its behaviors cannot be checked: ${cause.message}`, doThis: `Fix the JSON in ${file}.` });
    }
  }
  const byId = new Map();
  for (const record of records) {
    if (!byId.has(record.id)) byId.set(record.id, []);
    byId.get(record.id).push(record);
  }
  const loose = [];
  const named = new Set();
  for (const [file, text] of texts) {
    if (isRecord(file)) continue;
    for (const link of linksIn(ts, file, text)) {
      named.add(link.id);
      const target = resolve(byId.get(link.id), file);
      if (typeof target === "string") loose.push({ ...link, why: target });
      else target.tests.push(link);
    }
  }
  last = { texts, records, broken, loose, named, all: new Set(all) };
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
