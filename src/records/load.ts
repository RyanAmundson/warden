import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import { parse } from "yaml";
import { type PackRecord, recordValidator } from "./guards.js";
import { backslashFix, ignoresPathCase, pathCaseKey } from "./paths.js";
import type { Capability, Guardrail, Pack, ProjectConfig, RecordSet, UnitDeclaration, UnitKind } from "./types.js";

export const findWardenRoot = (): string => {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, "packs")) || !existsSync(join(dir, "package.json"))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error("cannot locate the Warden package root");
    dir = parent;
  }
  return dir;
};

export class RecordError extends Error {
  override readonly message: string;

  constructor(
    public readonly file: string,
    public readonly pointer: string,
    message: string,
  ) {
    super(`${file} ${pointer}: ${message}`);
    this.message = message;
    this.name = "RecordError";
  }
}

const codeOf = (cause: unknown): unknown => (typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined);
const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));
export const isFields = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
export function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || !(key in value)) return undefined;
  const field: unknown = Reflect.get(value, key);
  return field;
}

function textOf(params: Record<string, unknown>, key: "additionalProperty" | "missingProperty"): string | undefined {
  const value = params[key];
  return typeof value === "string" ? value : undefined;
}

const leafOf = (pointer: string): string => pointer.split("/").at(-1) ?? "";

function pointerOf(error: ErrorObject): string {
  const leaf = textOf(error.params, "additionalProperty") ?? textOf(error.params, "missingProperty");
  return leaf === undefined ? error.instancePath : `${error.instancePath}/${leaf}`;
}

export async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (cause) {
    if (codeOf(cause) === "ENOENT") return undefined;
    throw cause;
  }
}

function parseYaml(file: string, text: string): unknown {
  try {
    return parse(text);
  } catch (cause) {
    throw new RecordError(file, "", messageOf(cause));
  }
}

const SHAPES: Record<string, string> = {
  id: "a skill id starts with a lowercase letter or digit and contains only those characters and hyphens",
  mustFail: "an example is a non-empty string or a map of relative paths to file contents",
  mustPass: "an example is a non-empty string or a map of relative paths to file contents",
  implementation: "an implementation is <adapter>:<target>, such as eslint:no-var",
  command: "a command replacement uses a single line of unquoted command words and arguments",
};

function invalid(file: string, validate: ValidateFunction): RecordError {
  const shaped = (validate.errors ?? []).find((e) => ["anyOf", "pattern"].includes(e.keyword) && SHAPES[leafOf(e.instancePath)] !== undefined);
  if (shaped !== undefined) {
    const leaf = leafOf(shaped.instancePath);
    const parent = shaped.instancePath.slice(0, -leaf.length - 1);
    return new RecordError(file, shaped.instancePath, `${SHAPES[leaf]}. Next action: fix ${leaf} at ${parent} in ${file}, then run warden compile.`);
  }
  const error = (validate.errors ?? []).find((e) => e.keyword !== "if");
  if (error === undefined) return new RecordError(file, "", "record failed validation");
  const missingProperty = textOf(error.params, "missingProperty");
  const next = missingProperty === undefined ? "" : `. Next action: add ${missingProperty} at ${error.instancePath} in ${file}, then run warden compile.`;
  return new RecordError(file, pointerOf(error), `${error.message ?? "invalid"}${next}`);
}

function refuseBackslashes(file: string, pointer: string, paths: string[]): void {
  paths.forEach((glob, i) => {
    if (!glob.includes("\\")) return;
    throw new RecordError(file, `${pointer}/${i}`, `path ${glob} holds a backslash, which Node's glob matcher does not read as an escape. Next action: write ${backslashFix(glob)} in place of ${glob} in ${file}, then run warden compile.`);
  });
}

const validUnitFolder = (folder: string): boolean =>
  folder === "." || (!/[\\:\p{Cc}]/u.test(folder) &&
    folder.split("/").every((part) => part !== "" && part !== "." && part !== ".."));

const validateUnitLayout = (file: string, pointer: string, layout: string[] | undefined): void => {
  if (layout === undefined) return;
  refuseBackslashes(file, pointer, layout);
  const invalid = layout.findIndex((path) => path.startsWith("/") || path.startsWith("!") || path.split("/").some((part) => part === "" || part === "." || part === ".."));
  if (invalid !== -1) throw new RecordError(file, `${pointer}/${invalid}`, "Use a positive glob relative to the Unit folder.");
};

