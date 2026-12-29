import { canonicalPath } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { join } from "node:path";
import { enrollmentDir, enrollmentTampering, signEnrollment } from "../runner/enrollment-record.js";
import { compileEnrollment, migrateEnrollment } from "../runner/enrollment-migration.js";
import { TRUST_SIGNERS } from "../runner/trust.js";
import { requireOwnerKey } from "./trust.js";

const sign = (repo: string, ref: string): string => `warden enroll sign ${repo} --ref ${ref} --key <your trust key>`;

interface MigrationOptions {
  wardenRoot: string;
  data: string[];
  links: string[];
  from?: string;
  initialBase?: string;
  keepLocal?: boolean;
}

export async function runEnrollMigrate(repo: string, ref: string, options: MigrationOptions): Promise<number> {
  const { data, links, wardenRoot, from, initialBase } = options;
  const m = await migrateEnrollment(repo, { ref, from: from ?? ref, data, links, initialBase, keepLocal: options.keepLocal }, wardenRoot);
  process.stdout.write(`Enrolled ${m.project} in ${m.dir}. Its baseline holds ${m.gaps} gaps, the same as the repository's .warden/baseline.json. Next action: review the enrollment, then run ${sign(readSnapshot(canonicalPath(repo)), ref)} in a terminal.\n`);
  return 0;
}

export async function runEnrollCompile(repo: string, ref: string, wardenRoot: string): Promise<number> {
  const root = readSnapshot(canonicalPath(repo));
  const dir = enrollmentDir(root, ref);
  const { gaps } = await compileEnrollment(dir, wardenRoot);
  process.stdout.write(`Compiled the enrolled policy in ${dir}. Its baseline holds ${gaps} gaps. Next action: review the change, then run ${sign(root, ref)} in a terminal.\n`);
  return 0;
}

export function runEnrollSign(repo: string, ref: string, key: string, wardenRoot: string): number {
  const root = readSnapshot(canonicalPath(repo));
  const dir = enrollmentDir(root, ref);
  const signers = join(wardenRoot, TRUST_SIGNERS);
  requireOwnerKey(key, signers, "run warden enroll sign again");
  signEnrollment(dir, key);
  if (enrollmentTampering(dir, signers).length > 0) throw new Error(`${key} is not an owner key in ${signers}, so the daemon would not honor this enrollment. Next action: sign with the key that ${signers} lists`);
  process.stdout.write(`Signed the enrollment in ${dir}. The daemon uses it at its next scan; restart the daemon if this enrollment is new.\n`);
  return 0;
}
