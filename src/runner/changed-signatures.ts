import { directoryNames, linkStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type BaseRef, git, mergeBase, must, names } from "./changed-git.js";

export interface Restore {
  base: string;
  paths: string[];
  known: string[];
  stray: string[];
  unstage: string[];
  aliased: boolean;
  aliasEntries?: string[];
}

interface Signatures {
  files: Map<string, string>;
  restore: Restore;
}

interface SignatureQuery {
  dir: string;
  allowedSignersFile: string;
  staged: boolean;
  alongside: string[];
}

interface CommitQuery extends SignatureQuery {
  root: string;
  at: string;
  head: string;
}

interface Scoped extends CommitQuery {
  icase: boolean;
  spec: string;
}

const scopedDiff = (q: Scoped, ...trees: string[]): string[] =>
  names(must(q.root, ["diff", "-z", "--name-only", "--no-renames", "--ignore-submodules=none", "--relative", ...trees, "--", q.spec]));

const changedIn = (q: Scoped): { committed: string[]; judged: string[] } => {
  const committed = scopedDiff(q, q.at, q.head);
  return { committed, judged: q.staged ? scopedDiff(q, "--cached", q.at) : committed };
};

const statusesOf = (log: string, mark: string): { seen: Set<string>; bad: Map<string, string> } => {
  const seen = new Set<string>();
  const bad = new Map<string, string>();
  for (const entry of log.split(mark).slice(1)) {
    const end = entry.search(/[\n\0]/);
    const status = entry.charAt(0);
    for (const path of names(entry.slice(end + 1).replace(/^\n/, ""))) {
      seen.add(path);
      if (status !== "G" && !bad.has(path)) bad.set(path, status);
    }
  }
  return { seen, bad };
};

const onDisk = (q: Scoped, p: string): string | undefined => {
  let path = q.dir;
  for (const part of p.slice(q.dir.length + 1).split("/")) {
    const entries = readSnapshot(directoryNames(join(q.root, path)));
    const name = entries.includes(part) ? part : q.icase ? entries.find((e) => e.toLowerCase() === part.toLowerCase()) : undefined;
    if (name === undefined) return undefined;
    path = `${path}/${name}`;
    const entry = readSnapshot(linkStatus(join(q.root, path)));
    if (entry.isSymbolicLink() || !entry.isDirectory()) return path;
  }
  return path;
};

const same = (q: Scoped, a: string, b: string): boolean => a === b || (q.icase && a.toLowerCase() === b.toLowerCase());

const aliasedIn = (q: Scoped, paths: string[], indexed: string[]): boolean =>
  new Set(paths.map((p) => p.toLowerCase())).size < paths.length || (q.icase && paths.some((p) => indexed.some((e) => e !== p && same(q, e, p))));

const restoreOf = (q: Scoped, paths: string[]): Restore => {
  const listed = (args: string[]): string[] => (paths.length === 0 ? [] : names(must(q.root, ["--literal-pathspecs", ...args, "--", ...paths])));
  const baseEntries = listed(["ls-tree", "-r", "-z", "--name-only", "--full-tree", q.at]);
  const known = [...new Set([...baseEntries, ...listed(["ls-files", "-z", "--cached"])])].sort();
  const stray = [...new Set(paths.filter((p) => !known.includes(p)).map((p) => onDisk(q, p)).filter((p) => p !== undefined))].sort();
  const indexed = names(must(q.root, ["ls-files", "-z", "--cached", "--", q.spec]));
  const unstage = stray.filter((p) => readSnapshot(linkStatus(join(q.root, p))).isSymbolicLink()).flatMap((p) => indexed.filter((e) => same(q, e, p)));
  const aliased = aliasedIn(q, paths, indexed);
  const candidates = [...paths, ...indexed];
  const aliasEntries = aliased && q.icase ? baseEntries.filter((p) => candidates.some((e) => e !== p && same(q, e, p))) : [];
  return { base: q.at, paths, known, stray, unstage, aliased, ...(aliasEntries.length === 0 ? {} : { aliasEntries }) };
};

export function changeSignatures(root: string, base: BaseRef, query: SignatureQuery): Signatures {
  return changeSignaturesAt({ ...query, root, at: mergeBase(root, base), head: "HEAD" });
}

export function changeSignaturesAt(query: CommitQuery): Signatures {
  const icase = git(query.root, ["config", "--bool", "core.ignorecase"]).out.trim() === "true";
  const q: Scoped = { ...query, icase, spec: `:(literal${icase ? ",icase" : ""})${query.dir}` };
  const { committed, judged } = changedIn(q);
  const scope = [...new Set([...committed, ...judged])];
  const files = new Map<string, string>();
  if (scope.length === 0) return { files, restore: { base: q.at, paths: [], known: [], stray: [], unstage: [], aliased: false } };
  const verify = ["-c", "gpg.ssh.program=ssh-keygen", "-c", "gpg.program=false", "-c", "gpg.x509.program=false", "-c", `gpg.ssh.allowedSignersFile=${q.allowedSignersFile}`, "--literal-pathspecs"];
  const mark = `\x01${randomUUID()}`;
  const log = must(q.root, [...verify, "log", "-z", "--topo-order", "--diff-merges=dense-combined", "--no-renames", "--ignore-submodules=none", "--relative", "--name-only", `--format=${mark}%G?`, `${q.at}..${q.head}`, "--", ...scope]);
  const { seen, bad } = statusesOf(log, mark);
  for (const path of committed) if (!seen.has(path)) bad.set(path, "N");
  for (const path of judged) {
    const status = bad.get(path);
    if (status !== undefined) files.set(path, status);
  }
  const paths = [...new Set([...bad.keys(), ...scope.filter((p) => q.alongside.includes(p))])].sort();
  return { files, restore: restoreOf(q, paths) };
}
