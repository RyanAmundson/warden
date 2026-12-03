import { canonicalPath, linkStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileBytes, fileText } from "../io/sources/file-contents.js";
import { wallTime } from "../runner/sources/clock.js";
import { join, sep } from "node:path";
import { claudeSession } from "../adapters/claude.js";
import { sha256 } from "../compiler/lock.js";
import { parseConfig, RecordError } from "../records/load.js";
import { appendEvidence, readEvidence, RUN_TOTAL, type Evidence } from "../runner/evidence.js";
import { codeOf } from "./errno.js";

type Failure = Evidence & Required<Pick<Evidence, "file" | "guardrail" | "detail" | "pack" | "run" | "policy">>;

interface Stalls {
  completed: ReadonlySet<string>;
  session: string;
  open: Map<string, Failure>;
  latest: Map<string, Failure>;
  disputed: Map<string, Failure>;
}

const carries = (event: Evidence): event is Failure =>
  (event.file ?? "") !== "" && event.guardrail !== undefined && event.detail !== undefined && event.pack !== undefined && event.run !== undefined && event.policy !== undefined;

function confirmed(event: Evidence, completed: ReadonlySet<string>): event is Failure {
  return carries(event) && event.kind === "fired" && event.status === "fail" && event.tier === "edit" && event.session !== undefined &&
    event.triggered === true && completed.has(event.run);
}

const stillPresent = (root: string, { file, detail }: Failure): boolean => {
  const path = join(root, file);
  try {
    return readSnapshot(linkStatus(path)).isFile() && readSnapshot(canonicalPath(path)).startsWith(root + sep) && sha256(readSnapshot(fileBytes(path))) === detail;
  } catch (cause) {
    if (codeOf(cause) === "ENOENT") return false;
    throw cause;
  }
};

const projectOf = (root: string): string => {
  const configPath = join(root, ".warden/config.yaml");
  return parseConfig(configPath, readSnapshot(fileText(configPath, "utf8"))).project;
};

const relevantRows = (project: string, root: string, session: string): Evidence[] => {
  const location = `"root":${JSON.stringify(root)}`;
  const owner = `"session":${JSON.stringify(session)}`;
  return readEvidence(project, (line) => line.includes(location) && (
    line.includes(owner) || line.includes('"kind":"fired"') || line.includes('"kind":"resolved"') ||
    line.includes('"kind":"disputed"') || (line.includes('"kind":"cost"') && line.includes('"guardrail":"run"') && line.includes('"result":"fail"'))
  )).filter((e) => e.root === root);
};

const completedHere = (e: Evidence): e is Evidence & { run: string } =>
  e.kind === "cost" && e.guardrail === RUN_TOTAL && e.trigger === "agent-edit" && e.tier === "edit" && e.outcome === "ran" && e.result === "fail" && e.run !== undefined;

const completedRuns = (rows: Evidence[]): ReadonlySet<string> => new Set(rows.flatMap((e) => (completedHere(e) ? [e.run] : [])));

const sameJudgment = (a: Failure | undefined, b: Failure): boolean => a?.detail === b.detail && a.policy === b.policy;

const noteConfirmation = (event: Failure, key: string, stalls: Stalls): void => {
  stalls.latest.set(key, event);
  if (event.session === stalls.session && !sameJudgment(stalls.disputed.get(key), event)) stalls.open.set(key, event);
};

const noteDispute = (event: Evidence, key: string, stalls: Stalls): boolean => {
  if (event.kind !== "disputed" || event.status !== "open") return false;
  const judgment = stalls.latest.get(key);
  if (judgment !== undefined) {
    stalls.disputed.set(key, judgment);
    if (sameJudgment(stalls.open.get(key), judgment)) stalls.open.delete(key);
  }
  return true;
};

const resolvesLatest = (event: Evidence, latest: Failure | undefined): boolean =>
  event.kind === "resolved" && latest !== undefined && event.sourceRun === latest.run && event.policy === latest.policy;

const closes = (event: Evidence, failure: Failure, session: string): boolean =>
  (event.kind === "stalled" && event.session === session) || (event.kind === "resolved" && event.policy === failure.policy);

const settle = (event: Evidence, key: string, stalls: Stalls): void => {
  if (resolvesLatest(event, stalls.latest.get(key))) stalls.latest.delete(key);
  const failure = stalls.open.get(key);
  if (failure !== undefined && event.sourceRun === failure.run && closes(event, failure, stalls.session)) stalls.open.delete(key);
};

const apply = (event: Evidence, stalls: Stalls): void => {
  const key = JSON.stringify([event.pack, event.guardrail, event.file]);
  if (confirmed(event, stalls.completed)) return noteConfirmation(event, key, stalls);
  if (noteDispute(event, key, stalls)) return;
  settle(event, key, stalls);
};

const recordStall = ({ project, root, session }: { project: string; root: string; session: string }, failure: Failure): void => {
  if (!stillPresent(root, failure)) return;
  const { pack, guardrail, file, detail, run, policy } = failure;
  appendEvidence(project, {
    at: new Date(readSnapshot(wallTime())).toISOString(), kind: "stalled", status: "fail", tier: "edit", root, session,
    pack, guardrail, file, detail, sourceRun: run, policy,
  });
};

export function recordClaudeStalls(root: string, input: string): void {
  const session = claudeSession(input, "SessionEnd");
  if (session === undefined) throw new RecordError("hook input", "/session_id", "Expected a Claude Code SessionEnd event with its session ID.");
  const project = projectOf(root);
  const rows = relevantRows(project, root, session);
  const stalls: Stalls = { completed: completedRuns(rows), session, open: new Map(), latest: new Map(), disputed: new Map() };
  for (const event of rows) apply(event, stalls);
  for (const failure of stalls.open.values()) recordStall({ project, root, session }, failure);
}
