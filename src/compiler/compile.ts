import { waitingForAuditReview } from "../review/audit-requirements.js";
import { mkdir, rename, rm, writeFile } from "../io/sinks/files.js";
import { entryStatus, listEntries, readFileText } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { dirname, join, sep } from "node:path";
import { PROJECT_TSCONFIG, TscConfigError, tscConfigSources } from "../adapters/tsc-config.js";
import { targetOf } from "../adapters/pack-code.js";
import { bundledScript } from "../adapters/cmd.js";
import { isFields, RecordError, loadRecords, readPack, readText } from "../records/load.js";
import type { Guardrail, Pack, RecordSet } from "../records/types.js";
import { BASELINE_PATH, measureBaseline, readBaseline, writeBaseline } from "../runner/baseline.js";
import { hasCommit, isRepository } from "../runner/changed.js";
import { SIGNERS_FILE, readBaseLock } from "../runner/tamper.js";
import { adapters, prefixOf, refuseUnknownAdapters } from "../runner/run.js";
import { waitingRules } from "../runner/needs.js";
import { admit } from "./bench.js";
import { checkConsistency, type Finding } from "./consistency.js";
import { CHAT_GLOSSARY, COMMAND_REPLACEMENTS, COMMIT_HOOK, commitHook, stamp } from "./emit.js";
import { runExamples } from "./examples.js";
import { type SourceOwner } from "./command-files.js";
import { commandSources } from "./command-sources.js";
import { LOCK_PATH, type Lock, type PackageScripts, computeLock, packFiles, packageVersion, scriptsOf, sha256 } from "./lock.js";
import { checkCommands, commandReplacements, emitSkills, SKILLS_DIR } from "./skills.js";

interface PackSources {
  files: Record<string, string>;
  byDir: Map<string, Map<string, string>>;
}

const readSource = async (file: string): Promise<string> => {
  const source = await readText(file);
  if (source === undefined) throw new RecordError(file, "", "file not found");
  return source;
};

const packSourceFiles = async (set: RecordSet, projectRoot: string, wardenRoot: string): Promise<PackSources> => {
  const out: PackSources = { files: {}, byDir: new Map() };
  for (const { id } of set.config.packs) {
    for (const [dir, base] of [[`packs/${id}`, wardenRoot], [`.warden/packs/${id}`, projectRoot]] as const) {
      const relativeSources = new Map<string, string>();
      out.byDir.set(join(base, dir), relativeSources);
      for (const key of await packFiles(base, dir)) {
        const source = await readSource(join(base, key));
        out.files[key] = source;
        relativeSources.set(key.slice(dir.length + 1), source);
      }
    }
  }
  return out;
};

const typedSources = async (projectRoot: string, guardrails: Guardrail[], typed: boolean): Promise<Record<string, string>> => {
  if (!(typed && guardrails.some((g) => g.kind !== "instruction" && prefixOf(g) === "tsc"))) return {};
  try {
    return await tscConfigSources(projectRoot);
  } catch (cause) {
    if (!(cause instanceof TscConfigError)) throw cause;
    throw new RecordError(cause.file, "", cause.message);
  }
};

const ownerOf = (g: Guardrail, packSources: Map<string, Map<string, string>>): SourceOwner => {
  const dir = g.packDir;
  const sources = dir === undefined ? undefined : packSources.get(dir);
  const command = targetOf(g);
  return {
    file: dir === undefined ? "" : join(dir, "pack.yaml"), id: g.id,
    ...(sources === undefined ? {} : { packSources: sources }),
    exactNodeEntry: bundledScript(command, dir) !== undefined,
  };
};

interface CommandQuery {
  guardrails: Guardrail[];
  projectRoot: string;
  scripts: PackageScripts;
  packSources: Map<string, Map<string, string>>;
}

const commandSourceFiles = (query: CommandQuery): Record<string, string> => {
  const out: Record<string, string> = {};
  const { guardrails, projectRoot, scripts, packSources } = query;
  for (const g of guardrails) {
    if (!g.implementation.startsWith("cmd:")) continue;
    Object.assign(out, commandSources(projectRoot, targetOf(g), g.sources ?? [], { scripts, owner: ownerOf(g, packSources) }));
  }
  return out;
};

const sourceFiles = async (set: RecordSet, projectRoot: string, wardenRoot: string, typed: boolean): Promise<Record<string, string>> => {
  const configFile = join(projectRoot, ".warden/config.yaml");
  const config = await readText(configFile);
  if (config === undefined) throw new RecordError(configFile, "", "file not found");
  const out: Record<string, string> = { ".warden/config.yaml": config };
  const signers = await readText(join(wardenRoot, SIGNERS_FILE));
  if (signers !== undefined) out[SIGNERS_FILE] = signers;
  const packed = await packSourceFiles(set, projectRoot, wardenRoot);
  Object.assign(out, packed.files);
  const guardrails = set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails));
  const scripts = scriptsOf(projectRoot);
  Object.assign(out, await typedSources(projectRoot, guardrails, typed));
  Object.assign(out, commandSourceFiles({ guardrails, projectRoot, scripts, packSources: packed.byDir }));
  return out;
};

