import { existingLinkStatus, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { monotonicTime } from "../runner/sources/clock.js";
import { fileBytes, fileText } from "../io/sources/file-contents.js";
import { join, relative, sep } from "node:path";
import { wardenVersion } from "../compiler/compile.js";
import { LOCK_FORMAT, LOCK_PATH, bundledTools, canonicalJson, olderThan, readLock, sha256, type Lock } from "../compiler/lock.js";
import { RecordError, loadRecords, parseConfig } from "../records/load.js";
import type { RecordSet } from "../records/types.js";
import { lastCommittedText, mergeBase, pathHistory, resolveBaseCommit, showAtCommit, showAtMergeBase } from "../runner/changed.js";
import { readCache, writeCache } from "../runner/cache.js";
import { type Detection, heartbeatProblem } from "../runner/daemon-state.js";
import { openAlerts } from "../runner/daemon-alerts.js";
import { doctor, formatDoctor } from "../runner/doctor.js";
import { appendEvidence } from "../runner/evidence.js";
import type { Notes } from "../runner/feedback.js";
import { refuseUnknownAdapters, unknownAdapters } from "../runner/run.js";
import { type Tamper, findTampering, readBaseLock } from "../runner/tamper.js";
import { verifyCheckBase } from "./base.js";
import { type Attempt, closeStep, finish, openStep, report } from "./check-record.js";
import type { CheckOptions } from "./check.js";

type Comparison = ReturnType<typeof verifyCheckBase>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);

const lockBase = (text: string): string | undefined => {
  const base = field(field(JSON.parse(text), "config"), "base");
  return typeof base === "string" ? base : undefined;
};

const parsedLock = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const lockModeAt = (root: string, commit: string): string | undefined => {
  const text = showAtCommit(root, commit, LOCK_PATH);
  if (text === undefined) return undefined;
  const mode = field(field(parsedLock(text), "config"), "mode");
  return typeof mode === "string" ? mode : undefined;
};

const auditSwitch = (root: string, at: string): string | undefined => {
  if (lockModeAt(root, at) !== "audit") return undefined;
  return pathHistory(root, at, LOCK_PATH).find((commit) => lockModeAt(root, `${commit}^`) !== "audit");
};

const hookBase = (root: string): string => {
  if (!readSnapshot(pathExists(join(root, LOCK_PATH)))) throw new RecordError(LOCK_PATH, "", "is missing, so the edit hook has no base branch. Next action: run warden compile");
  return readLock(root).config.base;
};

const committedBase = (root: string, opts: Pick<CheckOptions, "base" | "hook">): string | undefined => {
  if (opts.base !== undefined) return opts.base;
  if (opts.hook === "claude" && readSnapshot(pathExists(join(root, LOCK_PATH)))) return readLock(root).config.base;
  const lock = lastCommittedText(root, LOCK_PATH);
  return lock === undefined ? undefined : lockBase(lock);
};

export const auditMode = async (root: string, opts: CheckOptions): Promise<boolean> => {
  try {
    const name = committedBase(root, opts);
    const commit = name === undefined ? undefined : resolveBaseCommit(root, name)?.commit;
    if (name === undefined || commit === undefined) return false;
    const switched = auditSwitch(root, mergeBase(root, { name, commit }));
    return switched !== undefined && !(await openAlerts(root)).some((d) => d.detail === "unchecked-commit" && d.file === switched);
  } catch {
    return false;
  }
};

export const refuseSymlink = (root: string): void => {
  if (readSnapshot(existingLinkStatus(join(root, ".warden")))?.isSymbolicLink() === true) {
    throw new RecordError(".warden", "", "is a symbolic link. Next action: move the link aside, restore the tracked .warden directory, then run warden check again.");
  }
};

export const requestedBase = ({ opts, root, audit }: Attempt): string | undefined => {
  const committed = audit && opts.base === undefined ? lastCommittedText(root, LOCK_PATH) : undefined;
  return committed === undefined ? opts.base : lockBase(committed);
};

const removedWarden = (root: string, given: string | undefined): { set: RecordSet; tamper: Tamper } | undefined => {
  if (readSnapshot(pathExists(join(root, ".warden/config.yaml")))) return undefined;
  const text = lastCommittedText(root, ".warden/config.yaml");
  if (text === undefined) return undefined;
  const config = parseConfig(".warden/config.yaml", text);
  const comparison = verifyCheckBase(root, given, config.base);
  if (!readSnapshot(pathExists(join(root, LOCK_PATH))) && showAtMergeBase(root, comparison, LOCK_PATH) === undefined) return undefined;
  const file = readSnapshot(pathExists(join(root, ".warden"))) ? ".warden/config.yaml" : ".warden";
  return { set: { config, packs: [], root }, tamper: { file, detail: "removed" } };
};

