import { firstValueFrom } from "rxjs";
import { commandBytes, commandText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { commandReply } from "../io/sources/command-reply.js";
import { gitRecordScan, type GitRecords } from "./sources/git-record-scan.js";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RecordError } from "../records/load.js";

const noGrafts = join(tmpdir(), `warden-no-grafts-${randomUUID()}`);

export const env = (): NodeJS.ProcessEnv => ({
  ...process.env,
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_GRAFT_FILE: noGrafts,
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "core.commitGraph",
  GIT_CONFIG_VALUE_0: "false",
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

export const git = (root: string, args: string[], input?: string): { ok: boolean; out: string; err: string } => {
  try {
    return { ok: true, out: readSnapshot(commandText("git", args, { cwd: root, env: env(), encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] })), err: "" };
  } catch (cause) {
    if (cause === null || cause === undefined) throw new Error(`git ${args.join(" ")} failed with ${JSON.stringify(cause)} instead of an error`);
    if (!isRecord(cause) || typeof cause.status !== "number") throw cause;
    return { ok: false, out: textOf(cause.stdout), err: textOf(cause.stderr) };
  }
};

export const names = (text: string): string[] => text.split("\0").filter((l) => l !== "");

export const commitOf = (root: string, ref: string): string | undefined => {
  const result = git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  return result.ok ? result.out.trim() : undefined;
};

export const hasCommit = (root: string, ref: string): boolean => commitOf(root, ref) !== undefined;

export interface BaseCommit {
  name: string;
  commit: string;
}

export type BaseRef = string | BaseCommit;

const baseName = (base: BaseRef): string => typeof base === "string" ? base : base.name;

export function resolveBaseCommit(root: string, name: string): BaseCommit | undefined {
  const local = commitOf(root, name);
  if (local === undefined) return undefined;
  const head = "refs/heads/";
  const ref = name === "HEAD" || name === "@" ? "" : git(root, ["rev-parse", "--symbolic-full-name", "--verify", "--end-of-options", name]).out.trim();
  if (!ref.startsWith(head)) return { name, commit: local };
  const fromOrigin = git(root, ["show-ref", "--hash", "--verify", `refs/remotes/origin/${ref.slice(head.length)}`]);
  if (fromOrigin.ok) return { name, commit: fromOrigin.out.trim() };
  const upstream = git(root, ["for-each-ref", "--count=1", "--format=%(upstream)", ref]).out.trim();
  return { name, commit: upstream.startsWith("refs/remotes/") ? (commitOf(root, upstream) ?? local) : local };
}

export const comparisonCommit = (root: string, base: BaseRef): string =>
  typeof base === "string" ? (resolveBaseCommit(root, base)?.commit ?? base) : base.commit;

export const must = (root: string, args: string[], input?: string): string => {
  const r = git(root, args, input);
  if (!r.ok) throw new Error(`git ${args.join(" ")} failed: ${r.err.trim()}`);
  return r.out;
};

const LIST_BYTES = 1 << 28;

export const fileList = (root: string, args: string[]): string[] =>
  readSnapshot(commandText("git", args, { cwd: root, env: env(), encoding: "utf8", maxBuffer: LIST_BYTES, stdio: ["ignore", "pipe", "pipe"] })).split("\0").filter((file) => file !== "");

export const mergeBase = (root: string, comparison: BaseRef): string => {
  const r = git(root, ["merge-base", comparisonCommit(root, comparison), "HEAD"]);
  return checkedMergeBase(root, comparison, r);
};

export async function mergeBaseForScan(root: string, comparison: BaseRef, head: string | undefined): Promise<string> {
  const args = ["merge-base", comparisonCommit(root, comparison), head ?? "HEAD"];
  const result = await firstValueFrom(commandReply("git", args, { cwd: root, env: env() }, "")).then(
    ({ stdout }) => ({ ok: true, out: stdout }),
    (cause: unknown) => {
      if (!isRecord(cause) || typeof cause.code !== "number") throw cause;
      return { ok: false, out: textOf(cause.stdout) };
    },
  );
  return checkedMergeBase(root, comparison, result);
}

function checkedMergeBase(root: string, comparison: BaseRef, r: { ok: boolean; out: string }): string {
  const base = baseName(comparison);
  if (r.ok) return r.out.trim();
  if (git(root, ["rev-parse", "--is-shallow-repository"]).out.trim() === "true") {
    throw new RecordError("", "/base", `${base} and HEAD have no merge base in this shallow clone. Next action: run git fetch --unshallow, then run warden check --base ${base} again.`);
  }
  throw new RecordError("", "/base", `${base} and HEAD share no history. Next action: run warden check --base <the branch this work merges into>.`);
}

export function historyOf(root: string, path: string): string[] {
  const commits = names(must(root, ["log", "-z", "--full-history", "--format=%H", "HEAD", "--", path]));
  if (commits.length === 0) return [];
  const out = readSnapshot(commandBytes("git", ["cat-file", "--batch"], { cwd: root, env: env(), input: commits.map((sha) => `${sha}:./${path}\n`).join(""), maxBuffer: 1 << 30, stdio: ["pipe", "pipe", "pipe"] }));
  const texts: string[] = [];
  for (let at = 0; at < out.length; ) {
    const end = out.indexOf(10, at);
    const header = out.subarray(at, end).toString("utf8");
    at = end + 1;
    if (header.endsWith(" missing")) continue;
    const size = Number(header.slice(header.lastIndexOf(" ") + 1));
    texts.push(out.subarray(at, at + size).toString("utf8"));
    at += size + 1;
  }
  return texts;
}

export const gitRecords = (scan: Omit<GitRecords, "environment">): Promise<string | undefined> =>
  firstValueFrom(gitRecordScan({ ...scan, environment: env() }));

export async function gitLines(root: string, args: string[], input?: string): Promise<string[]> {
  const lines: string[] = [];
  const error = await gitRecords({ root, args, delimiter: "\n", receive: (line) => lines.push(line), input });
  if (error !== undefined) throw new Error(`git ${args[0]} failed: ${error}`);
  return lines;
}

export const WORKTREE_FILES = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];

const worktreePresent = (root: string): Promise<boolean> => firstValueFrom(commandReply("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, env: env() })).then(
  () => true,
  (cause: unknown) => {
    if (isRecord(cause) && typeof cause.code === "number") return false;
    throw cause;
  },
);

export function lazyWorktreeFiles(root: string): () => Promise<string[]> {
  let result: Promise<string[]> | undefined;
  return () => result ??= (async () => {
    if (!await worktreePresent(root)) return [];
    const files: string[] = [];
    const failure = await gitRecords({ root, args: WORKTREE_FILES, delimiter: "\0", receive: (file) => files.push(file) });
    if (failure !== undefined) throw new Error(`git ls-files failed: ${failure}`);
    return files;
  })();
}
