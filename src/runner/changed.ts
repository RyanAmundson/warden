import { existingLinkStatus, linkStatus, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { commandBytes } from "../io/sources/process-output.js";
import { join, resolve } from "node:path";
import { RecordError } from "../records/load.js";
import { type BaseCommit, type BaseRef, comparisonCommit, env, fileList, git, gitLines, gitRecords, hasCommit, mergeBase, must, names, resolveBaseCommit, WORKTREE_FILES } from "./changed-git.js";

export { blobHeader, type Changes, changesSinceMergeBase, treeBlobsAt } from "./changed-diff.js";
export { type BaseRef, commitOf, hasCommit, mergeBase, resolveBaseCommit } from "./changed-git.js";

export const treeFiles = (root: string, at: string): string[] => fileList(root, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", at]);

export const worktreeFiles = (root: string): string[] => fileList(root, WORKTREE_FILES);

export const isRepository = (root: string): boolean => git(root, ["rev-parse", "--is-inside-work-tree"]).ok;

export interface MissingBase {
  base: string;
  tracking?: string;
  remote?: string;
}

export const checkBaseAction = ({ base, tracking, remote }: MissingBase): string => {
  if (tracking !== undefined) return `run git branch ${base} ${tracking}, then run the same warden command again`;
  if (remote !== undefined) return `run git fetch ${remote} ${base}:${base}, then run the same warden command again`;
  return "run warden check --base <an existing branch>";
};

export function verifyBase(root: string, base: string, action: (missing: MissingBase) => string): BaseCommit {
  if (!isRepository(root)) {
    throw new RecordError(root, "", "not a git repository");
  }
  const selected = resolveBaseCommit(root, base);
  if (selected !== undefined) return selected;
  const lines = (args: string[]): string[] => must(root, args).split("\n").filter((l) => l !== "");
  const tracking = lines(["for-each-ref", "--format=%(refname:lstrip=2)", `refs/remotes/*/${base}`])[0];
  const remote = tracking === undefined ? lines(["remote"]).find((r) => git(root, ["ls-remote", "--exit-code", "--heads", r, base]).ok) : undefined;
  throw new RecordError("", "/base", `base ref "${base}" does not exist. Next action: ${action({ base, ...(tracking === undefined ? {} : { tracking }), ...(remote === undefined ? {} : { remote }) })}`);
}

export function changedFiles(root: string, base: BaseRef): string[] {
  const selected = typeof base === "string" ? verifyBase(root, base, checkBaseAction) : base;
  const diff = ["diff", "-z", "--name-only", "--relative", "--diff-filter=ACMR"];
  const files = [
    ...names(must(root, [...diff, `${selected.commit}...HEAD`])),
    ...names(must(root, [...diff, "--cached"])),
    ...names(must(root, diff)),
    ...names(must(root, ["ls-files", "-z", "--others", "--exclude-standard"])),
  ];
  return [...new Set(files)].sort();
}

export const headCommit = (root: string): string | undefined => {
  const r = git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  return r.ok ? r.out.trim() : undefined;
};

export const cleanHead = (root: string): string | undefined =>
  must(root, ["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=none"]) === "" ? headCommit(root) : undefined;

export const matchesHead = (root: string, path: string): boolean => must(root, ["status", "--porcelain", "-z", "--ignored", "--", path]) === "";

export const containsHead = (root: string, base: BaseRef): boolean => git(root, ["merge-base", "--is-ancestor", "HEAD", comparisonCommit(root, base)]).ok;

export const stageFile = (root: string, path: string): void => {
  must(root, ["add", "--", path]);
};

export const unstagedFiles = (root: string): string[] => names(must(root, ["diff", "-z", "--name-only", "--relative"]));

export const trackedFiles = (root: string, paths: string[]): Set<string> => new Set(paths.length === 0 ? [] : names(must(root, ["--literal-pathspecs", "ls-files", "-z", "--cached", "--", ...paths])));

export function hasPathCommitIndex(root: string): boolean {
  const index = process.env.GIT_INDEX_FILE;
  if (index === undefined) return false;
  const file = resolve(root, index);
  const gitDir = must(root, ["rev-parse", "--absolute-git-dir"]).trim();
  const selected = join(gitDir, `next-index-${process.env.WARDEN_GIT_PID ?? process.ppid}.lock`);
  return file === selected && readSnapshot(existingLinkStatus(selected))?.isFile() === true;
}

export const stagedFiles = (root: string): string[] => names(must(root, ["diff", "-z", "--name-only", "--relative", "--cached", "HEAD"]));

export function lastCommittedText(root: string, path: string): string | undefined {
  const head = git(root, ["show", `HEAD:./${path}`]);
  if (head.ok) return head.out;
  if (!isRepository(root)) return undefined;
  const last = git(root, ["log", "-1", "--format=%H", "--", path]);
  if (!last.ok || last.out.trim() === "") return undefined;
  const before = git(root, ["show", `${last.out.trim()}^:./${path}`]);
  return before.ok ? before.out : undefined;
}

export async function listWorktreeEntries(root: string): Promise<Map<string, boolean>> {
  const entries = new Map<string, boolean>();
  const indexed = await gitRecords({ root, args: ["ls-files", "-z", "--stage"], delimiter: "\0", receive: (record) => {
    const file = record.slice(record.indexOf("\t") + 1);
    entries.set(file, entries.get(file) === true || record.startsWith("160000 "));
  } });
  if (indexed !== undefined) {
    throw new RecordError(root, "", `Git could not read tracked paths: ${indexed}. Next action: run git ls-files --stage from the project root to diagnose the Git error.`);
  }
  const untracked = await gitRecords({ root, args: ["ls-files", "-z", "--others", "--exclude-standard"], delimiter: "\0", receive: (file) => {
    if (!entries.has(file)) entries.set(file, false);
  } });
  if (untracked !== undefined) {
    throw new RecordError(root, "", `Git could not read untracked paths: ${untracked}. Next action: run git ls-files --others --exclude-standard from the project root to diagnose the Git error.`);
  }
  return entries;
}

export async function skippedIndexPaths(root: string, paths?: Set<string>): Promise<Set<string>> {
  const skipped = new Set<string>();
  if (paths?.size === 0) return skipped;
  const failure = await gitRecords({ root, args: ["ls-files", "-t", "-z"], delimiter: "\0", receive: (row) => {
    const path = row.slice(2);
    if (row.startsWith("S ") && (paths === undefined || paths.has(path))) skipped.add(path);
  } });
  if (failure !== undefined) {
    throw new RecordError(root, "", `Git could not read sparse checkout paths: ${failure}. Next action: run git ls-files -t from the project root to diagnose the Git error.`);
  }
  return skipped;
}

export function showAtCommit(root: string, commit: string, path: string): string | undefined {
  const spec = `${commit}:./${path}`;
  const result = git(root, ["show", spec]);
  if (result.ok) return result.out;
  if (!git(root, ["cat-file", "-e", spec]).ok) return undefined;
  return must(root, ["show", spec]);
}

export const showAtMergeBase = (root: string, base: BaseRef, path: string): string | undefined =>
  showAtCommit(root, mergeBase(root, base), path);

export const pathHistory = (root: string, at: string, path: string): string[] =>
  must(root, ["log", "--format=%H", at, "--", `./${path}`]).split("\n").filter((line) => line !== "");

export const indexTree = (root: string): string | undefined => {
  const r = git(root, ["write-tree"]);
  return r.ok ? r.out.trim() : undefined;
};

export const commonDir = (root: string): string => resolve(root, must(root, ["rev-parse", "--git-common-dir"]).trim());

export interface Committed {
  commit: string;
  tree: string;
  parents: string[];
  expectedTree?: string;
}

export interface Worktree {
  path: string;
  head?: string;
  branch?: string;
  detached?: boolean;
}

const UNBORN = /^0+$/;

export async function worktrees(root: string): Promise<Worktree[]> {
  return (await gitLines(root, ["worktree", "list", "--porcelain"])).join("\n")
    .split("\n\n")
    .flatMap((block) => {
      const path = /^worktree (.+)$/m.exec(block)?.[1];
      const head = /^HEAD ([0-9a-f]+)$/m.exec(block)?.[1];
      const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
      return path === undefined ? [] : [{ path, ...(head === undefined || UNBORN.test(head) ? {} : { head }), ...(branch === undefined ? {} : { branch }), ...(/^detached$/m.test(block) ? { detached: true } : {}) }];
    });
}

export async function repoTips(root: string, trees: Worktree[]): Promise<string[]> {
  const branches = await gitLines(root, ["for-each-ref", "--format=%(objectname)", "refs/heads"]);
  return [...new Set([...branches, ...trees.flatMap((w) => (w.head === undefined ? [] : [w.head]))])].sort();
}

const mergedTree = (root: string, parents: string[]): string | undefined => {
  if (parents.length !== 2) return undefined;
  const r = git(root, ["merge-tree", "--write-tree", ...parents]);
  return r.ok || r.out !== "" ? r.out.split("\n")[0] : undefined;
};

const commitLine = (line: string): [string, string, string[]] => {
  const [commit, tree, ...parents] = line.split(" ");
  if (commit === undefined || tree === undefined) throw new Error(`git log printed a commit line without a tree: ${line}`);
  return [commit, tree, parents];
};

const describeCommits = (root: string, lines: string[]): Committed[] => {
  const commits = lines
    .filter((l) => l !== "")
    .map((l) => {
      const [commit, tree, parents] = commitLine(l);
      return { commit, tree, parents: parents.filter((p) => p !== "") };
    });
  const single = [...new Set(commits.flatMap((c) => (c.parents.length === 1 ? c.parents : [])))];
  const trees = new Map(
    single.length === 0
      ? []
      : must(root, ["log", "--no-walk=unsorted", "--format=%H %T", ...single, "--"])
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => {
            const [commit, tree] = commitLine(l);
            return [commit, tree] as const;
          }),
  );
  return commits.map((c) => {
    const [parent] = c.parents;
    const expectedTree = c.parents.length === 1 && parent !== undefined ? trees.get(parent) : mergedTree(root, c.parents);
    return { ...c, ...(expectedTree === undefined ? {} : { expectedTree }) };
  });
};
const described = (root: string, range: string[]): Committed[] =>
  describeCommits(root, must(root, ["log", "--format=%H %T %P", ...range, "--"]).split("\n"));

const FETCHED = /^(fetch|pull|clone)/;

export async function fetchedTips(root: string): Promise<string[]> {
  const remotes = must(root, ["remote"]).split("\n").filter((r) => r !== "");
  const refs = remotes.flatMap((r) => must(root, ["for-each-ref", "--format=%(refname)", `refs/remotes/${r}/`]).split("\n").filter((l) => l !== ""));
  if (refs.length === 0) return [];
  const log = await gitLines(root, ["reflog", "show", "--format=%H%x09%gs", "--stdin", "--"], refs.join("\n") + "\n");
  return [...new Set(log.flatMap((line) => {
    const [sha, subject] = line.split("\t");
    return sha !== undefined && sha !== "" && FETCHED.test(subject ?? "") ? [sha] : [];
  }))];
}

export async function newCommits(root: string, tips: string[], seen: string[]): Promise<Committed[]> {
  const previous = new Set(seen);
  if (tips.every((tip) => previous.has(tip))) return [];
  const revisions = [...new Set([...seen, ...await fetchedTips(root)])];
  const known = (await gitLines(root, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], revisions.map((tip) => `${tip}^{commit}\n`).join("")))
    .filter((line) => line.endsWith(" commit"))
    .map((line) => `^${line.split(" ")[0]}\n`);
  return describeCommits(root, await gitLines(root, ["log", "--format=%H %T %P", "--stdin", "--"], [...tips.map((tip) => `${tip}\n`), ...known].join("")));
}