const removedRun = (a: Attempt, requested: string | undefined): number | undefined => {
  const removed = removedWarden(a.root, requested);
  if (removed === undefined) return undefined;
  const { live, opts, advisory } = a;
  const { project } = removed.set.config;
  const notes: Notes = { tampered: [removed.tamper] };
  live.project = project;
  openStep(live, "rules-intact");
  appendEvidence(project, { at: live.at, kind: "tampered", file: removed.tamper.file, detail: removed.tamper.detail });
  closeStep(live, "fail");
  return finish(a, { project, outcome: "tampered", files: [], judged: { set: removed.set, notes } }, report({ failures: [], set: removed.set, opts, notes, audit: false, advisory }));
};

interface Verified {
  comparison: Comparison;
  mergeBase: string;
}

const comparisonPurpose = ({ live, opts }: Attempt, set: RecordSet): "review" | "change" => {
  if (!set.packs.some((pack) => pack.id === "review")) return "change";
  if (opts.onAuditOutcomes) return "review";
  if (live.tier !== "boundary" || opts.hook) return "change";
  if (opts.snapshotPack && opts.snapshotPack !== "review") return "change";
  return opts.rule === undefined || opts.rule.startsWith("review-") ? "review" : "change";
};

const compared = (a: Attempt, requested: string | undefined, set: RecordSet): Verified => {
  const { live, root, opts } = a;
  const started = readSnapshot(monotonicTime());
  try {
    const comparison = verifyCheckBase(root, requested ?? (opts.hook === "claude" ? hookBase(root) : undefined), set.config.base, comparisonPurpose(a, set));
    live.base = { base: comparison.name, mergeBase: mergeBase(root, comparison) };
    return { comparison, mergeBase: live.base.mergeBase };
  } finally {
    live.baseVerificationMs = readSnapshot(monotonicTime()) - started;
  }
};

interface Loaded extends Attempt {
  set: RecordSet;
  project: string;
  comparison: Comparison;
  mergeBase: string;
}

const load = async (a: Attempt, requested: string | undefined): Promise<Loaded> => {
  const { root, opts, live } = a;
  if (!readSnapshot(pathExists(join(root, ".warden/config.yaml")))) throw new RecordError(".warden/config.yaml", "", "not found. Next action: run warden init.");
  const set = await loadRecords(root, opts.wardenRoot);
  const project = set.config.project;
  live.project = project;
  const { comparison, mergeBase } = compared(a, requested, set);
  return { ...a, set, project, comparison, mergeBase };
};

const noteGate = async ({ live, opts, root, project }: Loaded): Promise<void> => {
  if (live.tier !== "commit") return;
  if (process.env.WARDEN_DAEMON === "off") {
    appendEvidence(project, { at: live.at, kind: "gate-off", run: live.run, tier: live.tier, trigger: live.trigger, root, ...(opts.base === undefined ? {} : { base: opts.base }) });
    return;
  }
  const problem = await heartbeatProblem();
  if (problem !== undefined) process.stderr.write(`${problem}\n`);
};

const tamperedRun = (s: Loaded, tampered: Tamper[]): number => {
  const { live, project, set, opts, advisory } = s;
  for (const t of tampered) appendEvidence(project, { at: live.at, kind: "tampered", file: t.file, detail: t.detail, ...(t.guardrail === undefined ? {} : { guardrail: t.guardrail }) });
  closeStep(live, "fail");
  const notes: Notes = { tampered };
  return finish(s, { project, outcome: "tampered", files: [], judged: { set, notes } }, report({ failures: [], set, opts, notes, audit: false, advisory }));
};

const olderFormat = (running: string, working: Lock | undefined): boolean =>
  (working?.warden ?? running) !== running || (working?.format ?? LOCK_FORMAT) < LOCK_FORMAT || Object.keys(working?.generated ?? {}).some((key) => key.includes("#"));

const refuseLockVersion = (base: string, running: string, working: Lock | undefined): void => {
  const lockedBy = working?.warden ?? running;
  if (lockedBy !== running && !olderThan(lockedBy, running)) {
    throw new RecordError(LOCK_PATH, "/warden", `was written by Warden ${lockedBy}; this is Warden ${running}. Next action: install Warden ${lockedBy}, the release that wrote the lock, then run warden check --base ${base} again.`);
  }
  if (!olderFormat(running, working)) return;
  const state = lockedBy === running ? `is in an older format than this Warden ${running} writes` : `was written by Warden ${lockedBy}, an older release than this Warden ${running}`;
  throw new RecordError(LOCK_PATH, "/warden", `${state}. Next action: run warden compile, stage .warden, and commit.`);
};

const sourceKey = (root: string, wardenRoot: string, file: string): string => (file.startsWith(join(root, ".warden") + sep) ? relative(root, file) : relative(wardenRoot, file));

const sourcesOf = (s: Loaded, working: Lock | undefined) => {
  const baseLock = readBaseLock(s.root, s.comparison);
  return { working, based: baseLock === undefined ? {} : baseLock.sources, missingLock: working === undefined && baseLock !== undefined };
};

