import { spawn } from "node:child_process";
import { RecordError } from "../records/load.js";
import { type BaseRef, env, gitRecords, mergeBase, must, names } from "./changed-git.js";

export interface Changes {
  lines: Map<string, Set<number> | "all">;
  renames: Map<string, string>;
}

const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/;

async function patchLines(root: string, at: string, stagedOnly: boolean, receive: (line: string) => void): Promise<void> {
  const args = ["-c", "core.quotePath=false", "diff", "-U0", "-M", "--no-color", "--no-ext-diff", "--relative", "--src-prefix=a/", "--dst-prefix=b/", ...(stagedOnly ? ["--cached"] : []), at, "--"];
  const failure = await gitRecords({ root, args, delimiter: "\n", receive });
  if (failure !== undefined) {
    throw new RecordError(root, "", `Git could not read the changed lines: ${failure}. Next action: run git diff from the project root to diagnose the Git error.`);
  }
}

export async function changesSinceMergeBase(root: string, base: BaseRef, stagedOnly = false): Promise<Changes> {
  const at = mergeBase(root, base);
  const lines: Changes["lines"] = new Map();
  let current: Set<number> | undefined;
  await patchLines(root, at, stagedOnly, (line) => {
    if (line.startsWith("+++ ")) {
      current = line.startsWith("+++ b/") ? new Set() : undefined;
      if (current !== undefined) lines.set(line.slice("+++ b/".length).replace(/\t$/, ""), current);
      return;
    }
    const hunk = HUNK.exec(line);
    if (hunk === null || current === undefined) return;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    for (let n = start; n < start + count; n++) current.add(n);
  });
  if (!stagedOnly) for (const file of names(must(root, ["ls-files", "-z", "--others", "--exclude-standard"]))) lines.set(file, "all");
  return { lines, renames: await renamesAt(root, at, stagedOnly) };
}

export async function renamesAt(root: string, at: string, stagedOnly = false): Promise<Changes["renames"]> {
  const entries: string[] = [];
  const args = ["diff", "-z", "-M", "--name-status", "--relative", ...(stagedOnly ? ["--cached"] : []), at];
  const error = await gitRecords({ root, args, delimiter: "\0", receive: (entry) => entries.push(entry) });
  if (error !== undefined) throw new Error(`git diff failed: ${error}`);
  return parseRenames(entries);
}

function parseRenames(status: string[]): Changes["renames"] {
  const renames = new Map<string, string>();
  for (let i = 0; i < status.length; i++) {
    const [kind = "", from, to] = status.slice(i, i + 3);
    if (kind.startsWith("R") && from !== undefined && to !== undefined) renames.set(from, to);
    i += kind.startsWith("R") || kind.startsWith("C") ? 2 : 1;
  }
  return renames;
}

interface TreeBlob {
  mode: string;
  oid: string;
}

export async function treeBlobsAt(root: string, at: string, folders: string[]): Promise<Map<string, TreeBlob>> {
  const result = new Map<string, TreeBlob>();
  const failure = await gitRecords({ root, args: ["--literal-pathspecs", "ls-tree", "-r", "-z", "--full-tree", at, "--", ...folders], delimiter: "\0", receive: (row) => {
    const tab = row.indexOf("\t");
    const match = /^(100[067][0-7]{2}) blob ([a-f0-9]+)$/.exec(row.slice(0, tab));
    if (match !== null && match[1] !== undefined && match[2] !== undefined) result.set(row.slice(tab + 1), { mode: match[1], oid: match[2] });
  } });
  if (failure !== undefined) throw new RecordError(root, "", `Git could not read the comparison tree: ${failure}. Next action: inspect that commit with git ls-tree, then rerun the check.`);
  return result;
}

export async function blobHeader(root: string, oid: string, size: number): Promise<string> {
  const child = spawn("git", ["cat-file", "blob", oid], { cwd: root, env: env(), stdio: ["ignore", "pipe", "ignore"] });
  const header = Buffer.alloc(size);
  let length = 0;
  let stopped = false;
  const completed = new Promise<boolean>((done) => {
    child.once("error", () => done(false));
    child.once("close", (code, signal) => done(code === 0 || (stopped && (signal === "SIGTERM" || signal === "SIGPIPE"))));
  });
  try {
    const out: AsyncIterable<Buffer> = child.stdout;
    for await (const chunk of out) {
      length += chunk.copy(header, length, 0, size - length);
      if (length === size) {
        stopped = child.kill();
        break;
      }
    }
  } finally {
    if (length < size && child.exitCode === null && child.signalCode === null) child.stdout.resume();
    if (!await completed) throw new RecordError(root, "", `Git could not read blob ${oid}. Next action: verify the comparison commit is available locally, then rerun the check.`);
  }
  return header.toString("utf8", 0, length);
}