export const allTips = async (root: string, tips: string[]): Promise<string[]> => [...new Set([...await gitLines(root, ["for-each-ref", "--format=%(objectname)"]), ...tips])];

export const covers = (root: string, run: { tree?: string; mergeBase?: string }, c: Committed): boolean => {
  const parent = c.parents[0];
  return run.tree === c.tree && (parent === undefined || (run.mergeBase !== undefined && (run.mergeBase === parent || isAncestor(root, run.mergeBase, parent))));
};

export interface StagedBlob {
  path: string;
  sha: string;
}

export interface StagedMismatch {
  paths: string[];
  hidden: string[];
  absent: StagedBlob[];
  inherited?: StagedBlob[];
}

export function checkoutBlobs(root: string, paths: string[], dir: string): string {
  readSnapshot(commandBytes("git", ["--literal-pathspecs", "checkout-index", `--prefix=${dir}/`, "--ignore-skip-worktree-bits", "-z", "--stdin"], { cwd: root, env: env(), input: paths.map((p) => `${p}\0`).join(""), stdio: ["pipe", "ignore", "pipe"] }));
  return join(dir, must(root, ["rev-parse", "--show-prefix"]).trim());
}

export type SparseMode = "cone" | "patterns" | "off";

export const sparseMode = (root: string): SparseMode => {
  const on = (key: string): boolean => git(root, ["config", "--bool", key]).out.trim() === "true";
  return !on("core.sparseCheckout") ? "off" : on("core.sparseCheckoutCone") ? "cone" : "patterns";
};