const emitAll = (set: RecordSet): Record<string, string> => {
  refuseUnknownAdapters(set);
  const groups = new Map<string, Guardrail[]>();
  for (const g of set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails))) {
    if (g.kind === "instruction") continue;
    const prefix = prefixOf(g);
    groups.set(prefix, [...(groups.get(prefix) ?? []), g]);
  }
  const emitted: Record<string, string> = {};
  for (const [prefix, gs] of groups) {
    const adapter = adapters.get(prefix);
    if (adapter === undefined) throw new Error(`Adapter ${prefix} is not registered`);
    for (const [path, content] of Object.entries(adapter.emit(gs, set))) {
      if (path in emitted) throw new Error(`more than one adapter emits ${path}`);
      emitted[path] = content;
    }
  }
  return emitted;
};

const writeAll = async (root: string, outputs: Record<string, string>): Promise<void> => {
  const staged: [string, string][] = [];
  try {
    for (const [file, content] of Object.entries(outputs)) {
      const target = join(root, file);
      const temp = `${target}.warden-tmp-${process.pid}`;
      await mkdir(dirname(target), { recursive: true });
      await writeFile(temp, content, { mode: file === COMMIT_HOOK ? 0o755 : 0o644 });
      staged.push([temp, target]);
    }
    for (const [temp, target] of staged) await rename(temp, target);
  } finally {
    for (const [temp] of staged) await rm(temp, { force: true });
  }
};

interface Expected {
  lock: Lock;
  files: Record<string, string>;
}

export const wardenVersion = async (wardenRoot: string): Promise<string> => {
  const file = join(wardenRoot, "package.json");
  const version = packageVersion(file, JSON.parse(await firstValueFrom(readFileText(file, "utf8"))));
  if (typeof version !== "string") throw new Error(`${file} declares no version`);
  return version;
};

const hasTsConfig = (projectRoot: string): boolean => readSnapshot(pathExists(join(projectRoot, PROJECT_TSCONFIG)));

export async function expectedOutputs(set: RecordSet, projectRoot: string, wardenRoot: string, typed = true): Promise<Expected> {
  const version = await wardenVersion(wardenRoot);
  const sources = await sourceFiles(set, projectRoot, wardenRoot, typed && hasTsConfig(projectRoot));
  return buildOutputs(set, version, sources);
}

function buildOutputs(set: RecordSet, version: string, sources: Record<string, string>): Expected {
  const sourceHash = sha256(
    Object.entries(sources)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, content]) => `${path}\0${content}\0`)
      .join(""),
  );

  const emitted: Record<string, string> = { ...emitAll(set), [COMMIT_HOOK]: commitHook(version, set.config.base) };
  if (set.packs.some((pack) => pack.id === "glossary")) {
    emitted[CHAT_GLOSSARY] = JSON.stringify({ project: set.config.project, terms: set.packs.flatMap((pack) => pack.terms) });
  }
  const replacements = commandReplacements(set);
  if (replacements.length > 0) emitted[COMMAND_REPLACEMENTS] = JSON.stringify({ replacements });
  for (const [path, content] of Object.entries(emitSkills(set))) {
    if (path in emitted) throw new Error(`more than one output is ${path}`);
    emitted[path] = content;
  }
  const files = Object.fromEntries(Object.entries(emitted).map(([key, content]) => [key, stamp(key, content, version, sourceHash)]));
  return { lock: computeLock(set, files, sources, version), files };
}

interface PriorLock {
  guardrails: unknown;
  generated: Record<string, unknown> | undefined;
}

const previousLock = (text: string | undefined): PriorLock | undefined => {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (!isFields(value)) return undefined;
    const { guardrails, generated } = value;
    return { guardrails, generated: isFields(generated) ? generated : undefined };
  } catch {
    return undefined;
  }
};

const isSkillPath = (file: string): boolean => {
  const [id, name, extra] = file.slice(SKILLS_DIR.length + 1).split("/");
  return file.startsWith(`${SKILLS_DIR}/`) && /^[a-z0-9][a-z0-9-]*$/.test(id ?? "") && name === "SKILL.md" && extra === undefined;
};

const isDirectory = async (directory: string): Promise<boolean> => {
  const entry = await firstValueFrom(entryStatus(directory)).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return undefined;
    throw cause;
  });
  return entry?.isDirectory() === true;
};

const removeRetired = async (root: string, file: string): Promise<void> => {
  let directory = root;
  for (const segment of dirname(file).split("/")) {
    directory = join(directory, segment);
    if (!(await isDirectory(directory))) break;
    if (directory === join(root, dirname(file))) await rm(join(root, file), { force: true });
  }
};

const retireOutputs = async (root: string, previous: PriorLock | undefined, outputs: Record<string, string>): Promise<void> => {
  for (const file of Object.keys(previous?.generated ?? {})) {
    const retired = isSkillPath(file) || file === CHAT_GLOSSARY || file === COMMAND_REPLACEMENTS || /^\.warden\/generated\/(?:eslint|fs|graph|module)\.rules\.json$/.test(file);
    if (retired && !(file in outputs)) await removeRetired(root, file);
  }
};