const validatePublicEntry = (file: string, pointer: string, entry: string | undefined, kind: UnitKind): void => {
  if (entry === undefined) return;
  if (!validUnitFolder(entry) || !/\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry)) {
    throw new RecordError(file, pointer, "Use a JavaScript or TypeScript file path relative to the Unit folder.");
  }
  if (!kind.sections.includes("Interfaces")) {
    throw new RecordError(file, pointer, "Add Interfaces to the Unit kind's required sections to declare a public entry.");
  }
};

interface UnitIndex {
  kinds: Record<string, UnitKind>;
  terms: Set<string>;
  ids: Set<string>;
  folders: Set<string>;
  ignoreCase: boolean;
}

export const declaredKind = (kinds: Record<string, UnitKind> | undefined, kind: string): UnitKind | undefined =>
  kinds !== undefined && Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;

function checkUnitPlacement(file: string, pointer: string, unit: UnitDeclaration, index: UnitIndex): void {
  if (index.ids.has(unit.id)) {
    throw new RecordError(file, `${pointer}/id`, `Unit ${unit.id} is declared more than once.`);
  }
  index.ids.add(unit.id);
  const folder = unit.folder;
  if (!validUnitFolder(folder)) {
    throw new RecordError(file, `${pointer}/folder`, "Use a project-relative folder with forward slashes, or . for the project root.");
  }
  const key = pathCaseKey(folder, index.ignoreCase);
  if (index.folders.has(key)) throw new RecordError(file, `${pointer}/folder`, `Folder ${folder} already has a Unit.`);
  index.folders.add(key);
}

function checkUnitKind(file: string, pointer: string, unit: UnitDeclaration, index: UnitIndex): void {
  const kind = declaredKind(index.kinds, unit.kind);
  if (kind === undefined) {
    throw new RecordError(file, `${pointer}/kind`, `Define Unit kind ${unit.kind} under unitKinds in ${file}.`);
  }
  validatePublicEntry(file, `${pointer}/publicEntry`, unit.publicEntry, kind);
  if (unit.term !== undefined && !index.terms.has(unit.term)) {
    throw new RecordError(file, `${pointer}/term`, `Unit ${unit.id} names undeclared Term ${unit.term}.`);
  }
}

export function validateUnits(file: string, config: ProjectConfig, packs: Pack[], ignoreCase: boolean): void {
  const terms = new Set(packs.flatMap((pack) => pack.terms.map((term) => term.id)));
  const kinds = config.unitKinds ?? {};
  for (const [kind, definition] of Object.entries(kinds)) validateUnitLayout(file, `/unitKinds/${kind}/layout`, definition.layout);
  const index: UnitIndex = { kinds, terms, ids: new Set<string>(), folders: new Set<string>(), ignoreCase };
  for (const [i, unit] of (config.units ?? []).entries()) {
    const pointer = `/units/${i}`;
    checkUnitPlacement(file, pointer, unit, index);
    checkUnitKind(file, pointer, unit, index);
  }
}

export function parseConfig(file: string, text: string): ProjectConfig {
  const config = parseYaml(file, text);
  const validate = recordValidator("config");
  if (!validate(config)) throw invalid(file, validate);
  config.packs.forEach((entry, i) => refuseBackslashes(file, `/packs/${i}/paths`, entry.paths));
  return config;
}

export function checkCapability(file: string, value: Omit<Capability, "pack">): void {
  const validate = recordValidator("capability");
  if (!validate(value)) throw invalid(file, validate);
}

export async function readPack(policyDir: string, wardenRoot: string, id: string, configFile: string): Promise<{ pack: Pack; source: "bundled" | "local" }> {
  const bundled = join(wardenRoot, "packs", id, "pack.yaml");
  const local = join(policyDir, "packs", id, "pack.yaml");
  const [inBundled, inLocal] = await Promise.all([readText(bundled), readText(local)]);
  if (inBundled !== undefined && inLocal !== undefined) {
    throw new RecordError(configFile, "/packs", `pack ${id} exists in both ${bundled} and ${local}`);
  }
  const file = inBundled !== undefined ? bundled : local;
  const text = inBundled ?? inLocal;
  if (text === undefined) {
    throw new RecordError(configFile, "/packs", `pack ${id} not found in ${bundled} or ${local}`);
  }
  if (inBundled !== undefined) return { pack: bundledPack(id, file, text), source: "bundled" };
  return { pack: packed(file, parsePack(id, file, text)), source: "local" };
}

