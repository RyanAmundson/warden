import { fileCopy, rmSync, snapshot as readSnapshot } from "./dist/io.js";
import { join } from "node:path";
import { mustGit } from "./gate-runtime.js";

export function workingSnapshot(cwd, scratch, snapshot = false) {
  if (mustGit(["ls-files", "-v", "-z"], cwd).split("\0").some((row) => /^[a-zS] /.test(row))) throw new Error("cannot capture hidden or sparse worktree entries");
  const indexFile = join(scratch, "input-index");
  const env = { GIT_INDEX_FILE: indexFile };
  const index = mustGit(["rev-parse", "--path-format=absolute", "--git-path", "index"], cwd).trim();
  readSnapshot(fileCopy(index, indexFile));
  try {
    const indexTree = mustGit(["write-tree"], cwd, env).trim();
    mustGit(["add", "-A", "--", "."], cwd, env);
    if (snapshot) mustGit(["update-index", "--force-remove", "--", "node_modules"], cwd, env);
    if (mustGit(["ls-files", "--stage", "-z"], cwd, env).split("\0").some((row) => row.startsWith("160000 "))) {
      throw new Error("dirty verification cannot capture a nested Git checkout");
    }
    return { indexTree, workingTree: mustGit(["write-tree"], cwd, env).trim(), head: mustGit(["rev-parse", "HEAD"], cwd).trim() };
  } finally {
    rmSync(indexFile, { force: true });
  }
}

export function requireSnapshot(expected, current) {
  if (expected.head !== current.head || expected.indexTree !== current.indexTree || expected.workingTree !== current.workingTree) {
    throw new Error("the candidate changed during verification");
  }
}

export function restoreSnapshot(cwd, { indexTree, workingTree }) {
  mustGit(["read-tree", "--reset", "-u", workingTree], cwd);
  mustGit(["read-tree", indexTree], cwd);
}
