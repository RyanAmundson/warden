import { canonicalPath, existingPathStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileBytes } from "../io/sources/file-contents.js";
import { delimiter, dirname, join, posix, resolve } from "node:path";
import { RecordError } from "../records/load.js";
import { simple } from "./command-dispatch.js";
import { argumentFiles, NODE_ENTRY_EXTENSIONS, PACK_PROGRAM, type Program, type ProgramKind, type SourceOwner, projectKey, refuseCommand, scriptNamed, type Walk } from "./command-files.js";
import { lex } from "./command-lexer.js";
import { PROJECT_SOURCE } from "./lock.js";

const MODULE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

const NODE_SHEBANG = /^#!.*\b(?:node|tsx|ts-node|bun|deno)\b/;

const SHELL_SHEBANG = /^#!.*\b(?:sh|bash|zsh|dash)\b/;

const SHELL_SCRIPT = /\.(?:sh|bash|zsh)$/;

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](\.{1,2}\/[^"']*)["']/g;

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

const UNRESOLVED_PACK = "does not resolve to a file in its signed pack sources";

const isModule = (full: string, kind: ProgramKind | undefined, text: string): boolean =>
  kind === "node" || MODULE.test(full) || NODE_SHEBANG.test(text);

const isScript = (full: string, kind: ProgramKind | undefined, text: string): boolean =>
  kind === "shell" || SHELL_SCRIPT.test(full) || SHELL_SHEBANG.test(text);

const addModule = (w: Walk, dir: string, spec: string): void => {
  const base = resolve(dir, spec);
  const candidates = [base, ...EXTENSIONS.map((e) => base + e), ...(/\.[cm]?js$/.test(base) ? [base.replace(/js$/, "ts"), base.replace(/\.js$/, ".tsx")] : []), ...EXTENSIONS.map((e) => join(base, `index${e}`))];
  const found = candidates.find((f) => readSnapshot(existingPathStatus(f))?.isFile() === true);
  if (found !== undefined) addFile(w, dir, found);
};

export const addNodeImports = (w: Walk, dir: string, text: string): void => {
  for (const match of text.matchAll(IMPORT)) {
    const spec = match[1];
    if (spec !== undefined) addModule(w, dir, spec);
  }
};

export const addFile = (w: Walk, cwd: string, path: string, kind?: ProgramKind): void => {
  const full = resolve(cwd, path);
  const key = projectKey(w, full);
  if (key === undefined) return;
  const captured = key in w.out;
  if (captured && (kind !== "node" || w.nodeModules.has(key))) return;
  const bytes = captured ? Buffer.from(w.out[key] ?? "", "latin1") : readSnapshot(fileBytes(full));
  w.out[key] = bytes.toString("latin1");
  const text = bytes.toString("utf8");
  if (isModule(full, kind, text)) {
    w.nodeModules.add(key);
    addNodeImports(w, dirname(full), text);
  } else if (isScript(full, kind, text)) walk({ ...w, strict: false }, text, cwd);
};

const packRelativePath = (path: string): boolean =>
  path !== ".." && !path.startsWith("../") && !path.startsWith("/");

const mainOf = (manifest: string): unknown => {
  const parsed: unknown = JSON.parse(manifest.replace(/^\uFEFF/, ""));
  if (typeof parsed !== "object" || parsed === null || !("main" in parsed)) return undefined;
  return parsed.main;
};

const nodePackEntry = (path: string, sources: ReadonlyMap<string, string>): boolean => {
  const file = (name: string): boolean =>
    name !== "." && !name.endsWith("/") && NODE_ENTRY_EXTENSIONS.some((extension) => sources.has(name + extension));
  const index = (name: string): boolean =>
    NODE_ENTRY_EXTENSIONS.slice(1).some((extension) => sources.has(posix.join(name, `index${extension}`)));
  if (file(path)) return true;
  const manifest = sources.get(posix.join(path, "package.json"));
  if (manifest !== undefined) {
    const main = mainOf(manifest);
    if (typeof main === "string" && main !== "") {
      const target = posix.normalize(posix.join(path, main));
      if (posix.isAbsolute(main) || !packRelativePath(target)) return false;
      if (file(target) || index(target)) return true;
    }
  }
  return index(path);
};

interface PackUse {
  path: string;
  raw: string;
  kind: ProgramKind | undefined;
}

const inPackSources = (use: PackUse, owner: SourceOwner, packSources: ReadonlyMap<string, string>): boolean =>
  use.kind === "node" && owner.exactNodeEntry !== true ? nodePackEntry(use.path, packSources) : !use.raw.endsWith("/") && packSources.has(use.path);

const packProblem = (use: PackUse, owner: SourceOwner): string | undefined => {
  const { packSources } = owner;
  if (packSources === undefined || !packRelativePath(use.path)) return UNRESOLVED_PACK;
  try {
    return inPackSources(use, owner, packSources) ? undefined : UNRESOLVED_PACK;
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause;
    return `has an invalid package.json at ${posix.join(use.path, "package.json")}`;
  }
};

export const addProgram = (w: Walk, program: Program): void => {
  const { cwd, word, kind } = program;
  const raw = PACK_PROGRAM.exec(word)?.[1];
  if (raw === undefined) {
    if (word.includes("$")) return refuseCommand(w, `${program.form}, whose program is named through a variable`, argumentFiles(w, cwd, program.rest ?? []));
    addFile(w, cwd, word, kind);
    return;
  }
  const { file, id } = w.owner;
  const problem = packProblem({ path: posix.normalize(raw), raw, kind }, w.owner);
  if (problem === undefined) return;
  throw new RecordError(file, `/guardrails/${id}/implementation`,
    `Guardrail ${id} names ${word}, which ${problem}. Next action: use a pack-relative file name under WARDEN_PACK_DIR in ${file}, then run warden compile.`);
};

export const resolveBare = (w: Walk, word: string): string[] =>
  [...(process.env.PATH ?? "").split(delimiter).filter((d) => d !== ""), join(w.root, "node_modules", ".bin")].flatMap((dir) => {
    const candidate = join(resolve(w.root, dir), word);
    return readSnapshot(existingPathStatus(candidate))?.isFile() === true ? [readSnapshot(canonicalPath(candidate))] : [];
  });

const alreadyTraced = (w: Walk, key: string): boolean => key in w.out && (!w.strict || w.strictScripts.has(key));

interface ScriptHook {
  name: string;
  n: string;
  manager: string | undefined;
}

const traceScript = (w: Walk, hook: ScriptHook): void => {
  const key = `${PROJECT_SOURCE}package.json#scripts/${hook.n}`;
  const body = scriptNamed(w.scripts, hook.n);
  if (typeof body !== "string" || alreadyTraced(w, key)) return;
  w.out[key] = body;
  if (w.strict) w.strictScripts.add(key);
  try {
    walk(w, body, w.root);
  } catch (cause) {
    if (!(cause instanceof RecordError) || hook.n === hook.name || hook.manager === undefined) throw cause;
    const id = w.owner.id;
    throw new RecordError(w.owner.file, `/guardrails/${id}/implementation`, `Warden cannot trace package.json script ${hook.n}, which ${hook.manager} may run alongside ${hook.name}. Next action: call the Guardrail's check file directly, then run warden compile.`);
  }
};

export const runPackageScript = (w: Walk, name: string, manager?: string): void => {
  for (const n of [`pre${name}`, name, `post${name}`]) traceScript(w, { name, n, manager });
};

export function walk(w: Walk, text: string, cwd: string): void {
  const stack: string[] = [];
  let here = cwd;
  let words: string[] = [];
  const flush = (): void => {
    if (words.length > 0) here = simple(w, words, here);
    words = [];
  };
  for (const t of lex(text)) {
    if ("word" in t) words.push(t.word);
    else if ("sub" in t) walk(w, t.sub, here);
    else if ("unresolved" in t) refuseCommand(w, `\`${t.unresolved}\``, argumentFiles(w, here, lex(t.unresolved).flatMap((x) => ("word" in x ? [x.word] : []))));
    else {
      flush();
      if (t.op === "(") stack.push(here);
      else if (t.op === ")") here = stack.pop() ?? cwd;
    }
  }
  flush();
}
