import { canonicalPath, pathExists, pathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileText } from "../io/sources/file-contents.js";
import { builtinModules, createRequire } from "node:module";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { Node as TsNode } from "typescript";
import { isOsJunk, packFiles } from "../compiler/lock.js";
import { RecordError } from "../records/load.js";
import type { Guardrail } from "../records/types.js";

export const targetOf = (g: Guardrail): string => g.implementation.slice(g.implementation.indexOf(":") + 1);

export interface PackEntry {
  file: string;
  real: string;
  name: string;
  namespace: string;
  guardrail: string;
  implementation: string;
  packDir: string;
  packFile: string;
  pointer: string;
}

type Compiler = typeof import("typescript");

type Call = import("typescript").CallExpression;

interface Walk {
  packDir: string;
  packFile: string;
  pointer: string;
  sources: Set<string>;
  ts: Compiler;
  seen: Set<string>;
  pending: string[];
}

type Confine = Pick<Walk, "packDir" | "packFile" | "pointer">;

interface Specifier {
  spec: string;
  how: "import" | "require";
}

const confined = new Set<string>();

const BUILTINS = new Set(builtinModules);

const RELATIVE = /^\.\.?(\/|$)/;

const refuse = (w: Confine, message: string, action: string): never => {
  throw new RecordError(w.packFile, w.pointer, `${message}. Next action: ${action}, then run warden compile.`);
};

const outside = (w: Confine, file: string, spec: string): never =>
  refuse(w, `${file} imports ${spec}, which is outside the pack folder ${w.packDir}, so the lock cannot see it`, `move what ${spec} provides into ${w.packDir} and import it by a relative path inside that folder`);

const refuseJunk = (w: Confine, message: string): never => refuse(w, message, "rename the file to a name that is not OS junk, and point the code at the new name");

const inside = (w: Confine, path: string): boolean => path.startsWith(`${w.packDir}${sep}`);

const located = (w: Walk, file: string, spec: string, how: "import" | "require"): string => {
  const target = resolve(dirname(file), spec);
  if (how === "require") {
    try {
      return createRequire(file).resolve(spec);
    } catch {
      refuse(w, `${file} requires ${spec}, which names no file that Node can load`, `make ${spec} in ${file} name a file inside ${w.packDir}`);
    }
  } else if (!readSnapshot(pathExists(target))) {
    refuse(w, `${file} imports ${spec}, which names no file`, `make ${spec} in ${file} name a file inside ${w.packDir}, with its extension`);
  } else if (readSnapshot(pathStatus(target)).isDirectory()) {
    refuse(w, `${file} imports the folder ${spec}, which Node's ES module loader refuses`, `import the file inside it by its full name, such as ${spec}/index.js, in ${file}`);
  }
  return target;
};

const follow = (w: Walk, file: string, spec: string, how: "import" | "require"): void => {
  if (spec.startsWith("node:") || BUILTINS.has(spec)) return;
  if (!RELATIVE.test(spec) || !inside(w, resolve(dirname(file), spec))) outside(w, file, spec);
  const target = located(w, file, spec, how);
  const real = readSnapshot(canonicalPath(target));
  if (!inside(w, real)) outside(w, file, spec);
  if (isOsJunk(basename(real)) || isOsJunk(basename(target)) || !w.sources.has(real)) refuseJunk(w, `${file} loads ${spec}, which is an OS junk file that the lock does not hash`);
  w.pending.push(real);
};

const loadsCode = (node: TsNode, ts: Compiler): node is Call =>
  ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"));

const literal = (ts: Compiler, node: TsNode | undefined): string | undefined => (node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined);

const specifierOf = (w: Walk, node: TsNode): Specifier | undefined => {
  const { ts } = w;
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
    const spec = literal(ts, node.moduleSpecifier);
    return spec === undefined ? undefined : { spec, how: "import" };
  }
  if (!loadsCode(node, ts)) return undefined;
  const spec = literal(ts, node.arguments[0]);
  return spec === undefined ? undefined : { spec, how: node.expression.kind === ts.SyntaxKind.ImportKeyword ? "import" : "require" };
};

const visit = (w: Walk, file: string, node: TsNode): void => {
  const target = specifierOf(w, node);
  if (target !== undefined) follow(w, file, target.spec, target.how);
  if (w.ts.isStringLiteralLike(node) && namesJunk(node.text)) refuseJunk(w, `${file} names ${node.text}, an OS junk file that the lock does not hash`);
  w.ts.forEachChild(node, (child) => visit(w, file, child));
};

async function refuseEscapes(packDir: string, entry: string, packFile: string, pointer: string): Promise<void> {
  if (confined.has(entry)) return;
  const sources = new Set((await packFiles(dirname(packDir), basename(packDir))).map((key) => join(dirname(packDir), key)));
  const { default: ts } = await import("typescript");
  if (!inside({ packDir, packFile, pointer }, entry)) {
    throw new RecordError(packFile, pointer, `${entry} is outside the pack folder ${packDir}, so the lock cannot see it. Next action: replace the link with the file itself inside ${packDir}, then run warden compile.`);
  }
  const w: Walk = { packDir, packFile, pointer, sources, ts, seen: new Set(), pending: [entry] };
  while (w.pending.length > 0) {
    const file = w.pending.pop();
    if (file === undefined || w.seen.has(file) || !/\.[cm]?js$/.test(file)) continue;
    w.seen.add(file);
    visit(w, file, ts.createSourceFile(file, readSnapshot(fileText(file, "utf8")), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  }
  confined.add(entry);
}

const namesJunk = (text: string): boolean => {
  const decoded = text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
  return isOsJunk(basename(decoded)) || isOsJunk(basename(decoded.split(/[?#]/, 1)[0] ?? ""));
};

export async function packEntry(g: Guardrail, adapter: string): Promise<PackEntry> {
  const target = targetOf(g);
  const [namespace = "", name] = target.split("/", 2);
  const { packDir } = g;
  const packFile = packDir === undefined ? "pack.yaml" : join(packDir, "pack.yaml");
  const pointer = `/guardrails/${g.id}/implementation`;
  const pack = packDir === undefined ? undefined : basename(packDir);
  if (packDir === undefined || name === undefined || namespace !== pack) {
    throw new RecordError(packFile, pointer, `${adapter}:${target} names no code shipped by this pack. Next action: set implementation of Guardrail ${g.id} to ${adapter}:${pack ?? "<pack>"}/<name> in ${packFile}, then run warden compile.`);
  }
  const file = join(packDir, `${adapter}.js`);
  if (!readSnapshot(pathExists(file))) {
    throw new RecordError(packFile, pointer, `pack ${pack} ships no ${adapter}.js. Next action: add ${file} whose default export maps ${name} to its implementation, then run warden compile.`);
  }
  const real = readSnapshot(canonicalPath(file));
  await refuseEscapes(readSnapshot(canonicalPath(packDir)), real, packFile, pointer);
  return { file, real, name, namespace, guardrail: g.id, implementation: g.implementation, packDir, packFile, pointer };
}
