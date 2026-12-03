import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { directoryNames } from "../io/sources/paths.js";
import { wallTime } from "./sources/clock.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { appendEvidence, linkRecord, readEvidence, wardenHome } from "./evidence.js";

interface DisputeLocation {
  project: string;
  root: string;
  guardrail: string;
  pack: string;
  file: string;
}

interface DisputeIntake extends DisputeLocation {
  dispute: string;
  at: string;
  reason: string;
  attempts: string[];
}

export interface DisputeDecision {
  status: "upheld" | "rejected";
  role: "independent-reviewer" | "repository-owner";
  actor: string;
  reason: string;
  evidence: string;
}

interface DisputeRuling extends DisputeDecision, DisputeLocation {
  dispute: string;
  at: string;
}

const DISPUTE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const directory = (): string => join(wardenHome(), "disputes");

const pathOf = (dispute: string, suffix: string): string => join(directory(), dispute + suffix);

const nonempty = (part: unknown): part is string => typeof part === "string" && part.trim() !== "";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const hasCode = (cause: unknown, code: string): boolean => cause instanceof Error && "code" in cause && cause.code === code;

const hasLocation = (entry: Record<string, unknown>): boolean =>
  typeof entry.file === "string" && [entry.project, entry.root, entry.guardrail, entry.pack].every(nonempty);

const readRecord = <T extends object>(path: string, valid: (record: object) => record is T): T | undefined => {
  let text: string;
  try {
    text = readSnapshot(fileText(path, "utf8"));
  } catch (cause) {
    if (hasCode(cause, "ENOENT")) return undefined;
    throw cause;
  }
  const invalid = (cause?: unknown) => new Error(`Invalid dispute record at ${path}. Next action: restore the record from backup.`, { cause });
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch (cause) {
    throw invalid(cause);
  }
  if (record === null || typeof record !== "object" || !valid(record)) throw invalid();
  return record;
};

const isRuling = (entry: object, dispute: string): entry is DisputeRuling =>
  isRecord(entry) && hasLocation(entry) && entry.dispute === dispute &&
  (entry.status === "upheld" || entry.status === "rejected") &&
  (entry.role === "independent-reviewer" || entry.role === "repository-owner") &&
  [entry.actor, entry.reason, entry.evidence, entry.at].every(nonempty);

const findRuling = (dispute: string): DisputeRuling | undefined =>
  readRecord<DisputeRuling>(pathOf(dispute, ".json"), (entry): entry is DisputeRuling => isRuling(entry, dispute));

const isIntake = (entry: object, dispute: string): entry is DisputeIntake =>
  isRecord(entry) && hasLocation(entry) && entry.dispute === dispute && [entry.at, entry.reason].every(nonempty) &&
  Array.isArray(entry.attempts) && entry.attempts.length > 0 && entry.attempts.every(nonempty);

const readIntake = (dispute: string): DisputeIntake | undefined =>
  readRecord<DisputeIntake>(pathOf(dispute, ".open.json"), (entry): entry is DisputeIntake => isIntake(entry, dispute));

const ruledHere = (ruling: DisputeRuling | undefined, project: string, root: string): ruling is DisputeRuling =>
  ruling !== undefined && ruling.project === project && ruling.root === root;

const unreadableHere = (intake: DisputeIntake | undefined, project: string, root: string): boolean =>
  intake === undefined || (intake.project === project && intake.root === root);

export function listDisputeRulings(project: string, root: string): DisputeRuling[] {
  let names: string[];
  try {
    names = readSnapshot(directoryNames(directory()));
  } catch (cause) {
    if (hasCode(cause, "ENOENT")) return [];
    throw cause;
  }
  const rulings: DisputeRuling[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -".json".length);
    if (!DISPUTE_ID.test(id)) continue;
    try {
      const ruling = findRuling(id);
      if (ruledHere(ruling, project, root)) rulings.push(ruling);
    } catch (cause) {
      if (unreadableHere(readIntake(id), project, root)) throw cause;
    }
  }
  return rulings;
}

export function fileDispute(location: DisputeLocation, reason: string, attempts: string[]): string {
  const dispute = randomUUID();
  const { project, ...subject } = location;
  const at = new Date(readSnapshot(wallTime())).toISOString();
  const intake: DisputeIntake = { ...location, dispute, at, reason, attempts };
  linkRecord(pathOf(dispute, ".open.json"), intake);
  try {
    appendEvidence(project, { ...subject, at, kind: "disputed", status: "open", trigger: "manual", dispute, detail: reason, attempts });
  } catch (cause) {
    throw new Error(`Dispute ${dispute} was filed, but Warden could not write its Evidence. Next action: use this ID to review the filed dispute.`, { cause });
  }
  return dispute;
}

function findIntake(project: string, root: string, dispute: string): DisputeLocation | undefined {
  const intake = readIntake(dispute);
  if (intake !== undefined) {
    return intake.project === project && intake.root === root ? intake : undefined;
  }
  const legacy = readEvidence(project).find((e) => e.kind === "disputed" && e.status === "open" && e.root === root && e.dispute === dispute);
  if (legacy?.guardrail === undefined || legacy.pack === undefined || legacy.file === undefined) return undefined;
  return { project, root, guardrail: legacy.guardrail, pack: legacy.pack, file: legacy.file };
}

export function ruleDispute(project: string, root: string, dispute: string, decision: DisputeDecision): DisputeRuling {
  const { status, role, actor, reason, evidence } = decision;
  const reviewed = { status, role, actor: actor.trim(), reason: reason.trim(), evidence: evidence.trim() };
  if (Object.values(reviewed).some((part) => part === "")) {
    throw new Error("A dispute ruling needs an actor, reason and evidence. Next action: supply nonempty --actor, --reason and --evidence values.");
  }
  const absent = () => new Error(`There is no dispute ${JSON.stringify(dispute)} in this checkout. Next action: run warden review dispute from the checkout where warden dispute recorded the ID.`);
  if (!DISPUTE_ID.test(dispute)) throw absent();
  const path = pathOf(dispute, ".json");
  const replay = (recorded: DisputeRuling): DisputeRuling => {
    const { dispute: id, project: name, root: checkout, file: _file, guardrail: _guardrail, pack: _pack, at: _at, ...prior } = recorded;
    if (id !== dispute || name !== project || checkout !== root) throw absent();
    if (isDeepStrictEqual(prior, reviewed)) return recorded;
    throw new Error(`Dispute ${dispute} already has a different ruling. Next action: read the existing decision in ${path}.`);
  };
  const existing = findRuling(dispute);
  if (existing !== undefined) return replay(existing);

  const open = findIntake(project, root, dispute);
  if (open === undefined) throw absent();
  const ruling: DisputeRuling = { ...reviewed, dispute, project, root, guardrail: open.guardrail, pack: open.pack, file: open.file, at: new Date(readSnapshot(wallTime())).toISOString() };
  try {
    linkRecord(path, ruling);
    return ruling;
  } catch (cause) {
    if (!hasCode(cause, "EEXIST")) throw cause;
    const recorded = findRuling(dispute);
    if (recorded === undefined) throw new Error(`Dispute ${dispute} changed while it was recorded. Next action: rerun warden review dispute.`);
    return replay(recorded);
  }
}