export async function readBundledPacks(wardenRoot: string): Promise<Pack[]> {
  const folder = join(wardenRoot, "packs");
  const entries = await readdir(folder, { withFileTypes: true });
  return Promise.all(entries.filter((entry) => entry.isDirectory()).map(async ({ name }) => {
    const file = join(folder, name, "pack.yaml");
    return bundledPack(name, file, await readFile(file, "utf8"));
  }));
}

const runsAtBoundaryOnly = (guardrail: Guardrail): boolean => guardrail.runs.length === 1 && guardrail.runs[0] === "boundary";

function checkBenchmark(file: string, pointer: string, guardrail: Guardrail): void {
  if (guardrail.benchmark !== "fixed-input") return;
  const { implementation } = guardrail;
  if (guardrail.kind === "model" && (implementation === "system-one:noul" || implementation.startsWith("cmd:")) && runsAtBoundaryOnly(guardrail)) return;
  throw new RecordError(file, pointer, "Fixed-input benchmarking requires a model Guardrail that uses the cmd or System One adapter and runs at the boundary.");
}

function checkScope(file: string, pointer: string, guardrail: Guardrail): void {
  if (guardrail.scope !== "project") return;
  const { implementation } = guardrail;
  const capable = implementation.startsWith("fs:") || implementation === "system-one:noul" || implementation === "tool:registration";
  if (capable && runsAtBoundaryOnly(guardrail)) return;
  throw new RecordError(file, pointer, "Project scope requires the fs, System One, or tool adapter and runs: [boundary].");
}

function checkUnitExample(file: string, pointer: string, guardrail: Guardrail): void {
  if (guardrail.unitExample === undefined) return;
  const { kind, folder, publicEntry } = guardrail.unitExample;
  if (guardrail.scope !== "project" || !guardrail.implementation.startsWith("fs:") || folder === "." || !validUnitFolder(folder)) {
    throw new RecordError(file, pointer, "Use a project-scoped fs Guardrail and a non-root example Unit folder.");
  }
  validateUnitLayout(file, `${pointer}/kind/layout`, kind.layout);
  validatePublicEntry(file, `${pointer}/publicEntry`, publicEntry, kind);
}

function checkGuardrails(file: string, pack: PackRecord): void {
  for (const [practiceIndex, practice] of pack.practices.entries()) {
    for (const [guardrailIndex, guardrail] of practice.guardrails.entries()) {
      const pointer = `/practices/${practiceIndex}/guardrails/${guardrailIndex}`;
      checkBenchmark(file, `${pointer}/benchmark`, guardrail);
      checkScope(file, `${pointer}/scope`, guardrail);
      checkUnitExample(file, `${pointer}/unitExample`, guardrail);
    }
  }
}

const packed = (file: string, pack: PackRecord): Pack => ({
  ...pack, file,
  practices: pack.practices.map((practice) => ({ ...practice, pack: pack.id, guardrails: practice.guardrails.map((g) => ({ ...g, packDir: resolve(dirname(file)) })) })),
  capabilities: (pack.capabilities ?? []).map((capability) => ({ ...capability, pack: pack.id })),
});

function parsePack(id: string, file: string, text: string): PackRecord {
  const pack = parseYaml(file, text);
  const validate = recordValidator("pack");
  if (!validate(pack)) throw invalid(file, validate);
  checkGuardrails(file, pack);
  if (pack.id !== id) {
    throw new RecordError(file, "/id", `pack id ${pack.id} does not match directory ${id}`);
  }
  pack.practices.forEach((practice, i) => refuseBackslashes(file, `/practices/${i}/paths`, practice.paths));
  return pack;
}

const bundledRecords = new Map<string, { text: string; record: PackRecord }>();
const MAX_BUNDLED_RECORDS = 32;
const MAX_CACHED_CHARACTERS = 128 * 1024;

function bundledPack(id: string, file: string, text: string): Pack {
  const saved = bundledRecords.get(id);
  if (saved?.text === text) return packed(file, structuredClone(saved.record));
  const record = parsePack(id, file, text);

  if (text.length <= MAX_CACHED_CHARACTERS) {
    if (!saved && bundledRecords.size >= MAX_BUNDLED_RECORDS) {
      const oldest = bundledRecords.keys().next();
      if (!oldest.done) bundledRecords.delete(oldest.value);
    }
    bundledRecords.set(id, { text, record: structuredClone(record) });
  }
  return packed(file, record);
}

