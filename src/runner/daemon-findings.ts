import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { COMMIT_HOOK } from "../compiler/emit.js";
import { LOCK_PATH, firstLine, readLock } from "../compiler/lock.js";
import { RecordError, loadRecords } from "../records/load.js";
import { type Committed, allTips, commitsOf, newCommits, reachable, repoTips, restoreAction, worktrees } from "./changed.js";
import { type Found, trustAction, uncheckedAlert } from "./daemon-alerts.js";
import { type Detection, HISTORY, type Index, type RepoState, type RootState, emptyIndex, now, refresh, stamped, stateFile } from "./daemon-state.js";
import { type Runtime, type Watched, exists } from "./daemon-runtime.js";
import { type PluginState, commitHookItem, pluginAction, pluginState } from "./doctor.js";
import { appendEvidence } from "./evidence.js";
import { formatFeedback } from "./feedback.js";
import { findTampering } from "./tamper.js";
import { readTrustFiles, signatureValid } from "./trust.js";

type TrustEntry = ReturnType<typeof readTrustFiles>[number];

interface Trusted {
  trusted: Set<string>;
  found: Found[];
}

interface TrustScan extends Trusted {
  rt: Runtime;
  w: Watched;
  text: string;
}

interface RepoScan {
  rt: Runtime;
  w: Watched;
  ix: Index;
  known: RepoState | undefined;
  tips: string[];
}