const fileDrift = ({ working, based }: ReturnType<typeof sourcesOf>, file: string, key: string): { lockDrift: boolean; drift: Tamper } | undefined => {
  const recorded = working?.sources[key];
  if (recorded === undefined && based[key] === undefined) return undefined;
  const forged = recorded === sha256(readSnapshot(fileText(file, "utf8")));
  const dropped = working !== undefined && recorded === undefined;
  return { lockDrift: forged || dropped, drift: { file: key, detail: "source-drift" } };
};

const sourceDrift = (s: Loaded, working: Lock | undefined, unknown: ReturnType<typeof unknownAdapters>): Tamper[] => {
  const sources = sourcesOf(s, working);
  const tampered: Tamper[] = sources.missingLock ? [{ file: LOCK_PATH, detail: "missing-lock" }] : [];
  for (const file of new Set(unknown.map((u) => u.file))) {
    const found = fileDrift(sources, file, sourceKey(s.root, s.opts.wardenRoot, file));
    if (found === undefined) continue;
    if (found.lockDrift && !tampered.some((t) => t.file === LOCK_PATH)) tampered.unshift({ file: LOCK_PATH, detail: "lock-drift" });
    tampered.push(found.drift);
  }
  return tampered;
};

const driftOf = async (s: Loaded, working: Lock | undefined): Promise<number | undefined> => {
  const unknown = unknownAdapters(s.set);
  if (unknown.length === 0) return undefined;
  const tampered = sourceDrift(s, working, unknown);
  if (tampered.length > 0) return tamperedRun(s, tampered);
  refuseUnknownAdapters(s.set);
  return undefined;
};

export interface Ready extends Loaded {
  base: string;
  alerts: Detection[];
  running: string;
  working: Lock | undefined;
}

const verifyIntact = async (s: Loaded): Promise<Ready | number> => {
  const { live, root, opts, comparison, set } = s;
  const alerts = await openAlerts(root, s.audit);
  openStep(live, "rules-intact");
  if (!readSnapshot(pathExists(join(root, LOCK_PATH))) && showAtMergeBase(root, comparison, LOCK_PATH) === undefined) {
    throw new RecordError(LOCK_PATH, "", "not found; this project was never compiled. Next action: run warden compile.");
  }
  const running = await wardenVersion(opts.wardenRoot);
  const working = readSnapshot(pathExists(join(root, LOCK_PATH))) ? readLock(root) : undefined;
  refuseLockVersion(comparison.name, running, working);
  const drift = await driftOf(s, working);
  if (drift !== undefined) return drift;
  const tampered = await findTampering(set, opts.wardenRoot, comparison, { staged: opts.trigger === "git-commit" });
  if (tampered.length > 0) return tamperedRun(s, tampered);
  return { ...s, base: comparison.name, alerts, running, working };
};

const fileSha = (root: string, file: string): string => (readSnapshot(pathExists(join(root, file))) ? sha256(readSnapshot(fileBytes(join(root, file)))) : "");

const doctorKey = (root: string): string => sha256(canonicalJson(["doctor", fileSha(root, LOCK_PATH), fileSha(root, "package.json")]));

const uncachedDoctor = async (s: Ready, key: string): Promise<number | undefined> => {
  const { live, set } = s;
  const health = await doctor(set);
  if (health.next === undefined) {
    writeCache(s.project, key, []);
    return undefined;
  }
  process.stderr.write(`${formatDoctor({ lines: health.lines.filter((l) => l.startsWith("FAIL")), next: health.next })}\n`);
  closeStep(live, "fail");
  return finish(s, { project: s.project, outcome: "error", files: [], judged: { set, notes: {}, extra: { next: health.next } } }, s.advisory ? 0 : 2);
};

const toolsReady = async (s: Ready): Promise<number | Ready> => {
  const { live, root, project, working } = s;
  openStep(live, "tools-ready");
  const key = doctorKey(root);
  const cached = live.tier === "edit" && readCache(project, key) !== undefined;
  const failed = cached ? undefined : await uncachedDoctor(s, key);
  if (failed !== undefined) return failed;
  const locked = working === undefined ? bundledTools() : working.tools;
  const loaded = bundledTools();
  if (canonicalJson(locked) !== canonicalJson(loaded)) {
    throw new RecordError(LOCK_PATH, "/tools", `records bundled tools ${JSON.stringify(locked ?? {})}, but this Warden loads ${JSON.stringify(loaded)}. Next action: run warden compile.`);
  }
  closeStep(live, "done", cached ? { status: "cached" } : {});
  return s;
};

export const prepare = async (a: Attempt, requested: string | undefined): Promise<Ready | number> => {
  const removed = removedRun(a, requested);
  if (removed !== undefined) return removed;
  const loaded = await load(a, requested);
  await noteGate(loaded);
  const intact = await verifyIntact(loaded);
  return typeof intact === "number" ? intact : toolsReady(intact);
};