const packDirs = async (dir: string): Promise<string[]> => {
  const entries = await firstValueFrom(listEntries(dir, { withFileTypes: true })).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return entries.filter((e) => e.isDirectory()).map((e) => e.name);
};

export async function practicesElsewhere(set: RecordSet, wardenRoot: string): Promise<Map<string, string>> {
  const elsewhere = new Map<string, string>();
  const enabled = new Set(set.packs.flatMap((p) => p.practices.map((x) => x.id)));
  if (set.packs.every((p) => p.practices.every((x) => x.conflictsWith.every((id) => enabled.has(id))))) return elsewhere;
  const on = new Set(set.packs.map((p) => p.id));
  const configFile = join(set.root, ".warden", "config.yaml");
  const ids = [...(await packDirs(join(wardenRoot, "packs"))), ...(await packDirs(join(set.root, ".warden", "packs")))];
  for (const id of new Set(ids)) {
    if (on.has(id)) continue;
    if ((await readText(join(wardenRoot, "packs", id, "pack.yaml"))) === undefined && (await readText(join(set.root, ".warden", "packs", id, "pack.yaml"))) === undefined) continue;
    const { pack } = await readPack(join(set.root, ".warden"), wardenRoot, id, configFile);
    for (const practice of pack.practices) elsewhere.set(practice.id, pack.id);
  }
  return elsewhere;
}

interface Compiled {
  findings: Finding[];
  written: string[];
  notices: string[];
}

const guardrailsAtBase = (root: string, base: string): Record<string, unknown> =>
  hasCommit(root, base) ? (readBaseLock(root, base)?.guardrails ?? {}) : {};

const baselineNew = async (projectRoot: string, set: RecordSet, prior: PriorLock, done: Compiled): Promise<Compiled> => {
  const previous = prior.guardrails;
  if (previous === undefined || !isRepository(projectRoot)) return done;
  if (previous === null || typeof previous !== "object") {
    throw new RecordError(join(projectRoot, LOCK_PATH), "/guardrails", "is not a map of Guardrails, so Warden cannot tell which Guardrails the previous compile locked, and it wrote no baseline for new Guardrails. Next action: restore .warden/lock.json from version control, then run warden compile.");
  }
  const checked = set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.filter((g) => g.kind !== "instruction")));
  const atBase = guardrailsAtBase(projectRoot, set.config.base);
  const added = new Set(checked.filter((g) => !(g.id in previous) && !(g.id in atBase)).map((g) => g.id));
  const prefixes = new Set(checked.filter((g) => added.has(g.id)).map(prefixOf));
  const { baseline } = await measureBaseline(set, checked.filter((g) => prefixes.has(prefixOf(g))));
  const located = Object.entries(baseline)
    .filter(([id]) => added.has(id))
    .map(([id, entries]) => [id, Object.fromEntries(Object.entries(entries).filter(([file]) => file !== ""))] as const)
    .filter(([, entries]) => Object.keys(entries).length > 0);
  if (located.length === 0) return done;
  writeBaseline(projectRoot, { ...readBaseline(projectRoot), ...Object.fromEntries(located) });
  return { ...done, written: [...done.written, BASELINE_PATH] };
};

export async function compile(projectRoot: string, wardenRoot: string): Promise<Compiled> {
  const set = await loadRecords(projectRoot, wardenRoot);
  const sources = await sourceFiles(set, projectRoot, wardenRoot, hasTsConfig(projectRoot));
  const bundled = (pack: Pack): boolean => pack.file.startsWith(join(wardenRoot, "packs") + sep);
  const findings = [...checkConsistency(set, await practicesElsewhere(set, wardenRoot)), ...(await runExamples(set, bundled)), ...(await checkCommands(set, wardenRoot))];
  if (findings.length > 0) return { findings, written: [], notices: [] };
  const version = await wardenVersion(wardenRoot);
  const { findings: slow, notices } = await admit(set, version, bundled);
  if (slow.length > 0) return { findings: slow, written: [], notices };

  const { lock, files: outputs } = buildOutputs(set, version, sources);

  const prior = previousLock(await readText(join(projectRoot, LOCK_PATH)));
  await writeAll(projectRoot, outputs);
  await retireOutputs(projectRoot, prior, outputs);
  await writeAll(projectRoot, { [LOCK_PATH]: `${JSON.stringify(lock, null, 2)}\n` });
  const done: Compiled = { findings: [], written: [...Object.keys(outputs), LOCK_PATH], notices };
  for (const [id, reason] of Object.entries(waitingForAuditReview(set))) done.notices.push(`NEEDS INPUT  ${id}  ${reason}`);
  for (const [rule, needs] of waitingRules(set, projectRoot, { enabling: true })) done.notices.push(`NEEDS INPUT  ${rule}  ${needs}`);
  if (prior === undefined) return done;
  return baselineNew(projectRoot, set, prior, done);
}
