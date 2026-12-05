import { withInputEvidence, type Evidence } from "../runner/evidence.js";
import { enrollmentPolicyDir } from "../runner/enrollment-record.js";
import { HttpError } from "./daemon-http.js";
import { type dashboardEvidence, type ProjectEntry } from "./daemon-projects.js";
import { currentRuleDetails, runEvidence } from "./run-evidence.js";
import { recordingOf } from "./video.js";

export const runStatus = ({ at, run, trigger, outcome, result, alert, mode, exit, steps }: Evidence) => ({
  at, run, trigger, outcome, result, alert, mode, exit, steps,
});
export const recentRun = (record: Evidence) => ({
  ...runStatus(record),
  tier: record.tier, root: record.root, attemptedRoot: record.attemptedRoot, ref: record.ref,
  file: record.file, files: record.files, ms: record.ms, ratchet: record.ratchet,
  failures: record.failures?.slice(0, 1),
});

const limitOf = (url: URL): number => {
  const asked = url.searchParams.get("limit");
  const limit = Number(asked ?? "20");
  if (!Number.isInteger(limit) || limit < 1) throw new HttpError(400, `limit must be a positive integer, not ${asked}`, "pass ?limit= with a positive integer");
  return limit;
};

const askedRun = (url: URL, records: Evidence[]): string | null => url.searchParams.get("run") ?? (url.searchParams.has("detail") ? records.at(-1)?.run ?? null : null);

const withVideo = (project: string, run: Evidence) => {
  const video = run.run === undefined ? undefined : recordingOf(project, run.run);
  return video === undefined ? run : { ...run, video };
};

export const historyRow = (run: Evidence) => ({
  ...recentRun(run), next: run.next, searchFiles: [...new Set(run.failures?.map(({ file }) => file))],
});

const streakRows = (runs: Evidence[], run: Evidence) => {
  const end = runs.findIndex((entry) => entry.outcome !== run.outcome || entry.result !== run.result || entry.alert !== run.alert || entry.next !== run.next);
  return runs.slice(0, end === -1 ? runs.length : end).map(({ at, run, trigger, tier, ms }) => ({ at, run, trigger, tier, ms }));
};

const ruleDetailsOf = async (wardenRoot: string, entry: ProjectEntry, detail: ReturnType<typeof runEvidence>, run: Evidence | undefined): Promise<ReturnType<typeof currentRuleDetails>> => {
  const { project } = entry;
  const enrollment = entry.auditOnly;
  const root = run?.root;
  if (detail === undefined || run === undefined || run.report !== undefined || root === undefined || (enrollment === undefined && !entry.roots.includes(root))) return undefined;
  return currentRuleDetails(run, detail.findings, { project, root, wardenRoot, ...(enrollment === undefined ? {} : { policyDir: enrollmentPolicyDir(enrollment.dir) }) });
};

export async function projectRuns(entry: ProjectEntry, url: URL, wardenRoot: string, evidence: ReturnType<typeof dashboardEvidence>): Promise<unknown> {
  const { project } = entry;
  const limit = limitOf(url);
  const { events, runs: records } = evidence.forProject(entry);
  const id = askedRun(url, records);
  const view = url.searchParams.get("view");
  if (id === null) {
    const rows = records.slice(-limit).reverse();
    return { project, runs: view === "list" ? rows.map(historyRow) : rows.map((run) => withVideo(project, run)) };
  }
  const detail = runEvidence(events, id, limit, records);
  const run = detail?.runs[0];
  if (run === undefined || detail === undefined) return { project, runs: [] };
  const ruleDetails = await ruleDetailsOf(wardenRoot, entry, detail, run);
  const receipt = withVideo(project, withInputEvidence(project, run));
  const rows = view === "receipt" ? { streak: streakRows(detail.runs, run), runs: [receipt] }
    : { runs: [receipt, ...detail.runs.slice(1).map((other) => withVideo(project, other))] };
  return { project, ...detail, ...(ruleDetails === undefined ? {} : { currentRuleDetails: ruleDetails }), ...rows };
}
