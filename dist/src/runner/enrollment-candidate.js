import { directoryCopy } from "../io/sinks/files.js";
import { canonicalPath, directoryItems, linkStatus, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileText } from "../io/sources/file-contents.js";
import { join } from "node:path";
import { parseConfig } from "../records/load.js";
import { runEnrolledTier } from "./enrollment-audit.js";
import { commitAt, enrolledCheckout, checkoutGit as git, withScratch } from "./enrollment-checkout.js";
import { COMMIT, POLICY, enrollmentDir, enrollmentTampering, readEnrollment } from "./enrollment-record.js";
import { TRUST_SIGNERS } from "./trust.js";
const enrollmentsFor = async (checkout, ref, signal) => {
    const worktrees = await git(checkout, ["worktree", "list", "--porcelain", "-z"], signal);
    return worktrees.split("\0")
        .filter((field) => field.startsWith("worktree "))
        .map((field) => enrollmentDir(field.slice("worktree ".length), ref))
        .filter((dir) => readSnapshot(pathExists(join(dir, "enrollment.json"))));
};
const copiedEnrollment = (enrollment, scratch) => {
    const dir = join(scratch, "enrollment");
    readSnapshot(directoryCopy(enrollment, dir, { recursive: true }));
    if (!readSnapshot(linkStatus(dir)).isDirectory() || readSnapshot(directoryItems(dir, { recursive: true, withFileTypes: true })).some((entry) => entry.isSymbolicLink())) {
        throw new Error("The signed enrollment must contain only regular files and directories.");
    }
    return dir;
};
const enrolledCandidate = (dir, subject, signers) => {
    const invalid = enrollmentTampering(dir, signers)[0];
    if (invalid !== undefined)
        throw new Error(`Invalid enrollment: ${invalid.detail} (${invalid.file}).`);
    const e = { ...readEnrollment(dir), dir };
    if (e.project !== subject.project || e.ref !== subject.ref)
        throw new Error("The signed enrollment names a different project or ref.");
    return e;
};
const assertShared = async (checkout, e, signal) => {
    const common = (root) => git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal);
    if (readSnapshot(canonicalPath(await common(checkout))) !== readSnapshot(canonicalPath(await common(e.root)))) {
        throw new Error("The candidate checkout does not share the enrolled repository's Git objects.");
    }
};
const assertCommits = async (checkout, subject, signal) => {
    const { base, candidate } = subject;
    if (await commitAt(checkout, base, signal) !== base || await commitAt(checkout, candidate, signal) !== candidate) {
        throw new Error("The base and candidate must both name commits.");
    }
    await git(checkout, ["merge-base", "--is-ancestor", base, candidate], signal);
};
const policyPacks = (dir, project) => {
    const config = parseConfig(join(dir, POLICY, "config.yaml"), readSnapshot(fileText(join(dir, POLICY, "config.yaml"), "utf8")));
    if (config.project !== project)
        throw new Error("The signed policy names a different project.");
    return config.packs.filter((pack) => pack.enabled !== false).map((pack) => pack.id);
};
const isolatedReceipt = async ({ e, scratch, packs, opts }, subject) => {
    const isolated = await enrolledCheckout(e, scratch, opts.signal);
    const snapshotBase = await isolated.at(subject.candidate, subject.base);
    return runEnrolledTier({
        e, commit: subject.candidate, base: subject.base, tier: "boundary", checkout: isolated.checkout, staging: isolated.staging, snapshotBase,
        executable: opts.executable ?? join(opts.wardenRoot, "bin", "warden.js"),
        auditHome: join(scratch, "evidence"), packs, signal: opts.signal, rule: subject.rule,
    });
};
const completedResult = (receipt, rule) => {
    const { exit, outcome, result } = receipt;
    if (exit !== 0 || outcome !== "ran" || !Object.hasOwn(receipt.rules ?? {}, rule) || (result !== "pass" && result !== "fail"))
        return undefined;
    return result;
};
const isRecord = (value) => typeof value === "object" && value !== null;
const messageOf = (cause) => {
    if (cause === null || cause === undefined)
        throw new Error(`Warden caught ${String(cause)} while checking a candidate, which carries no message`);
    return isRecord(cause) ? cause.message : undefined;
};
const candidateReport = (receipt, rule, summary) => {
    const recorded = receipt.ruleOutcomes?.[rule];
    if (recorded && recorded.status !== "pass" && recorded.status !== "fail")
        return { ...summary, result: "error", message: recorded.reason ?? recorded.status };
    const result = completedResult(receipt, rule);
    if (result === undefined)
        return { ...summary, result: "error", message: receipt.next ?? `No completed result for ${rule}.` };
    return { ...summary, result, findings: receipt.failures, message: receipt.next };
};
const review = async ({ enrollment, checkout, scratch, opts, subject, summary }) => {
    const dir = copiedEnrollment(enrollment, scratch);
    const e = enrolledCandidate(dir, subject, opts.signers ?? join(opts.wardenRoot, TRUST_SIGNERS));
    await assertShared(checkout, e, opts.signal);
    await assertCommits(checkout, subject, opts.signal);
    const packs = policyPacks(dir, subject.project);
    const receipt = await isolatedReceipt({ e, scratch, packs, opts }, subject);
    return candidateReport(receipt, subject.rule, summary);
};
export async function checkCandidate(subject, checkout, opts) {
    const { project, ref, base, candidate } = subject;
    const summary = { version: 1, ...subject };
    const { signal } = opts;
    try {
        if (!COMMIT.test(base) || !COMMIT.test(candidate) || base.length !== candidate.length || base === candidate) {
            throw new Error("Supply distinct full base and candidate commit IDs.");
        }
        const enrolled = await enrollmentsFor(checkout, ref, signal);
        const [enrollment, alternate] = enrolled;
        if (enrollment === undefined || alternate !== undefined) {
            throw new Error(`Expected one signed enrollment for ${project} at ${ref}, found ${enrolled.length}.`);
        }
        return await withScratch((scratch) => review({ enrollment, checkout, scratch, opts, subject, summary }));
    }
    catch (cause) {
        return { ...summary, result: "error", message: messageOf(cause) };
    }
}