export function stagedMismatch(root: string, base: BaseRef, readInherited = false): StagedMismatch {
  const literal = (args: string[]): string[] => names(must(root, ["--literal-pathspecs", ...args]));
  const at = mergeBase(root, base);
  const changed = (against: string): string[] => literal(["diff", "-z", "--cached", "--name-only", "--relative", "--no-renames", "--diff-filter=AMT", against]);
  const selected = new Set(changed("HEAD"));
  const staged = [...new Set([...changed(at), ...selected])];
  if (staged.length === 0) return { paths: [], hidden: [], absent: [] };
  const index = new Map(
    literal(["ls-files", "-s", "-z", "--", ...staged]).flatMap((line) => {
      const separator = line.indexOf("\t");
      const [mode, sha] = line.slice(0, separator).split(" ");
      return mode === undefined || sha === undefined ? [] : [[line.slice(separator + 1), { mode, sha }] as const];
    }),
  );
  const tags = new Map(literal(["ls-files", "-v", "-z", "--", ...staged]).map((line) => [line.slice(2), line[0]] as const));
  const regular = staged.filter((p) => index.get(p)?.mode === "100644" || index.get(p)?.mode === "100755");
  const present = regular.filter((p) => readSnapshot(pathExists(join(root, p))) && readSnapshot(linkStatus(join(root, p))).isFile());
  const hashes = present.length === 0 ? [] : must(root, ["--literal-pathspecs", "hash-object", "--", ...present]).trim().split("\n");
  const work = new Map(present.map((p, i) => [p, hashes[i]]));
  const absent = new Set(regular.filter((p) => tags.get(p)?.toUpperCase() === "S" && !readSnapshot(pathExists(join(root, p)))));
  const paths = regular.filter((p) => !absent.has(p) && work.get(p) !== index.get(p)?.sha);
  const hidden = paths.filter((p) => tags.get(p) === "S" || /^[a-z]$/.test(tags.get(p) ?? ""));
  const inherited = new Set(readInherited ? paths.filter((p) => !selected.has(p) && !hidden.includes(p)) : []);
  const hashOf = (path: string): string => {
    const sha = index.get(path)?.sha;
    if (sha === undefined) throw new Error(`git ls-files --stage lists no hash for ${path}`);
    return sha;
  };
  const blobs = (files: Iterable<string>): StagedBlob[] => [...files].map((path) => ({ path, sha: hashOf(path) }));
  return {
    paths: paths.filter((p) => !inherited.has(p)), hidden, absent: blobs(absent),
    ...(inherited.size === 0 ? {} : { inherited: blobs(inherited) }),
  };
}

