import type { Stats } from "node:fs";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { descriptorBytes, descriptorStatus, fileDescriptor, releaseDescriptor } from "../io/sources/file-contents.js";
import { existingPathStatus } from "../io/sources/paths.js";
import { evidenceFile, parseEvidence, previousEvidenceFile, type Evidence } from "./evidence.js";

interface Segment {
  stat: Stats;
  offset: number;
  complete: Evidence[];
  events: Evidence[];
  appended: Evidence[] | undefined;
}

const sameFile = (a: Stats, b: Stats): boolean => a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;
const sameContents = (a: Stats, b: Stats): boolean => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

const readSegmentContents = (fd: number, stat: Stats, base?: Segment): Segment => {
  const offset = base?.offset ?? 0;
  const buffer = Buffer.alloc(stat.size - offset);
  const size = readSnapshot(descriptorBytes(fd, buffer, buffer.length, offset));
  const end = buffer.subarray(0, size).lastIndexOf(10) + 1;
  const lines = parseEvidence(buffer.subarray(0, end).toString("utf8"));
  const complete = base ? [...base.complete, ...lines] : lines;
  const trailing = end === size ? [] : parseEvidence(buffer.subarray(end, size).toString("utf8"));
  const events = trailing.length === 0 ? complete : [...complete, ...trailing];
  const appended = base && base.events === base.complete ? [...lines, ...trailing] : undefined;
  return { stat, offset: offset + end, complete, events, appended };
};

const appendBase = (stat: Stats, previous?: Segment): Segment | undefined => {
  if (previous && sameFile(previous.stat, stat) && stat.size > previous.stat.size) return previous;
  return undefined;
};

const readSegment = (path: string, cached: (Segment | undefined)[]): Segment | undefined => {
  const present = readSnapshot(existingPathStatus(path));
  if (present === undefined) return undefined;
  const last = cached.find((entry) => entry !== undefined && sameFile(entry.stat, present));
  if (last && sameContents(last.stat, present)) return last;

  let fd: number;
  try {
    fd = readSnapshot(fileDescriptor(path, "r"));
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
    throw cause;
  }
  try {
    const stat = readSnapshot(descriptorStatus(fd));
    return readSegmentContents(fd, stat, appendBase(stat, last));
  } finally {
    readSnapshot(releaseDescriptor(fd));
  }
};

interface RetainedSnapshot {
  active: Segment | undefined;
  archive: Segment | undefined;
  events: Evidence[];
  delta: { previous: Evidence[]; events: Evidence[] } | undefined;
}

const retainedEvents = (active?: Segment, archive?: Segment): Evidence[] => {
  if (archive && active && !sameFile(archive.stat, active.stat)) return [...archive.events, ...active.events];
  return (active ?? archive)?.events ?? [];
};

const retainedDelta = (last: RetainedSnapshot | undefined, active?: Segment, archive?: Segment): RetainedSnapshot["delta"] => {
  if (last && archive === last.archive && active?.appended !== undefined) return { previous: last.events, events: active.appended };
  return undefined;
};

export function retainedEvidenceReader() {
  const projects = new Map<string, RetainedSnapshot>();
  const read = (project: string, keep = true) => {
    const last = projects.get(project);
    const cached = [last?.active, last?.archive];
    const active = readSegment(evidenceFile(project), cached);
    const archive = readSegment(previousEvidenceFile(project), cached);
    if (last && active === last.active && archive === last.archive) return last;
    const next = { active, archive, events: retainedEvents(active, archive), delta: retainedDelta(last, active, archive) };
    if (keep) projects.set(project, next);
    return next;
  };
  return Object.assign(read, { forget: (project: string) => projects.delete(project) });
}
