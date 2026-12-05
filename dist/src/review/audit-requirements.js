import { posix } from "node:path";
import { gitRecords } from "../runner/changed-git.js";
export const auditRequirements = (set) => {
    const paths = set.config.packs.find(p => p.id === "review")?.settings?.auditRequirements;
    return Array.isArray(paths) && paths.every(path => typeof path === "string") ? paths : [];
};
const validPath = (path) => !(["", ".", ".."].includes(path) || posix.isAbsolute(path) || posix.normalize(path) !== path || path.startsWith("../") || path.includes("\0"));
async function committedFiles(root, revision, paths) {
    const files = new Set();
    if (paths.length === 0)
        return files;
    const args = ["--literal-pathspecs", "ls-tree", "-z", revision, "--", ...paths];
    const failure = await gitRecords({ root, args, delimiter: "\0", receive: (row) => {
            if (/^100(644|755) blob /.test(row))
                files.add(row.slice(row.indexOf("\t") + 1));
        } });
    return failure === undefined ? files : new Set();
}
export async function requirementIssue(paths, root, revision = "HEAD") {
    if (!paths.length)
        return "Set auditRequirements in the review pack settings to the tracked requirement files for independent audit review.";
    const invalid = paths.findIndex((path) => !validPath(path));
    const valid = invalid < 0 ? paths : paths.slice(0, invalid);
    const files = await committedFiles(root, revision, valid);
    const missing = valid.find((path) => !files.has(path));
    if (missing !== undefined)
        return `The review pack needs the committed requirement file ${missing}.`;
    if (invalid >= 0)
        return `Expected a repository-relative requirement file: ${paths[invalid]}`;
    return undefined;
}
export async function waitingForAuditReview(set) {
    if (!set.packs.some(p => p.id === "review"))
        return {};
    const issue = await requirementIssue(auditRequirements(set), set.root);
    return issue === undefined ? {} : { "change-review": issue };
}
