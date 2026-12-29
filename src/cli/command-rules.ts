import { dirname, join } from "node:path";
import { firstValueFrom } from "rxjs";
import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { pathExists } from "../io/sources/paths.js";
import { isFields, parseConfig, readPack } from "../records/load.js";
import type { Guardrail, RecordSet } from "../records/types.js";
import { commonDir } from "../runner/changed.js";
import { now } from "../runner/daemon-state.js";
import { readEnrollments } from "../runner/enrollment-record.js";
import { type Evidence, appendEvidence, readEvidenceTail, wardenHome } from "../runner/evidence.js";
import { runGuardrails } from "../runner/run.js";
import { optionalRecordText } from "../runner/sources/record-files.js";
import { canonicalCheckout } from "../runner/sources/watch-targets.js";

const PACK = "resource-discipline";

const EVIDENCE_BYTES = 16 * 1024 * 1024;

const selectedProjects = async (): Promise<string[]> => {
  const text = await firstValueFrom(optionalRecordText(join(wardenHome(), "daemon", `${PACK}.json`)));
  const settings: unknown = text === undefined ? undefined : JSON.parse(text);
  if (!isFields(settings) || settings.commands !== "report" || !Array.isArray(settings.projects)) return [];
  return settings.projects.filter((project) => typeof project === "string");
};

const repositoryOf = (directory: string): string | undefined => {
  try {
    return commonDir(directory);
  } catch {
    return undefined;
  }
};

const enrolledProject = async (repository: string): Promise<string | undefined> => {
  for (const { project, root } of readEnrollments().values()) {
    if (!readSnapshot(pathExists(root))) continue;
    if (repositoryOf(await firstValueFrom(canonicalCheckout(root))) === repository) return project;
  }
  return undefined;
};

const configuredProject = (directory: string): string | undefined => {
  const file = join(directory, ".warden", "config.yaml");
  if (readSnapshot(pathExists(file))) return parseConfig(file, readSnapshot(fileText(file, "utf8"))).project;
  const parent = dirname(directory);
  return parent === directory ? undefined : configuredProject(parent);
};

const projectAt = async (directory: string): Promise<string | undefined> => {
  const repository = repositoryOf(directory);
  return (repository === undefined ? undefined : await enrolledProject(repository)) ?? configuredProject(directory);
};

interface AgentCommand {
  command: string;
  cwd: string;
  session?: string;
}

const agentCommand = (root: string, input: string): AgentCommand | undefined => {
  const payload: unknown = JSON.parse(input);
  if (!isFields(payload) || payload.tool_name !== "Bash" || !isFields(payload.tool_input)) return undefined;
  const { command } = payload.tool_input;
  if (typeof command !== "string") return undefined;
  return {
    command,
    cwd: typeof payload.cwd === "string" ? payload.cwd : root,
    ...(typeof payload.session_id === "string" ? { session: payload.session_id } : {}),
  };
};

const commandSet = async (wardenRoot: string, root: string, project: string): Promise<RecordSet> => {
  const { pack } = await readPack(join(root, ".warden"), wardenRoot, PACK, join(wardenHome(), "daemon", `${PACK}.json`));
  return {
    config: { project, base: "main", packs: [{ id: PACK, paths: [] }], tierBudgetMs: { edit: 0, commit: 0, boundary: 0 }, loopBreakerRepeats: 1 },
    packs: [pack],
    root,
  };
};

const commandGuardrails = (set: RecordSet): Guardrail[] =>
  set.packs.flatMap((pack) => pack.practices.flatMap(({ guardrails }) => guardrails.filter((g) => g.runs.includes("command"))));

export async function commandFinding(root: string, wardenRoot: string, input: string): Promise<string | undefined> {
  const agent = agentCommand(root, input);
  const selected = agent === undefined ? [] : await selectedProjects();
  if (agent === undefined || selected.length === 0) return undefined;
  const project = await projectAt(agent.cwd);
  if (project === undefined || !selected.includes(project)) return undefined;
  const set = await commandSet(wardenRoot, agent.cwd, project);
  const results = await runGuardrails(set, commandGuardrails(set), [], { root: agent.cwd, generatedDir: "", agentCommand: agent.command, unbudgeted: true });
  const violations = results.flatMap((result) => result.violations);
  for (const { guardrail, message } of violations) {
    appendEvidence(project, { at: now(), kind: "command", guardrail, status: "fail", detail: message, root: agent.cwd, ...(agent.session === undefined ? {} : { session: agent.session }) });
  }
  const [first] = violations;
  return first === undefined ? undefined : `Warden rule ${first.guardrail}: ${first.message} Warden only reports this, so the command continues. Next action: ${first.doThis}`;
}

export async function commandReport(json: boolean): Promise<string> {
  const reported = (await selectedProjects()).flatMap((project) =>
    readEvidenceTail(project, EVIDENCE_BYTES, (line) => line.includes('"kind":"command"')).map((e: Evidence) => ({ project, at: e.at, rule: e.guardrail, message: e.detail, root: e.root, session: e.session })));
  if (json) return `${JSON.stringify(reported)}\n`;
  if (reported.length === 0) return "No agent command has been reported.\n";
  return `${reported.map(({ project, at, rule, message }) => `${at}  ${project}  ${rule}  ${message}`).join("\n")}\n`;
}
