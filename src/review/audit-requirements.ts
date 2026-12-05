import { join, posix } from "node:path";
import { snapshot } from "../io/bridges/snapshot.js";
import { existingLinkStatus } from "../io/sources/paths.js";
import type { RecordSet } from "../records/types.js";

export const auditRequirements = (set: RecordSet): string[] => {
  const paths = set.config.packs.find(p => p.id === "review")?.settings?.auditRequirements;
  return Array.isArray(paths) && paths.every(path => typeof path === "string") ? paths : [];
};

export function requirementIssue(paths: string[], exists: (path: string) => boolean): string | undefined {
  if (!paths.length) return "Set auditRequirements in the review pack settings to the tracked requirement files for independent audit review.";
  for (const path of paths) {
    if (["", ".", ".."].includes(path) || posix.isAbsolute(path) || posix.normalize(path) !== path || path.startsWith("../") || path.includes("\0")) return `Expected a repository-relative requirement file: ${path}`;
    if (!exists(path)) return `The review pack needs the requirement file ${path}.`;
  }
  return undefined;
}

export function waitingForAuditReview(set: RecordSet) {
  if (!set.packs.some(p => p.id === "review")) return {};
  const issue = requirementIssue(auditRequirements(set), path => snapshot(existingLinkStatus(join(set.root, path)))?.isFile() === true);
  return issue === undefined ? {} : { "change-review": issue };
}