interface SettingsCompiler {
  ajv?: Ajv;
}

function settingsValidator(compiler: SettingsCompiler, file: string, settings: Record<string, unknown>): ValidateFunction {
  try {
    compiler.ajv ??= new Ajv({ useDefaults: true }).addKeyword("detect");
    return compiler.ajv.compile(settings);
  } catch (cause) {
    throw new RecordError(file, "/settings", `is not a valid JSON Schema: ${messageOf(cause)}. Next action: fix settings in ${file}, then run warden compile.`);
  }
}

function settingsError(file: string, pointer: string, pack: Pack, error: ErrorObject | undefined): RecordError {
  const at = error?.instancePath ?? "";
  const extra = error?.keyword === "additionalProperties" ? textOf(error.params, "additionalProperty") : undefined;
  if (extra !== undefined) {
    return new RecordError(file, `${pointer}${at}/${extra}`, `${extra} is not a setting of pack ${pack.id}. Next action: remove or rename ${extra} in the settings${at} of pack ${pack.id} in ${file} to a setting the schema in ${pack.file} declares, then run warden compile.`);
  }
  return new RecordError(file, `${pointer}${at}`, `${error?.message ?? "invalid"} for pack ${pack.id}. Next action: fix settings${at} of pack ${pack.id} in ${file} to match the settings schema in ${pack.file}, then run warden compile.`);
}

function resolveSettings(compiler: SettingsCompiler, pack: Pack, value: unknown, file: string, pointer: string): Record<string, unknown> | undefined {
  if (pack.settings === undefined) {
    if (value === undefined) return undefined;
    throw new RecordError(file, pointer, `pack ${pack.id} declares no settings. Next action: remove settings from pack ${pack.id} in ${file}, then run warden compile.`);
  }
  const validate = settingsValidator(compiler, pack.file, pack.settings);
  const resolved: unknown = structuredClone(value ?? {});
  if (!validate(resolved)) throw settingsError(file, pointer, pack, validate.errors?.[0]);
  if (!isFields(resolved)) throw new RecordError(file, pointer, `must be a map for pack ${pack.id}. Next action: write settings of pack ${pack.id} in ${file} as a map, then run warden compile.`);
  return resolved;
}

export function exampleSet(set: RecordSet): RecordSet {
  const compiler: SettingsCompiler = {};
  return {
    ...set,
    config: {
      ...set.config,
      packs: set.config.packs.map((entry) => {
        const pack = set.packs.find((p) => p.id === entry.id);
        if (pack?.settings === undefined) return entry;
        const examples = pack.settings.examples;
        const example = Array.isArray(examples) ? examples[0] : undefined;
        const settings = resolveSettings(compiler, pack, example, pack.file, "/settings/examples/0");
        return settings === undefined ? entry : { ...entry, settings };
      }),
    },
  };
}

export async function loadRecords(projectRoot: string, wardenRoot: string, source?: string, policyDir = join(projectRoot, ".warden")): Promise<RecordSet> {
  const configFile = join(policyDir, "config.yaml");
  const configText = source ?? await readText(configFile);
  if (configText === undefined) throw new RecordError(configFile, "", "not found. Next action: run warden init.");
  const config = parseConfig(configFile, configText);
  const packs: Pack[] = [];
  const seen = new Set<string>();
  const compiler: SettingsCompiler = {};
  for (const [index, entry] of config.packs.entries()) {
    if (seen.has(entry.id)) {
      throw new RecordError(configFile, "/packs", `pack ${entry.id} is listed more than once`);
    }
    seen.add(entry.id);
    if (entry.enabled === false) continue;
    const { pack } = await readPack(policyDir, wardenRoot, entry.id, configFile);
    const settings = resolveSettings(compiler, pack, entry.settings, configFile, `/packs/${index}/settings`);
    if (settings !== undefined) entry.settings = settings;
    packs.push(pack);
  }
  config.packs = config.packs.filter((entry) => entry.enabled !== false);
  const unitIgnoreCase = config.units !== undefined && ignoresPathCase(projectRoot);
  validateUnits(configFile, config, packs, unitIgnoreCase);
  return { config, packs: packs.sort((a, b) => a.layer - b.layer), root: projectRoot, ...(unitIgnoreCase ? { unitIgnoreCase } : {}) };
}
