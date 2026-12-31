import { canonicalPath, linkStatus, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { processText } from "../io/sources/process-output.js";
import { readFileText } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { fileText } from "../io/sources/file-contents.js";
import { wardenHome } from "../runner/evidence.js";
import { monotonicTime } from "../runner/sources/clock.js";
import { extname, isAbsolute, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { RecordError } from "../records/load.js";
import { enabledOn, pathGroups } from "../records/paths.js";
import { unitLookup } from "../records/units.js";
import type { Guardrail, Term } from "../records/types.js";
import { type PackEntry, packEntry } from "./pack-code.js";
import { inSandbox } from "./sandbox.js";
import { sha256 } from "../compiler/lock.js";
import type { FileInput, InputValidation, RuleInputs } from "../runner/input-receipts.js";
import { checkedTarget } from "./types.js";
import type { Adapter, RunContext, RunResult, Violation } from "./types.js";

interface Edge {
  target: string;
  specifier: string;
  line: number;
}

interface Found {
  file: string;
  line?: number;
  endLine?: number;
  message: string;
  doThis?: string;
}

interface Entry {
  guardrail: string;
  groups: string[][];
  settings?: Record<string, unknown>;
}

type TreeId = "fs" | "graph" | "module";

interface Rules {
  terms: Pick<Term, "id" | "bans">[];
  entries: Entry[];
}

type Structure = NonNullable<RunContext["unitStructure"]> & { owners: Record<string, string | null> };

let nextScene = 0;

interface Scene {
  sequence: number;
  id: TreeId;
  ctx: RunContext;
  files: string[];
  rules: Rules;
  read: (file: string) => string;
  imports: Map<string, Edge[]> | undefined;
  known: Set<string>;
  nonRegular: Set<string>;
  projectRoot: string | undefined;
  structure: Structure | undefined;
  loadModule: ((file: string) => unknown) | undefined;
  prepMs: number;
}

const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const lineStarts = (text: string): number[] => {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
};

const lineAt = (starts: number[], pos: number): number => {
  let [low, high] = [0, starts.length - 1];
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if ((starts[mid] ?? 0) <= pos) low = mid;
    else high = mid - 1;
  }
  return low + 1;
};

const compilerOptions = async (root: string): Promise<import("typescript").CompilerOptions> => {
  const { default: ts } = await import("typescript");
  const base = { allowJs: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const file = join(root, "tsconfig.json");
  if (!readSnapshot(pathExists(file))) return base;
  const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
  if (error !== undefined) {
    throw new RecordError(file, "", `does not parse: ${ts.flattenDiagnosticMessageText(error.messageText, "\n")}. Next action: fix ${file}, then run the same warden command again.`);
  }
  return { ...ts.parseJsonConfigFileContent(config, { ...ts.sys, readDirectory: () => [] }, root).options, allowJs: true };
};

const memoizePath = <T>(lookup: (path: string) => T): ((path: string) => T) => {
  const values = new Map<string, { value: T }>();
  return (path) => {
    let found = values.get(path);
    if (found === undefined) {
      found = { value: lookup(path) };
      values.set(path, found);
    }
    return found.value;
  };
};

export async function importGraph(root: string, files: string[], read: (file: string) => string): Promise<Map<string, Edge[]>> {
  const { default: ts } = await import("typescript");
  const options = await compilerOptions(root);
  const cache = ts.createModuleResolutionCache(root, (name) => name, options);
  const host = {
    ...ts.sys,
    fileExists: memoizePath(ts.sys.fileExists),
    directoryExists: memoizePath(ts.sys.directoryExists),
  };
  const graph = new Map<string, Edge[]>();
  for (const file of files) {
    if (!CODE.test(file)) continue;
    const edges: Edge[] = [];
    graph.set(file, edges);
    const text = read(file);
    const { importedFiles } = ts.preProcessFile(text, true, true);
    if (importedFiles.length === 0) continue;
    const starts = lineStarts(text);
    const from = join(root, file);
    for (const imported of importedFiles) {
      const resolved = ts.resolveModuleName(imported.fileName, from, options, host, cache).resolvedModule;
      if (resolved === undefined || resolved.isExternalLibraryImport === true) continue;
      const target = relative(root, resolved.resolvedFileName).split(sep).join("/");
      if (!target.startsWith("../")) edges.push({ target, specifier: imported.fileName, line: lineAt(starts, imported.pos) });
    }
  }
  return graph;
}

const generated = (id: string): string => `.warden/generated/${id}.rules.json`;

const LOADER = fileURLToPath(new URL(`./module-loader${extname(fileURLToPath(import.meta.url))}`, import.meta.url));

const LOAD_TIMEOUT_MS = 120_000;

const loadError = (stderr: string): string => {
  const lines = stderr.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return lines.find((line) => /^[A-Za-z]*Error\b/.test(line)) ?? lines.at(-1) ?? "it printed nothing";
};

const moduleLoader = (root: string): ((file: string) => unknown) => {
  const loaded = new Map<string, { value: unknown } | { error: string }>();
  return (file) => {
    let result = loaded.get(file);
    if (result === undefined) {
      const child = readSnapshot(processText(process.execPath, [LOADER, join(root, file), join(wardenHome(), "transpiled")], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: LOAD_TIMEOUT_MS, stdio: ["ignore", "ignore", "pipe", "pipe"] }));
      const written = typeof child.output[3] === "string" ? child.output[3] : "";
      if (child.error !== undefined) result = { error: `${file} did not load: ${child.error.message}` };
      else if (child.status !== 0) result = { error: `${file} did not load: ${loadError(child.stderr)}` };
      else if (written === "") result = { error: `${file} did not load: it exited before Warden's loader wrote its exports` };
      else result = { value: JSON.parse(written) };
      loaded.set(file, result);
    }
    if ("error" in result) throw new Error(result.error);
    return result.value;
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

const isEntry = (value: unknown): value is Entry =>
  isRecord(value) && typeof value.guardrail === "string" && Array.isArray(value.groups) && value.groups.every(isStringList) && (value.settings === undefined || isRecord(value.settings));

const isTerm = (value: unknown): value is Pick<Term, "id" | "bans"> => isRecord(value) && typeof value.id === "string" && isStringList(value.bans);

const isRules = (value: unknown): value is Rules =>
  isRecord(value) && Array.isArray(value.terms) && value.terms.every(isTerm) && Array.isArray(value.entries) && value.entries.every(isEntry);

const rulesOf = async (id: TreeId, ctx: RunContext): Promise<Rules> => {
  const parsed: unknown = JSON.parse(await firstValueFrom(readFileText(join(ctx.generatedDir, `${id}.rules.json`), "utf8")));
  if (!isRules(parsed)) throw new RecordError(generated(id), "", "is not a rule file Warden compiled. Next action: run warden compile.");
  return parsed;
};

const sourceCache = (ctx: RunContext): ((file: string) => string) => {
  const texts = new Map<string, string>();
  return (file) => {
    let text = texts.get(file);
    if (text === undefined) {
      text = readSnapshot(fileText(join(ctx.root, file), "utf8"));
      texts.set(file, text);
    }
    return text;
  };
};

const structureOf = (files: string[], unitStructure: RunContext["unitStructure"]): Structure | undefined => {
  if (unitStructure === undefined) return undefined;
  const owner = unitLookup(unitStructure.units, unitStructure.ignoreCase);
  return { ...unitStructure, owners: Object.fromEntries(files.map((file) => [file, owner(posix.dirname(file))?.id ?? null])) };
};

const sceneOf = async (id: TreeId, files: string[], ctx: RunContext): Promise<Scene> => {
  const rules = await rulesOf(id, ctx);
  const read = sourceCache(ctx);
  const start = readSnapshot(monotonicTime());
  const imports = id === "graph" ? await importGraph(ctx.root, files, read) : undefined;
  const projectRoot = ctx.projectInventory === undefined ? undefined : readSnapshot(canonicalPath(ctx.root));
  const structure = structureOf(files, ctx.unitStructure);
  const prepMs = readSnapshot(monotonicTime()) - start + (ctx.projectInventory?.discoveryMs ?? 0);
  const loadModule = id === "module" ? moduleLoader(ctx.root) : undefined;
  return { sequence: ++nextScene, id, ctx, files, rules, read, imports, known: new Set(files), nonRegular: new Set(ctx.projectInventory?.nonRegular), projectRoot, structure, loadModule, prepMs };
};

const filesFor = (g: Guardrail, entry: Entry, scene: Scene): string[] =>
  g.scope === "project" ? scene.files : scene.files.filter((f) => enabledOn(f, entry.groups));

const inputOf = (g: Guardrail, entry: Entry, scene: Scene) => ({
  files: filesFor(g, entry, scene),
  ...(scene.nonRegular.size > 0 ? { nonRegular: [...scene.nonRegular] } : {}),
  all: scene.files,
  ...(scene.imports === undefined ? {} : { imports: [...scene.imports] }),
  settings: entry.settings ?? {},
  options: g.options ?? null,
  terms: scene.rules.terms,
  ...(scene.loadModule === undefined ? {} : { loads: true }),
  ...(g.scope === "project" && scene.structure !== undefined ? { unitStructure: scene.structure } : {}),
});

const insideWorktree = (scene: Scene, file: string, verb: string): void => {
  if (!scene.known.has(file)) throw new Error(`${file} is not one of the files the check was given`);
  const root = scene.projectRoot ?? readSnapshot(canonicalPath(scene.ctx.root));
  const path = join(root, file);
  const rel = relative(root, readSnapshot(canonicalPath(path)));
  if (scene.nonRegular.has(file) || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`) || (scene.projectRoot !== undefined && !readSnapshot(linkStatus(path)).isFile())) {
    throw new Error(`${file} must be a regular file in the worktree to be ${verb}`);
  }
};

const given = (scene: Scene, file: string): string => {
  if (scene.projectRoot === undefined) {
    if (!scene.known.has(file)) throw new Error(`${file} is not one of the files the check was given`);
  } else insideWorktree(scene, file, "read");
  return scene.read(file);
};

const loadFor = (scene: Scene): ((file: string) => unknown) | undefined => {
  const loader = scene.loadModule;
  if (loader === undefined) return undefined;
  return (file) => {
    insideWorktree(scene, file, "loaded");
    return loader(file);
  };
};

const violationsOf = (g: Guardrail, code: PackEntry, scene: Scene, found: Found[]): Violation[] =>
  found.map((v): Violation => {
    if (!scene.known.has(v.file) && !(g.scope === "project" && v.file === "")) {
      throw new RecordError(code.file, "", `${g.implementation} reported ${v.file}, which is not one of the files it was given. Next action: make ${g.implementation} in ${code.file} report only files from its input, then run warden compile.`);
    }
    return { guardrail: g.id, file: v.file, line: v.line ?? 1, ...(v.endLine === undefined ? {} : { endLine: v.endLine }), message: v.message, ...(v.doThis === undefined ? {} : { doThis: v.doThis }) };
  });

function observeInput<T>(files: Map<string, FileInput>, access: FileInput["access"], read: (path: string) => T, capture: boolean): (path: string) => T {
  if (!capture) return read;
  return (path) => {
    const input = { path, access, source: "checkout" as const };
    const key = JSON.stringify([access, path]);
    try {
      const value = read(path);
      const content = typeof value === "string" ? value : JSON.stringify(value);
      files.set(key, { ...input, outcome: "used", sha256: sha256(content) });
      return value;
    } catch (cause) {
      files.set(key, { ...input, outcome: "error", detail: cause instanceof Error ? cause.message : String(cause) });
      throw cause;
    }
  };
}

const runGuardrail = async (g: Guardrail, scene: Scene): Promise<RunResult> => {
  const entry = scene.rules.entries.find((e) => e.guardrail === g.id);
  if (entry === undefined) throw new RecordError(generated(scene.id), "", `has no entry for Guardrail ${g.id}. Next action: run warden compile.`);
  const code = await packEntry(g, scene.id);
  const capture = code.namespace === "plugin-compliance";
  const scope = JSON.stringify([scene.sequence, g.scope, entry.groups, entry.settings, g.options, capture ? g.id : null]);
  const job = { kind: "tree", entry: code, scope, input: inputOf(g, entry, scene) };
  const files = new Map<string, FileInput>();
  const read = observeInput(files, "read", (file) => given(scene, file), capture);
  const loader = loadFor(scene);
  const load = loader === undefined ? undefined : observeInput(files, "load", loader, capture);
  const { found, ms, problem, noTarget, validation } = await inSandbox<{ found: Found[]; ms: number; problem?: string; noTarget?: string; validation: InputValidation[] }>(
    code, job, read, { signal: scene.ctx.signal, load },
  );
  const inputs: RuleInputs | undefined = capture
    ? { pack: code.namespace, rule: g.id, coverage: "partial", files: [...files.values()], settings: [], validation }
    : undefined;
  const evidence = inputs === undefined ? {} : { inputs };
  const violations = violationsOf(g, code, scene, found);
  const msWithSetup = scene.prepMs + ms;
  if (problem && !violations.length) return { guardrail: g.id, status: "error", violations, ms: msWithSetup, problem, ...evidence };
  const verdict = checkedTarget(violations, !noTarget && job.input.files.length > 0, noTarget ?? "No files match the rule scope.");
  return { guardrail: g.id, ...verdict, violations, ms: msWithSetup, ...evidence };
};

const emitTree = (id: TreeId): Adapter["emit"] => (gs, set) => {
  const entries = gs.map((g): Entry => {
    const pack = set.packs.find((p) => p.practices.some((x) => x.guardrails.includes(g)));
    const practice = pack?.practices.find((x) => x.guardrails.includes(g));
    if (pack === undefined || practice === undefined) throw new Error(`guardrail ${g.id} belongs to no practice`);
    const settings = set.config.packs.find((p) => p.id === pack.id)?.settings;
    return { guardrail: g.id, groups: pathGroups(practice.paths, set.config.packs.find((p) => p.id === pack.id)?.paths ?? []), ...(settings === undefined ? {} : { settings }) };
  });
  const terms = set.packs.flatMap((p) => p.terms.map(({ id: term, bans }) => ({ id: term, bans })));
  return { [generated(id)]: `${JSON.stringify({ terms, entries }, null, 2)}\n` };
};

const runTree = (id: TreeId): Adapter["run"] => async (gs, files, ctx) => {
  const scene = await sceneOf(id, files, ctx);
  const out: RunResult[] = [];
  for (const g of gs) out.push(await runGuardrail(g, scene));
  return out;
};

const treeAdapter = (id: TreeId): Adapter => ({ id, wholeTree: true, emit: emitTree(id), run: runTree(id) });

export const fsAdapter = treeAdapter("fs");

export const graphAdapter = treeAdapter("graph");

export const moduleAdapter = treeAdapter("module");