interface CommitScan extends RepoScan {
  base: string;
  refs: string[];
  boundary: string[];
  flagged: Set<string>;
  owned: Trusted;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const hasCode = (cause: unknown, code: string): boolean => cause instanceof Error && "code" in cause && cause.code === code;

const nextOf = (message: string): string | undefined => {
  const at = message.indexOf("Next action: ");
  return at === -1 ? undefined : message.slice(at + "Next action: ".length).replace(/\.$/, "");
};

const messageOf = (cause: unknown): string => {
  const message = isRecord(cause) ? cause.message : undefined;
  if (typeof message !== "string") throw new Error(`Warden caught a value that carries no message while scanning: ${String(cause)}`);
  return message;
};

const rescanNext = (w: Watched, cause: unknown): string => `fix what this error names in ${w.root}, and the daemon scans again: ${firstLine(messageOf(cause))}`;

const alertOf = (w: Watched, d: Found): Detection => ({ project: w.project, root: w.root, repo: w.repo, ...d });

const indexFor = (rt: Runtime, project: string): Index => {
  const ix = refresh(rt.indexes.get(project) ?? emptyIndex(), project);
  rt.indexes.set(project, ix);
  return ix;
};

const owner = (rt: Runtime, w: Watched): boolean => [...rt.projects.values()].find((x) => x.repo === w.repo) === w;

const signersText = async (file: string): Promise<string> => {
  try {
    return await readFile(file, "utf8");
  } catch (cause) {
    if (hasCode(cause, "ENOENT")) return "";
    throw cause;
  }
};

const untrustedTrust = (rt: Runtime, w: Watched, file: string, commit: string): string =>
  `delete ${file}, because it is not signed for ${w.repo} by a key in ${rt.trustSigners}. To trust a commit, ${trustAction(w.root, commit)}`;

const noteTrust = ({ rt, w, text, trusted, found }: TrustScan, t: TrustEntry): void => {
  if (t.record === undefined) {
    found.push({ file: t.file, detail: "untrusted-trust", next: untrustedTrust(rt, w, t.file, "<commit>") });
    return;
  }
  if (t.record.repo !== w.repo) return;
  const cacheKey = `${text}\0${t.text}`;
  if (!rt.verified.has(cacheKey) && signatureValid(rt.trustSigners, t.record)) rt.verified.add(cacheKey);
  if (rt.verified.has(cacheKey)) trusted.add(t.record.commit);
  else found.push({ file: t.file, detail: "untrusted-trust", next: untrustedTrust(rt, w, t.file, t.record.commit) });
};

const unhonored = (rt: Runtime, w: Watched, found: Found[]): void => {
  found.push({ file: `${stateFile()} trusted`, detail: "untrusted-trust", next: `stop the daemon with warden daemon uninstall, delete the trusted list of ${w.repo} in ${stateFile()}, and start it again with warden daemon install --port ${rt.opts.port}; the daemon does not honor that list. To trust a commit, ${trustAction(w.root, "<commit>")}` });
};

const trustFound = async (rt: Runtime, w: Watched, known: RepoState | undefined): Promise<Trusted> => {
  const text = await signersText(rt.trustSigners);
  const owned: Trusted = { trusted: new Set<string>(), found: [] };
  for (const t of readTrustFiles()) noteTrust({ rt, w, text, ...owned }, t);
  if ((known?.trusted ?? []).length > 0) unhonored(rt, w, owned.found);
  return owned;
};

const pluginFound = (rt: Runtime, w: Watched, own: RootState, ix: Index): Found[] => {
  let plugin: PluginState;
  try {
    plugin = pluginState(w.root);
  } catch (cause) {
    if (!(cause instanceof RecordError)) throw cause;
    rt.report(cause);
    return [...w.open.values()].filter((d) => d.detail.startsWith("plugin-"));
  }
  if (own.plugin !== plugin.state) {
    appendEvidence(w.project, { at: now(), kind: "plugin", trigger: "daemon", root: w.root, status: plugin.state, file: plugin.file });
    own.plugin = plugin.state;
  }
  if (plugin.state === "enabled") own.pluginEnabled = true;
  if (plugin.state === "enabled" || (own.pluginEnabled !== true && !ix.enabledRoots.has(w.root))) return [];
  return [{ file: plugin.file, detail: `plugin-${plugin.state}`, next: pluginAction(plugin) }];
};

const gateOffFound = (w: Watched, ix: Index): Found[] => {
  const gated = ix.lastGated.get(w.root);
  return ix.gateOff
    .filter((e) => e.root === w.root && (gated === undefined || e.at > gated))
    .map((e) => ({ file: `run ${e.run ?? ""}`, detail: "gate-off", next: `unset WARDEN_DAEMON, then run warden check --base ${e.base ?? "main"} in ${w.root} with the daemon running` }));
};

const remembered = (known: RepoState | undefined): string[] => (known?.unchecked ?? []).map((c) => c.commit);

const scanOf = async (job: RepoScan, base: string): Promise<CommitScan> => {
  const { rt, w, known, tips } = job;
  const refs = await allTips(w.root, tips);
  const flagged = new Set([...(known?.flagged ?? []), ...remembered(known)]);
  const owned = await trustFound(rt, w, known);
  return { ...job, base, refs, boundary: known?.boundary ?? refs, flagged, owned };
};

const statusOf = (scan: CommitScan, inBoundary: Set<string>, c: Committed): string =>
  scan.owned.trusted.has(c.commit) ? "trusted" : inBoundary.has(c.commit) ? "in-boundary" : stamped(scan.w.root, scan.ix, c) ? "checked" : "unchecked";

const arrivedCommits = async (scan: CommitScan): Promise<Committed[]> => {
  const { w, ix, owned, boundary, flagged, known } = scan;
  const arrived = await newCommits(w.root, scan.tips, known?.tips ?? scan.tips);
  const outside = arrived.filter((c) => !owned.trusted.has(c.commit) && !ix.unchecked.has(c.commit) && !flagged.has(c.commit)).map((c) => c.commit);
  const inBoundary = await reachable(w.root, outside, boundary);
  const fresh: Committed[] = [];
  for (const c of arrived) {
    const status = statusOf(scan, inBoundary, c);
    appendEvidence(w.project, { at: now(), kind: "commit", trigger: "daemon", root: w.root, commit: c.commit, tree: c.tree, status });
    if (status === "unchecked") fresh.push(c);
  }
  return fresh;
};

const uncheckedNow = async (scan: CommitScan, pending: Committed[]): Promise<Committed[]> => {
  const { rt, w, ix, owned, known, refs } = scan;
  const candidates = [...new Map(pending.map((c) => [c.commit, c])).values()].filter((c) => !owned.trusted.has(c.commit) && !stamped(w.root, ix, c));
  const live = await reachable(w.root, candidates.map((c) => c.commit), refs);
  const unchecked = candidates.filter((c) => live.has(c.commit));
  for (const c of unchecked) scan.flagged.add(c.commit);
  rt.state.repos[w.repo] = { tips: scan.tips, unchecked, boundary: scan.boundary, flagged: [...scan.flagged], ...(known?.trusted === undefined ? {} : { trusted: known.trusted }) };
  rt.evidenceMergedSinceStart.add(w.repo);
  return unchecked;
};

const commitFound = async (rt: Runtime, w: Watched, base: string): Promise<Found[]> => {
  const trees = await worktrees(w.root);
  const tips = await repoTips(w.root, trees);
  const ix = indexFor(rt, w.project);
  const known = rt.state.repos[w.repo];
  const firstScan = !rt.evidenceMergedSinceStart.has(w.repo);
  const rebuilt = firstScan ? commitsOf(w.root, [...new Set([...ix.unchecked, ...remembered(known)])]) : [];
  const scan = await scanOf({ rt, w, ix, known, tips }, base);
  const fresh = await arrivedCommits(scan);
  const unchecked = await uncheckedNow(scan, [...rebuilt, ...(firstScan ? [] : (known?.unchecked ?? [])), ...fresh]);
  return [...scan.owned.found, ...unchecked.map((c) => uncheckedAlert(w.root, c, base, rt.running))];
};

const hookUnwired = (w: Watched): Found[] => {
  const hook = commitHookItem(w.root);
  return hook.fix === undefined ? [] : [{ file: COMMIT_HOOK, detail: "hook-unwired", next: hook.fix }];
};

const nextOfRecord = (text: string, file: string): string => {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || typeof value.next !== "string") throw new Error(`Warden produced no next action for the tampered record ${file}`);
  return value.next.replace(/\.$/, "");
};

