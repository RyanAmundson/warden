import { directoryCopy } from "../io/copy.js";
import { mkdirSync, rmSync, writeFileSync } from "../io/sinks/files.js";
import { canonicalPath, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileText } from "../io/sources/file-contents.js";
import { firstValueFrom } from "rxjs";
import { enrolledBlob } from "./sources/git-blobs.js";
import { join, matchesGlob } from "node:path";
import { compile } from "../compiler/compile.js";
import { parseConfig } from "../records/load.js";
import { BASELINE, DATA, POLICY, baselineGaps, type Enrollment, enrollmentDir, readEnrollment } from "./enrollment-record.js";
import { commitAt, enrolledCheckout, checkoutGit as git, gitEnv, withScratch } from "./enrollment-checkout.js";

export async function compileEnrollment(dir: string, wardenRoot: string): Promise<{ gaps: number }> {
  const e = { ...readEnrollment(dir), dir };
  return withScratch(async (scratch) => {
    const { checkout, at } = await enrolledCheckout(e, scratch);
    await at(await commitAt(e.root, e.ref));
    const { findings, written } = await compile(checkout, wardenRoot);
    if (findings.length > 0) throw new Error(`warden compile reported ${findings.map((f) => `${f.code} ${f.record}: ${f.message}`).join("; ")}. Next action: fix ${join(dir, POLICY, "config.yaml")}, then run warden enroll compile again`);
    const outside = written.filter((file) => !file.startsWith(".warden/"));
    if (outside.length > 0) throw new Error(`warden compile wrote ${outside.join(", ")} outside .warden, which an enrollment cannot hold. Next action: disable the packs that generate those files in ${join(dir, POLICY, "config.yaml")}, then run warden enroll compile again`);
    rmSync(join(dir, POLICY), { recursive: true, force: true });
    readSnapshot(directoryCopy(join(checkout, ".warden"), join(dir, POLICY)));
    if (!readSnapshot(pathExists(join(dir, BASELINE)))) writeFileSync(join(dir, BASELINE), "{}\n");
    return { gaps: baselineGaps(readSnapshot(fileText(join(dir, BASELINE), "utf8")), join(dir, BASELINE)) };
  });
}

interface Migration {
  dir: string;
  project: string;
  gaps: number;
  sourceGaps: number;
}

interface MigrationJob {
  dir: string;
  root: string;
  ref: string;
  commit: string;
  project: string;
  show: (path: string) => Promise<Buffer>;
  listed: string[];
  policy: string[];
  wardenRoot: string;
  data: string[];
  links: string[];
  initialBase?: string | undefined;
  keepLocal?: boolean | undefined;
}

type MigrationOptions = Pick<MigrationJob, "ref" | "data" | "links" | "initialBase" | "keepLocal"> & { from: string };

export async function migrateEnrollment(repo: string, { ref, from, data, links, initialBase, keepLocal }: MigrationOptions, wardenRoot: string): Promise<Migration> {
  const root = readSnapshot(canonicalPath(repo));
  if (await git(root, ["rev-parse", "--show-toplevel"]) !== root) throw new Error(`${repo} is not the top of a Git checkout. Next action: pass the repository's root folder`);
  const commit = await commitAt(root, from);
  const tip = await commitAt(root, ref);
  initialBase ??= (await git(root, ["rev-list", "--parents", "-1", tip])).split(" ")[1] ?? tip;
  const show = (path: string): Promise<Buffer> => firstValueFrom(enrolledBlob(root, `${commit}:${path}`, gitEnv()));
  const listed = (await git(root, ["ls-tree", "-r", "-z", "--name-only", commit])).split("\0").filter((file) => file !== "");
  const policy = listed.filter((file) => file.startsWith(".warden/"));
  if (!policy.includes(".warden/config.yaml")) throw new Error(`${commit} in ${root} has no .warden/config.yaml to migrate. Next action: pass --from a commit that holds the in-repo enrollment`);
  const config = parseConfig(".warden/config.yaml", (await show(".warden/config.yaml")).toString("utf8"));
  const dir = enrollmentDir(root, ref);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  try {
    return await writeMigration({ dir, root, ref, commit, project: config.project, show, listed, policy, wardenRoot, data, links, ...(keepLocal ? { keepLocal } : {}), ...(initialBase === undefined ? {} : { initialBase }) });
  } catch (cause) {
    rmSync(dir, { recursive: true, force: true });
    throw cause;
  }
}

async function writeMigration({ dir, root, ref, commit, project, show, listed, policy, wardenRoot, data, links, initialBase, keepLocal }: MigrationJob): Promise<Migration> {
  const enrollment: Enrollment = { project, root, ref, data, links, ...(keepLocal ? { keepLocal } : {}), ...(initialBase === undefined ? {} : { initialBase }) };
  writeFileSync(join(dir, "enrollment.json"), `${JSON.stringify(enrollment, null, 2)}\n`);
  const copy = async (path: string, to: string): Promise<void> => {
    mkdirSync(join(to, ".."), { recursive: true });
    writeFileSync(to, await show(path));
  };
  for (const file of policy) await copy(file, join(dir, POLICY, file.slice(".warden/".length)));
  for (const file of listed.filter((f) => data.some((glob) => matchesGlob(f, glob)))) await copy(file, join(dir, DATA, file));
  const source = policy.includes(".warden/baseline.json") ? baselineGaps((await show(".warden/baseline.json")).toString("utf8"), `${commit}:.warden/baseline.json`) : 0;
  const { gaps } = await compileEnrollment(dir, wardenRoot);
  if (gaps !== source) throw new Error(`the enrolled baseline holds ${gaps} gaps, but ${commit}'s .warden/baseline.json holds ${source}. Next action: report this to Warden's maintainers with ${dir}`);
  return { dir, project, gaps, sourceGaps: source };
}
