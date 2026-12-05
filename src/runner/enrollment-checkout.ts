import { mkdirSync, rm, symlinkSync, writeFileSync } from "../io/sinks/files.js";
import { canonicalPath, directoryCopy, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { createTempDir } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { commandReply } from "../io/sources/command-reply.js";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { ignoresPathCase, pathCaseKey } from "../records/paths.js";
import { DATA, type Enrollment, type EnrolledProject, enrollmentPolicyDir } from "./enrollment-record.js";


export const gitEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_ALLOW_PROTOCOL: "file", GIT_NO_REPLACE_OBJECTS: "1", GIT_OPTIONAL_LOCKS: "0" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[name];
  return env;
};

const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: "Warden", GIT_AUTHOR_EMAIL: "warden@localhost", GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "Warden", GIT_COMMITTER_EMAIL: "warden@localhost", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
};

export const checkoutGit = async (cwd: string, args: string[], signal?: AbortSignal, env: NodeJS.ProcessEnv = {}): Promise<string> =>
  (await firstValueFrom(commandReply("git", args, { cwd, signal, env: { ...gitEnv(), ...env }, maxBuffer: 256 * 1024 * 1024 }))).stdout.trim();

export const commitAt = (root: string, ref: string, signal?: AbortSignal): Promise<string> =>
  checkoutGit(root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], signal);

const overlay = (dir: string, target: string): void => {
  readSnapshot(directoryCopy(enrollmentPolicyDir(dir), join(target, ".warden"), { recursive: true }));
  if (readSnapshot(pathExists(join(dir, DATA)))) readSnapshot(directoryCopy(join(dir, DATA), target, { recursive: true }));
};

interface Snapshot {
  checkout: string;
  e: Enrollment;
  staging: string;
  commit: string;
  parent?: string | undefined;
  signal?: AbortSignal | undefined;
}

async function snapshot({ checkout, e, staging, commit, parent, signal }: Snapshot): Promise<string> {
  const env = { GIT_INDEX_FILE: join(checkout, ".git", "warden-snapshot-index") };
  await checkoutGit(checkout, ["read-tree", commit], signal, env);
  const listed = (await checkoutGit(checkout, ["ls-files", "-z"], signal, env)).split("\0").filter((file) => file !== "");
  const ignoreCase = await ignoresPathCase(checkout);
  const keyOf = (path: string): string => pathCaseKey(path, ignoreCase);
  const globs = e.data.map(keyOf);
  const stripped = listed.filter((file) => {
    const key = keyOf(file);
    return key === ".warden" || key.startsWith(".warden/") || globs.some((glob) => matchesGlob(key, glob));
  });
  for (let i = 0; i < stripped.length; i += 500) await checkoutGit(checkout, ["update-index", "--force-remove", "--", ...stripped.slice(i, i + 500)], signal, env);
  await checkoutGit(checkout, ["--work-tree", staging, "add", "--force", "--ignore-removal", "--", "."], signal, env);
  const tree = await checkoutGit(checkout, ["write-tree"], signal, env);
  return checkoutGit(checkout, ["commit-tree", tree, ...(parent === undefined ? [] : ["-p", parent]), "-m", `Warden audit snapshot of ${commit}`], signal, SNAPSHOT_IDENTITY);
}

export interface Checkout {
  checkout: string;
  staging: string;
  at(commit: string, base?: string): Promise<string>;
}

export async function enrolledCheckout(e: EnrolledProject, scratch: string, signal?: AbortSignal): Promise<Checkout> {
  const checkout = join(scratch, "checkout");
  const staging = join(scratch, "staging");
  mkdirSync(staging);
  overlay(e.dir, staging);
  const format = await checkoutGit(e.root, ["rev-parse", "--show-object-format"], signal);
  await checkoutGit(scratch, ["init", "--quiet", "--object-format", format, "--", checkout], signal);
  const objects = join(await checkoutGit(e.root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal), "objects");
  writeFileSync(join(checkout, ".git", "objects", "info", "alternates"), `${objects}\n`);
  return {
    checkout,
    staging,
    at: async (commit: string, base?: string): Promise<string> => {
      const parent = base === undefined ? undefined : await snapshot({ checkout, e, staging, commit: base, signal });
      const head = await snapshot({ checkout, e, staging, commit, parent, signal });
      await checkoutGit(checkout, ["checkout", "--quiet", "--force", "--detach", head], signal);
      for (const link of e.links) {
        const target = join(e.root, link);
        if (readSnapshot(pathExists(target)) && !readSnapshot(pathExists(join(checkout, link)))) symlinkSync(target, join(checkout, link));
      }
      return parent ?? head;
    },
  };
}

export const withScratch = async <T>(run: (scratch: string) => Promise<T>): Promise<T> => {
  const scratch = readSnapshot(canonicalPath(await firstValueFrom(createTempDir(join(tmpdir(), "warden-enrollment-")))));
  try {
    return await run(scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};
