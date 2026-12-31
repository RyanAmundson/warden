import { createTempDir, mkdir, rm, writeFile } from "../io/sinks/files.js";
import { commandText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { firstValueFrom } from "rxjs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { missingTools } from "../runner/needs.js";
import { adapters, prefixOf, unknownAdapters } from "../runner/run.js";
import { DidNotFinish, type ExampleTime, runOnCpuTime } from "./cpu-run.js";
import { enabledOn, literalOf, pathGroups } from "../records/paths.js";
import { exampleSet, isFields } from "../records/load.js";
import type { Example, Guardrail, Pack, Practice, RecordSet } from "../records/types.js";
import { type Adapter, PARSE_ERROR, type RunResult } from "../adapters/types.js";
import type { Finding } from "./consistency.js";

const TSCONFIG = JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true }, include: ["**/*.ts"] });

export function withExampleUnits(set: RecordSet, guardrail: Guardrail, folders: string[]): RecordSet {
  const fixture = guardrail.unitExample;
  if (fixture === undefined) return set;
  return { ...set, config: {
    ...set.config,
    unitKinds: { fixture: fixture.kind },
    units: folders.map((folder, i) => ({
      id: `fixture-${i}`, kind: "fixture", folder: posix.join(folder, fixture.folder),
      ...(fixture.publicEntry === undefined ? {} : { publicEntry: fixture.publicEntry }),
    })),
  } };
}

export const examplePrefix = (group: string[] | undefined): string => (group ?? []).map(literalOf).reduce((a, b) => (b.length > a.length ? b : a), "");

export const exampleFile = (group: string[] | undefined): string => `${examplePrefix(group)}warden-example.ts`;

export const exampleTree = (source: Example, file: string): Record<string, string> =>
  typeof source === "string" ? { [posix.normalize(file)]: source } :
    Object.fromEntries(Object.entries(source).map(([path, content]) => [posix.normalize(path), content]));

const SCAFFOLD = ["package.json", "tsconfig.json"];

const ownedBy = (owned: Set<string>) => (key: string): boolean => {
  const path = posix.normalize(key).toLowerCase();
  const first = path.split("/")[0];
  return first === "node_modules" || first === ".warden" || [...owned].some((o) => path === o || path.startsWith(`${o}/`));
};

const adapterOf = (g: Guardrail): Adapter => {
  const adapter = adapters.get(prefixOf(g));
  if (adapter === undefined) throw new Error(`Adapter ${prefixOf(g)} is not registered`);
  return adapter;
};

export const emittedOwnership = (set: RecordSet): ((file: string) => boolean) => {
  const emitted = set.packs
    .flatMap((pack) => pack.practices.flatMap((practice) => practice.guardrails))
    .flatMap((guardrail) => {
      const adapter = guardrail.kind === "instruction" ? undefined : adapters.get(guardrail.implementation.split(":", 1)[0] ?? "");
      return adapter === undefined ? [] : Object.keys(adapter.emit([guardrail], set));
    });
  return ownedBy(new Set([...SCAFFOLD, ...emitted].map((path) => path.toLowerCase())));
};

interface Unremoved {
  project: string;
  cause: string;
}

const isUnremoved = (value: unknown): value is Unremoved =>
  isFields(value) && typeof value.project === "string" && typeof value.cause === "string";

const removalFailure = (reason: unknown): Unremoved => {
  if (isUnremoved(reason)) return reason;
  throw new Error(`Warden could not remove an example project: ${reason instanceof Error ? reason.message : String(reason)}. Next action: delete the folder warden-examples-* in ${tmpdir()}, then run the command again.`);
};

const unremoved = (failures: Unremoved[]): Error =>
  new Error(
    `Warden could not remove ${failures.length === 1 ? "its example project" : `${failures.length} example projects:`} ${failures.map((f) => `${f.project} (${f.cause})`).join(", ")}. Next action: delete ${failures.map((f) => f.project).join(" and ")}, then run the command again.`,
  );

const removals = new Set<Promise<void>>();