export const COMMIT_LOOKUP_BATCH = 256;

const fullObjectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export function commitsOf(root: string, shas: string[]): Committed[] {
  const batchable = shas.length > 1 && shas.length <= COMMIT_LOOKUP_BATCH && shas.every((sha) => fullObjectId.test(sha));
  const known = batchable
    ? must(root, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], shas.map((sha) => `${sha}^{commit}\n`).join(""))
        .split("\n")
        .flatMap((line) => line.endsWith(" commit") ? [line.slice(0, -" commit".length)] : [])
    : shas.filter((sha) => hasCommit(root, sha));
  return known.length === 0 ? [] : described(root, ["--no-walk=unsorted", ...known]);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);

export const lockVersionAt = (root: string, commit: string): string | undefined => {
  const r = git(root, ["show", `${commit}:.warden/lock.json`]);
  if (!r.ok) return undefined;
  try {
    const version = field(JSON.parse(r.out), "warden");
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
};

export const isAncestor = (root: string, ancestor: string, of: string): boolean => git(root, ["merge-base", "--is-ancestor", ancestor, of]).ok;

export async function reachable(root: string, shas: string[], tips: string[]): Promise<Set<string>> {
  if (shas.length === 0) return new Set();
  const present = (await gitLines(root, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], shas.map((sha) => `${sha}^{commit}\n`).join("")))
    .flatMap((line) => line.endsWith(" commit") ? [line.slice(0, -" commit".length)] : []);
  if (present.length === 0) return new Set();
  const outside = new Set(await gitLines(root, ["rev-list", "--ignore-missing", "--stdin"], [...present.map((sha) => `${sha}\n`), ...tips.map((t) => `^${t}\n`)].join("")));
  return new Set(present.filter((sha) => !outside.has(sha)));
}

export function restoreAction(root: string, path: string): string {
  if (git(root, ["cat-file", "-e", `HEAD:${path}`]).ok) return `run git checkout HEAD -- .warden in ${root}`;
  const removedBy = git(root, ["rev-list", "-1", "HEAD", "--", path]).out.trim();
  if (removedBy === "") return `run warden init in ${root}`;
  return `run git checkout ${removedBy}^ -- .warden in ${root}`;
}
