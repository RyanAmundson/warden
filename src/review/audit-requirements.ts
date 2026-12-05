import { posix } from "node:path";
import { git } from "../runner/changed-git.js";
import type { RecordSet } from "../records/types.js";

export const auditRequirements = (set: RecordSet): string[] => {
  const paths = set.config.packs.find(p => p.id === "review")?.settings?.auditRequirements;
  return Array.isArray(paths) && paths.every(path => typeof path === "string") ? paths : [];
};

function committedFile(root: string, revision: string, path: string): boolean {
  const tree = git(root, ["--literal-pathspecs", "ls-tree", "-z", revision, "--", path]);
  return tree.ok && /^100(644|755) blob /.test(tree.out);
}

export function requirementIssue(paths: string[], root: string, revision = "HEAD"): string | undefined {
  if (!paths.length) return "Set auditRequirements in the review pack settings to the tracked requirement files for independent audit review.";
  for (const path of paths) {
    if (["", ".", ".."].includes(path) || posix.isAbsolute(path) || posix.normalize(path) !== path || path.startsWith("../") || path.includes("\0")) return `Expected a repository-relative requirement file: ${path}`;
    if (!committedFile(root, revision, path)) return `The review pack needs the committed requirement file ${path}.`;
  }
  return undefined;
}

export function waitingForAuditReview(set: RecordSet): Record<string, string> {
  if (!set.packs.some(p => p.id === "review")) return {};
  const issue = requirementIssue(auditRequirements(set), set.root);
  return issue === undefined ? {} : { "change-review": issue };
}
