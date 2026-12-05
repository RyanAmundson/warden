import { mkdirSync, rmSync, writeFileSync } from "../io/sinks/files.js";
import { directoryNames, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { commandBytes } from "../io/sources/process-output.js";
import { wallTime } from "../runner/sources/clock.js";
import { basename, join } from "node:path";
import { stringify } from "yaml";
import { compile } from "../compiler/compile.js";
import { RecordError, loadRecords } from "../records/load.js";
import { initialPackUnits } from "./pack-document.js";
import { packCatalog } from "./packs.js";
import { configEntry, withRequired } from "./switch-on.js";
import { lazyWorktreeFiles } from "../runner/changed-git.js";
import { measureBaseline, writeBaseline } from "../runner/baseline.js";
import { verifyBase } from "../runner/changed.js";
import { appendEvidence } from "../runner/evidence.js";
import { type SkillHarness, HOOKS_DIR, doctor, formatDoctor, hooksUnused } from "../runner/doctor.js";

const CONFIG_PATH = ".warden/config.yaml";

const CORE_PATHS = ["**/*.{ts,tsx,js,mjs}"];

const configText = (project: string, entries: Awaited<ReturnType<typeof configEntry>>[], base: string): string =>
  [
    `project: ${JSON.stringify(project)}`,
    `base: ${JSON.stringify(base)}`,
    "packs:",
    ...entries.flatMap(({ id, paths, settings }) => [
      `  - id: ${stringify(id).trimEnd()}`, `    paths: ${JSON.stringify(id === "core" ? CORE_PATHS : paths)}`,
      ...(settings === undefined ? [] : [`    settings: ${JSON.stringify(settings)}`]),
    ]),
    "tierBudgetMs:",
    "  edit: 2000",
    "  commit: 10000",
    "  boundary: 120000",
    "loopBreakerRepeats: 3",
    "",
  ].join("\n");

type Catalog = Awaited<ReturnType<typeof packCatalog>>;

const validatePacks = (catalog: Catalog, requested: string[]): void => {
  const available = catalog.map(({ row }) => row);
  const known = available.map((r) => r.id);
  const action = "Next action: run warden init.";
  if (requested.includes("")) throw new Error(`empty pack id in the --packs list. ${action}`);
  const unknown = requested.filter((id) => !known.includes(id));
  if (unknown.length > 0) throw new Error(`unknown pack ${unknown.join(", ")}; available packs are ${known.join(", ")}. ${action}`);
  const dup = requested.find((id, i) => requested.indexOf(id) !== i);
  if (dup !== undefined) throw new Error(`pack ${dup} is listed more than once. ${action}`);
  if (!requested.includes("core")) throw new Error(`core is required because it carries the rules that protect every other rule. Next action: run warden init --packs core,${requested.join(",")}.`);
};

export async function runInit(root: string, wardenRoot: string, requested: string[] = ["core"], base = "main"): Promise<number> {
  if (readSnapshot(pathExists(join(root, CONFIG_PATH)))) throw new RecordError(join(root, ".warden"), "", "already exists; init refuses to overwrite it");
  verifyBase(root, base, ({ tracking }) => `run warden init --base ${tracking ?? "<an existing branch>"}`);
  const catalog = await packCatalog(root, wardenRoot);
  validatePacks(catalog, requested);
  const warden = join(root, ".warden");
  const wardenExisted = readSnapshot(pathExists(warden));
  const extra = wardenExisted ? readSnapshot(directoryNames(warden)).filter((e) => e !== "packs").map((e) => `.warden/${e}`) : [];
  if (extra.length > 0) throw new Error(`.warden already holds ${extra.join(", ")}, and init must not delete files it did not create. Next action: move or delete ${extra.join(", ")}, then run warden init again.`);
  try {
    const local = catalog.filter(({ row }) => row.source === "local").map(({ row }) => row.id);
    const config = configText(basename(root), await entriesFor(root, catalog, requested), base) + await initialPackUnits(root, local);
    await initialize(root, wardenRoot, config);
  } catch (cause) {
    removeCreated(warden, wardenExisted);
    throw cause;
  }
  if (hooksUnused(root)) readSnapshot(commandBytes("git", ["config", "core.hooksPath", HOOKS_DIR], { cwd: root }));
  appendEvidence((await loadRecords(root, wardenRoot)).config.project, { at: new Date(readSnapshot(wallTime())).toISOString(), kind: "registered", root });
  return runDoctor(root, wardenRoot);
}

function removeCreated(warden: string, wardenExisted: boolean): void {
  if (wardenExisted) for (const entry of readSnapshot(directoryNames(warden))) if (entry !== "packs") rmSync(join(warden, entry), { recursive: true, force: true });
  if (!wardenExisted) rmSync(warden, { recursive: true, force: true });
}

const entriesFor = async (root: string, catalog: Catalog, requested: string[]) => {
  const packs = new Map(catalog.map(({ pack }) => [pack.id, pack]));
  const list = lazyWorktreeFiles(root);
  return Promise.all(withRequired(packs, requested).map((id) => {
    const pack = packs.get(id);
    if (pack === undefined) {
      const available = [...packs.keys()].join(", ");
      throw new Error(`pack ${id} is not in the pack catalog; available packs are ${available}. Next action: add pack ${id} to .warden/packs, or remove it from the requires list of the pack that needs it, then run warden init again.`);
    }
    return configEntry(root, pack, list);
  }));
};

async function initialize(root: string, wardenRoot: string, config: string): Promise<void> {
  mkdirSync(join(root, ".warden"), { recursive: true });
  writeFileSync(join(root, CONFIG_PATH), config);

  const compiled = await compile(root, wardenRoot);
  for (const notice of compiled.notices) process.stderr.write(`${notice}\n`);
  if (compiled.findings.length > 0) {
    throw new RecordError(CONFIG_PATH, "", compiled.findings.map((f) => f.message).join("; "));
  }

  const set = await loadRecords(root, wardenRoot);
  const guardrails = set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.filter((g) => g.kind !== "instruction")));
  const { baseline, files, unparsed } = await measureBaseline(set, guardrails);
  if (unparsed.length > 0) throw new RecordError("", "", `cannot baseline files that do not parse: ${unparsed.join(", ")}. Next action: fix the syntax error, then run warden init again.`);
  writeBaseline(root, baseline);
  const total = Object.values(baseline).reduce((n, e) => n + Object.values(e).reduce((a, b) => a + b, 0), 0);
  process.stdout.write(`Initialized .warden in ${root}: ${guardrails.length} Guardrails, ${total} existing violations baselined across ${files} files.\n`);
}

export async function runDoctor(root: string, wardenRoot: string, harness?: SkillHarness): Promise<number> {
  const health = await doctor(await loadRecords(root, wardenRoot), true, harness);
  process.stdout.write(`${formatDoctor(health)}\n`);
  return health.next === undefined ? 0 : 2;
}
