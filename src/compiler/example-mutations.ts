import { join } from "node:path";
import { adapters } from "../runner/run.js";
import { pathGroups } from "../records/paths.js";
import { RecordError, exampleSet } from "../records/load.js";
import type { Example, Guardrail, Pack, Practice, RecordSet } from "../records/types.js";
import { emittedOwnership, exampleFile, exampleTree, runExample, withExampleProject } from "./examples.js";
import { canonicalJson } from "./lock.js";

interface MutationMeasurement {
  pack: string;
  guardrail: string;
  caught: string[];
  missed: string[];
}

interface MutationSubject {
  pack: Pack;
  practice: Practice;
  g: Guardrail;
}

const mutationSubjects = (set: RecordSet, selected: string | undefined): MutationSubject[] =>
  set.packs.flatMap((pack) => pack.practices.flatMap((practice) =>
    practice.guardrails.filter((g) => g.kind !== "instruction" && (selected === undefined || [practice.id, g.id].includes(selected)))
      .map((g) => ({ pack, practice, g }))))
    .filter(({ g }) => g.mutations !== undefined);

const exampleOf = (file: string, g: Guardrail, label: "mustFail" | "mustPass"): Example => {
  const source = g[label];
  if (source === undefined) {
    throw new RecordError(file, `/guardrails/${g.id}/${label}`, `Guardrail ${g.id} has no ${label} example. Next action: add ${label} to Guardrail ${g.id} in ${file} before measuring mutations.`);
  }
  return source;
};

interface MutationRun {
  set: RecordSet;
  g: Guardrail;
  emitted: Record<string, string>;
  file: string;
  pointer: string;
  owned: (file: string) => boolean;
  pack: Pack;
}

const runVariant = (run: MutationRun, label: string, variant: Example): Promise<string> => {
  const reserved = typeof variant === "string" ? undefined : Object.keys(variant).find(run.owned);
  if (reserved !== undefined) throw new RecordError(run.pack.file, run.pointer, `Example ${label} writes Warden-owned ${reserved}. Next action: move the example to another path.`);
  return withExampleProject((root, base) => runExample({ set: run.set, g: run.g, emitted: run.emitted, source: variant, file: run.file, ctx: { root, generatedDir: join(root, ".warden/generated"), base } }));
};

interface Mutations {
  run: MutationRun;
  identity: (source: Example) => string;
  seen: Set<string>;
  row: MutationMeasurement;
}

const recordVariant = async (m: Mutations, [id, variant]: [string, Example]): Promise<void> => {
  const { pack, pointer } = m.run;
  const content = m.identity(variant);
  if (m.seen.has(content)) throw new RecordError(pack.file, `${pointer}/${id}`, "The mutation duplicates an admission example or another variant. Next action: supply a distinct example of the same violation.");
  m.seen.add(content);
  const result = await runVariant(m.run, id, variant);
  if (result !== "pass" && result !== "fail") throw new RecordError(pack.file, `${pointer}/${id}`, `The mutation returned ${result}. Next action: make the variant valid and within budget before measuring it.`);
  (result === "fail" ? m.row.caught : m.row.missed).push(id);
};

const measureMutations = async (set: RecordSet, { pack, practice, g }: MutationSubject, owned: (file: string) => boolean): Promise<MutationMeasurement> => {
  const groups = pathGroups(practice.paths, set.config.packs.find((p) => p.id === pack.id)?.paths ?? []);
  const file = exampleFile(groups[0]);
  const adapter = adapters.get(g.implementation.split(":", 1)[0] ?? "");
  if (adapter === undefined) throw new RecordError(pack.file, "/implementation", `Unknown adapter for Guardrail ${g.id}. Next action: run warden compile.`);
  const control = exampleOf(pack.file, g, "mustFail");
  const identity = (source: Example): string => canonicalJson(exampleTree(source, file));
  const m: Mutations = {
    identity,
    seen: new Set([identity(control), identity(exampleOf(pack.file, g, "mustPass"))]),
    row: { pack: pack.id, guardrail: g.id, caught: [], missed: [] },
    run: { set, g, emitted: adapter.emit([g], set), file, pointer: `/guardrails/${g.id}/mutations`, owned, pack },
  };
  const status = await runVariant(m.run, "mustFail", control);
  if (status !== "fail") throw new RecordError(pack.file, m.run.pointer, `The mustFail control returned ${status}. Next action: repair the control before measuring mutations.`);
  for (const sample of Object.entries(g.mutations ?? {})) await recordVariant(m, sample);
  return m.row;
};

export async function runMutations(project: RecordSet, selected: string | undefined): Promise<MutationMeasurement[]> {
  const set = exampleSet(project);
  const subjects = mutationSubjects(set, selected);
  if (selected !== undefined && subjects.length === 0) {
    throw new RecordError("", "/rule", `No selected Guardrail declares mutations for "${selected}". Next action: declare named must-fail variants in the owning pack and compile it.`);
  }
  if (subjects.length === 0) return [];
  const owned = emittedOwnership(set);
  const measured: MutationMeasurement[] = [];
  for (const subject of subjects) measured.push(await measureMutations(set, subject, owned));
  return measured;
}