export const exampleProjectsRemoved = async (): Promise<void> => {
  const pending = [...removals];
  removals.clear();
  const failures = (await Promise.allSettled(pending)).flatMap((r) => (r.status === "rejected" ? [removalFailure(r.reason)] : []));
  if (failures.length > 0) throw unremoved(failures);
};

export async function thenRemoveExampleProjects(run: () => Promise<void>, report: (cause: unknown) => void): Promise<void> {
  try {
    await run();
  } catch (cause) {
    report(cause);
  }
  try {
    await exampleProjectsRemoved();
  } catch (cause) {
    report(cause);
  }
}

const IDENTITY = { GIT_AUTHOR_NAME: "warden", GIT_AUTHOR_EMAIL: "warden@example.invalid", GIT_COMMITTER_NAME: "warden", GIT_COMMITTER_EMAIL: "warden@example.invalid" };

const git = (project: string, args: string[]): string => {
  const env: NodeJS.ProcessEnv = { ...process.env, ...IDENTITY };
  delete env["GIT_DIR"];
  delete env["GIT_WORK_TREE"];
  delete env["GIT_INDEX_FILE"];
  delete env["GIT_COMMON_DIR"];
  return readSnapshot(commandText("git", args, { cwd: project, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
};

export async function withExampleScaffold<T>(fn: (project: string) => Promise<T>): Promise<T> {
  const project = await firstValueFrom(createTempDir(join(tmpdir(), "warden-examples-")));
  try {
    await writeFile(join(project, "package.json"), "{}\n");
    await writeFile(join(project, "tsconfig.json"), TSCONFIG);
    return await fn(project);
  } finally {
    const removal = rm(project, { recursive: true, force: true }).catch((cause: Error) => Promise.reject<void>({ project, cause: cause.message } satisfies Unremoved));
    removals.add(removal);
    removal.then(() => removals.delete(removal), () => undefined);
  }
}

export function withExampleProject<T>(fn: (project: string, base: string) => Promise<T>): Promise<T> {
  return withExampleScaffold(async (project) => {
    git(project, ["init", "-q"]);
    git(project, ["add", "-A"]);
    git(project, ["-c", "user.name=warden", "-c", "user.email=warden@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "scaffold"]);
    return fn(project, git(project, ["rev-parse", "HEAD"]).trim());
  });
}

interface ExampleOptions {
  hangMs?: number | undefined;
  onTime?: ((time: ExampleTime) => void) | undefined;
}

interface ExampleContext {
  root: string;
  generatedDir: string;
  base: string;
}

interface Checked {
  g: Guardrail;
  file: string;
  groups: string[][];
  packFile: string;
  known: boolean;
}

interface Admission {
  set: RecordSet;
  admitted: (pack: Pack) => boolean;
  owned: (file: string) => boolean;
  ctx: ExampleContext;
  options: ExampleOptions;
  findings: Finding[];
  checked: Checked[];
}

interface GuardrailCheck {
  audit: Admission;
  checked: Checked;
  adapter: Adapter;
  then: string;
}

const LABELS = [["mustFail", "fail"], ["mustPass", "pass"]] as const;
type Labelled = (typeof LABELS)[number];
type Label = Labelled[0];
type Outcome = Labelled[1];

const missingExample = (g: Guardrail, label: Label, then: string): Finding => ({
  code: "example-failed", record: g.id,
  message: `Guardrail ${g.id} has no ${label} example. Next action: add ${label} to Guardrail ${g.id} ${then}`,
});

const unsafeExample = (g: Guardrail, label: Label, path: string, then: string): Finding => ({
  code: "example-unsafe", record: g.id,
  message: `Guardrail ${g.id} ${label} example writes ${path}, which Warden's example project owns (node_modules, .warden, package.json, tsconfig.json, and emitted configs). Next action: move ${path} to another path in the ${label} example of Guardrail ${g.id} ${then}`,
});

const CODES: Record<string, string> = { "over-budget": "over-budget", "did-not-finish": "did-not-finish", "out-of-time": "did-not-finish" };

const outcomeFinding = (check: GuardrailCheck, label: Label, want: Outcome, status: string): Finding => {
  const { g, packFile } = check.checked;
  const message = status === "parse-error"
    ? `Guardrail ${g.id} ${label} example does not parse. Next action: fix the syntax of the ${label} example of Guardrail ${g.id} ${check.then}`
    : status === "over-budget"
      ? `Guardrail ${g.id} used more than its ${g.budgetMs} ms budget of ${g.implementation.startsWith("system-one:") ? "time" : "CPU time"} on its ${label} example. Next action: make the ${label} example of Guardrail ${g.id} finish within ${g.budgetMs} ms ${check.then}`
      : status === "did-not-finish"
        ? `Guardrail ${g.id} did not finish its ${label} example, so Warden stopped it. Next action: find what Guardrail ${g.id} waits for or repeats, and fix it ${check.then}`
        : status === "out-of-time"
        ? `Guardrail ${g.id} did not finish its ${label} example within its ${g.budgetMs} ms budget by the clock, in two tries. Next action: run the same command again, and if it repeats, make the ${label} example of Guardrail ${g.id} finish within ${g.budgetMs} ms ${check.then}`
        : `Guardrail ${g.id} ${label} example did not ${want}. Next action: change the ${label} example of Guardrail ${g.id} in ${packFile} so ${g.implementation} ${want === "pass" ? "passes" : "fails"} on it, then run warden compile.`;
  return { code: CODES[status] ?? "example-failed", record: g.id, message };
};

const outOfTime = (status: string): string => (status === "over-budget" ? "out-of-time" : status);

const checkLabel = async (check: GuardrailCheck, [label, want]: Labelled): Promise<Finding[]> => {
  const { g, file } = check.checked;
  const source = g[label];
  if (source === undefined) return [missingExample(g, label, check.then)];
  const unsafe = typeof source === "string" ? undefined : Object.keys(source).find(check.audit.owned);
  if (unsafe !== undefined) return [unsafeExample(g, label, unsafe, check.then)];
  const { set, ctx, options } = check.audit;
  const run = (): Promise<string> => runExample({ set, g, emitted: check.adapter.emit([g], set), source, file, ctx, options });
  const first = await run();
  const status = first === "over-budget" && prefixOf(g) === "tool" ? outOfTime(await run()) : first;
  return status === want ? [] : [outcomeFinding(check, label, want, status)];
};

const checkGuardrail = async (audit: Admission, checked: Checked, then: string): Promise<void> => {
  audit.checked.push(checked);
  if (checked.known || missingTools(checked.g).length > 0) return;
  const check: GuardrailCheck = { audit, checked, adapter: adapterOf(checked.g), then };
  for (const labelled of LABELS) audit.findings.push(...(await checkLabel(check, labelled)));
};

const checkPractice = async (audit: Admission, pack: Pack, practice: Practice): Promise<void> => {
  const groups = pathGroups(practice.paths, audit.set.config.packs.find((p) => p.id === pack.id)?.paths ?? []);
  const file = exampleFile(groups[0]);
  for (const g of practice.guardrails) {
    if (g.kind === "instruction") continue;
    await checkGuardrail(audit, { g, file, groups, packFile: pack.file, known: audit.admitted(pack) }, `in ${pack.file}, then run warden compile.`);
  }
};

const checkPacks = async (audit: Admission): Promise<void> => {
  for (const pack of audit.set.packs) for (const practice of pack.practices) await checkPractice(audit, pack, practice);
};

const conflictsWith = (first: Checked, other: Checked): boolean =>
  other.g !== first.g && !(first.known && other.known) && !other.g.implementation.startsWith("cmd:") && other.g.scope !== "project" && enabledOn(first.file, other.groups);

const crossUnfinished = (code: "did-not-finish" | "over-budget", first: Checked, { g, packFile }: Checked): Finding => {
  const what = code === "over-budget" ? `went over its ${g.budgetMs} ms budget on` : "did not finish on";
  const then = code === "over-budget" ? "" : ", so Warden stopped it";
  return { code, record: g.id, message: `Guardrail ${g.id} ${what} the mustPass example of Guardrail ${first.g.id}${then}. Next action: find what Guardrail ${g.id} waits for or repeats, and fix it in ${packFile}, then run warden compile.` };
};

const crossFindings = async (set: RecordSet, checked: Checked[], ctx: ExampleContext, options: ExampleOptions): Promise<Finding[]> => {
  const findings: Finding[] = [];
  for (const first of checked) {
    const source = first.g.mustPass;
    if (typeof source !== "string") continue;
    for (const other of checked) {
      if (!conflictsWith(first, other)) continue;
      const adapter = adapterOf(other.g);
      const status = await runExample({ set, g: other.g, emitted: adapter.emit([other.g], set), source, file: first.file, ctx, options });
      if (status === "did-not-finish" || status === "over-budget") findings.push(crossUnfinished(status, first, other));
      if (status === "fail") findings.push({ code: "example-conflict", record: first.g.id, message: `Guardrail ${first.g.id} mustPass example fails Guardrail ${other.g.id}. Next action: change the mustPass example of Guardrail ${first.g.id} in ${first.packFile} so it also passes ${other.g.id}, then run warden compile.` });
    }
  }
  return findings;
};

export async function runExamples(project: RecordSet, admitted: (pack: Pack) => boolean = () => false, options: ExampleOptions = {}): Promise<Finding[]> {
  const set = exampleSet(project);
  const unknown = unknownAdapters(set).map(({ code, record, message }) => ({ code, record, message }));
  if (unknown.length > 0) return unknown;
  if (set.packs.every(admitted)) return [];
  const findings: Finding[] = [];
  await withExampleProject(async (root, base) => {
    const audit: Admission = { set, admitted, owned: emittedOwnership(set), ctx: { root, generatedDir: join(root, ".warden/generated"), base }, options, findings, checked: [] };
    await checkPacks(audit);
    findings.push(...(await crossFindings(set, audit.checked, audit.ctx, options)));
  });
  return findings;
}

interface ExampleRun {
  set: RecordSet;
  g: Guardrail;
  emitted: Record<string, string>;
  source: Example;
  file: string;
  ctx: ExampleContext;
  options?: ExampleOptions;
}

const writeExample = async (root: string, emitted: Record<string, string>, tree: Record<string, string>, made: string[]): Promise<void> => {
  for (const [path, content] of Object.entries(emitted)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  for (const [path, content] of Object.entries(tree)) {
    const dir = await mkdir(dirname(join(root, path)), { recursive: true });
    if (dir !== undefined) made.push(dir);
    await writeFile(join(root, path), content);
  }
};

const removeExample = async (root: string, tree: Record<string, string>, made: string[]): Promise<void> => {
  for (const path of Object.keys(tree)) await rm(join(root, path), { force: true });
  for (const dir of made) await rm(dir, { recursive: true, force: true });
};

const statusOf = (g: Guardrail, own: RunResult | undefined): string => {
  if (own === undefined) throw new Error(`no result for guardrail ${g.id}`);
  if (own.status === "killed" || own.overBudget === true || (own.judgment?.liveMs ?? 0) > g.budgetMs) return "over-budget";
  return own.judgment?.verdict === "needs-review" ? "needs-review" : own.status;
};

export async function runExample({ set, g, emitted, source, file, ctx, options }: ExampleRun): Promise<string> {
  const tree = exampleTree(source, file);
  const made: string[] = [];
  try {
    await writeExample(ctx.root, emitted, tree, made);
    const { results, clockMs } = await runOnCpuTime(withExampleUnits(set, g, [""]), g, Object.keys(tree), { ctx: g.exampleToolCommands ? { ...ctx, toolCommands: g.exampleToolCommands } : ctx, hangMs: options?.hangMs });
    if (results.some((r) => r.guardrail === PARSE_ERROR && r.status === "fail")) return "parse-error";
    const own = results.find((r) => r.guardrail === g.id);
    options?.onTime?.({ guardrail: g.id, budgetMs: g.budgetMs, cpuMs: own?.ms ?? 0, clockMs });
    return statusOf(g, own);
  } catch (cause) {
    if (cause instanceof DidNotFinish) return "did-not-finish";
    throw cause;
  } finally {
    await removeExample(ctx.root, tree, made);
  }
}
