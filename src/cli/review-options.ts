export interface ReviewOptions {
  capability: string;
  pullRequest?: string;
  component?: string;
  base: string;
  head: string;
  previousHead?: string;
  previous?: string;
  previousReport?: string;
  requirements: string[];
  report?: string;
  format: "text" | "json";
}

type Sub = "brief" | "triage" | "record";
type Required = Pick<ReviewOptions, "capability" | "base" | "head">;

const FLAGS: [keyof ReviewOptions, string][] = [["capability", "--capability <id>"], ["base", "--base <ref>"], ["head", "--head <ref>"]];

const missingOptions = (sub: Sub, raw: Partial<ReviewOptions>): string[] => {
  const missing = FLAGS.filter(([k]) => raw[k] === undefined).map(([, f]) => f);
  if (sub !== "triage" && (raw.requirements ?? []).length === 0) missing.push("--requirements <paths...>");
  if (sub !== "brief" && raw.report === undefined) missing.push("--report <file>");
  return missing;
};

const refuseConflicts = (sub: Sub, raw: Partial<ReviewOptions>): void => {
  if (raw.previous !== undefined && raw.previousReport !== undefined) throw new Error("--previous and --previous-report both give the previous findings. Next action: run the command again with only one of them");
  if (sub === "triage" && raw.previousHead !== undefined && raw.previousReport === undefined) throw new Error("--previous-head needs --previous-report. Next action: run the command again with --previous-report <file>, the previous round's report");
  if ((raw.previous !== undefined || raw.previousReport !== undefined) && raw.previousHead === undefined) throw new Error("--previous and --previous-report need --previous-head. Next action: run the command again with --previous-head <ref>, the head the previous review covered");
};

const complete = (raw: Partial<ReviewOptions>): raw is Partial<ReviewOptions> & Required => FLAGS.every(([key]) => raw[key] !== undefined);

export function reviewOptions(sub: "brief" | "triage" | "record", raw: Partial<ReviewOptions>): ReviewOptions {
  const missing = missingOptions(sub, raw);
  if (missing.length > 0 || !complete(raw)) {
    throw new Error(`warden review ${sub} needs ${missing.join(", ")}. Next action: run warden review ${sub} again with ${missing.join(", ")}`);
  }
  refuseConflicts(sub, raw);
  return { requirements: [], format: "text", ...raw };
}

export const requiredReport = (sub: Sub, o: ReviewOptions): string => {
  if (o.report === undefined) throw new Error(`warden review ${sub} needs --report <file>. Next action: run warden review ${sub} again with --report <file>`);
  return o.report;
};
