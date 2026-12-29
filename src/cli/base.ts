import { pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { join } from "node:path";
import { LOCK_PATH, readLock } from "../compiler/lock.js";
import { RecordError } from "../records/load.js";
import { checkBaseAction, cleanHead, commitOf, containsHead, verifyBase } from "../runner/changed.js";
import { recordedBases } from "../runner/tamper.js";

const requireBase = (base: string | undefined, configured: string): string => {
  if (base !== undefined) return base;
  throw new RecordError("", "/base", `--base is missing; Warden takes the base branch from the command, never from the editable config. Next action: run warden check --base ${configured}`);
};

const refuseOwnBranch = (root: string, comparison: ReturnType<typeof verifyBase>): void => {
  if (!containsHead(root, comparison)) return;
  const base = comparison.name;
  const recorded = recordedBases(root);
  const original = recorded.at(-1);
  if (original === undefined || recorded.every((b) => b === base)) return;
  const working = readSnapshot(pathExists(join(root, LOCK_PATH))) ? readLock(root).config?.base : undefined;
  if (original === base && working === base) return;
  const next =
    original === base
      ? `the lock's base changed in this branch's history and now reads ${working}. Next action: revert base in .warden/config.yaml to ${original} and run warden compile`
      : `the lock first recorded base ${original}. Next action: run warden check --base ${original}`;
  throw new RecordError("", "/base", `--base ${base} already contains this work, so the merge-base lock would compare with itself; ${next}`);
};

export function verifyCheckBase(root: string, requested: string | undefined, configured: string, purpose: "change" | "review" = "change"): ReturnType<typeof verifyBase> {
  const comparison = verifyBase(root, requireBase(requested, configured), checkBaseAction);
  refuseOwnBranch(root, comparison);
  if (purpose !== "review" || comparison.name !== configured || cleanHead(root) !== comparison.commit) return comparison;
  const parent = commitOf(root, comparison.commit + "^1");
  if (!parent) throw new RecordError("", "/base", "the review candidate has no first parent. Next action: supply an earlier reachable base or fetch the missing history before reviewing");
  return { name: comparison.commit + "^1", commit: parent };
}
