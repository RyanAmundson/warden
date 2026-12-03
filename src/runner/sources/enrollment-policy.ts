import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Observable, defer } from "rxjs";
import { parseConfig } from "../../records/load.js";
import { POLICY, type EnrolledProject } from "../enrollment-record.js";

const readPacks = async (e: EnrolledProject): Promise<string[]> => {
  const file = join(e.dir, POLICY, "config.yaml");
  const config = parseConfig(file, await readFile(file, "utf8"));
  if (config.project !== e.project) throw new Error(`${file} names project ${config.project}, but ${join(e.dir, "enrollment.json")} names ${e.project}. Next action: make them match, then run warden enroll sign again`);
  return config.packs.filter((pack) => pack.enabled !== false).map((pack) => pack.id);
};

export const enabledAuditPacks = (entry: EnrolledProject): Observable<string[]> => defer(() => readPacks(entry));