const noteRecords = async (rt: Runtime, w: Watched): Promise<void> => {
  const set = await loadRecords(w.root, rt.opts.wardenRoot);
  w.base = (await exists(join(w.root, LOCK_PATH))) ? readLock(w.root).config.base : set.config.base;
  for (const t of await findTampering(set, rt.opts.wardenRoot, w.base, { staged: false, historicalLock: true })) {
    w.recordFound.push(alertOf(w, { file: t.file, detail: t.guardrail === undefined ? t.detail : `${t.detail} ${t.guardrail}`, next: nextOfRecord(formatFeedback([], set, "json", { tampered: [t] }), t.file) }));
  }
};

const recordProblem = (w: Watched, cause: unknown): Detection =>
  cause instanceof RecordError
    ? alertOf(w, { file: cause.file, detail: "record-error", next: nextOf(cause.message) ?? `run warden compile in ${w.root} and fix what it reports` })
    : alertOf(w, { file: ".warden", detail: "scan-error", next: rescanNext(w, cause) });

const rescanRecords = async (rt: Runtime, w: Watched): Promise<void> => {
  w.filesChanged = false;
  w.recordFound = [];
  try {
    await noteRecords(rt, w);
  } catch (cause) {
    rt.report(cause);
    w.recordFound.push(recordProblem(w, cause));
  }
};

const noteHistory = async (rt: Runtime, w: Watched, found: Detection[]): Promise<void> => {
  try {
    found.push(...(await commitFound(rt, w, w.base ?? "main")).map((d) => alertOf(w, d)));
  } catch (cause) {
    rt.report(cause);
    found.push(alertOf(w, { file: HISTORY, detail: "scan-error", next: rescanNext(w, cause) }));
  }
};

const removedConfig = (w: Watched): Detection => alertOf(w, { file: ".warden/config.yaml", detail: "removed", next: restoreAction(w.root, ".warden/config.yaml") });

export const scanRoot = async (rt: Runtime, w: Watched): Promise<Detection[]> => {
  const own = (rt.state.roots[w.root] ??= { open: [] });
  if (!(await exists(join(w.root, ".warden/config.yaml")))) return [removedConfig(w)];
  const ix = indexFor(rt, w.project);
  const found: Detection[] = [];
  const checks: [string, () => Found[]][] = [
    ["git hooks", () => hookUnwired(w)],
    ["gate-off Evidence", () => gateOffFound(w, ix)],
    ["Claude settings", () => pluginFound(rt, w, own, ix)],
  ];
  for (const [source, check] of checks) {
    try {
      found.push(...check().map((d) => alertOf(w, d)));
    } catch (cause) {
      rt.report(cause);
      found.push(alertOf(w, { file: source, detail: "scan-error", next: rescanNext(w, cause) }));
    }
  }
  if (w.filesChanged || w.base === undefined) await rescanRecords(rt, w);
  if (owner(rt, w)) await noteHistory(rt, w, found);
  return [...found, ...w.recordFound];
};
