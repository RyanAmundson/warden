import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readLockFile, sha256 } from "../compiler/lock.js";
import { parseConfig } from "../records/load.js";
import { checkEnrollmentPack } from "../runner/enrollment-audit.js";
import { enrollmentManifest, enrollmentPolicyDir, enrollmentsDir, enrollmentTampering } from "../runner/enrollment-record.js";
import { compileEnrollment } from "../runner/enrollment-migration.js";
import { appendEvidenceJson, readEvidence, wardenHome } from "../runner/evidence.js";
import { TRUST_SIGNERS } from "../runner/trust.js";
import { approvedEnrollmentDir, enrollmentReview, signReviewedEnrollment } from "./enrollment-signing.js";
import { PackSettingsError, draftPackSettings } from "./pack-settings.js";
import { isRecord } from "./type-guards.js";
export const ACTIVATABLE_PACK = "collection-folders";
const stagePath = (entry) => join(wardenHome(), "staged-pack-enrollments", basename(entry.dir));
const metadata = "base-revision";
const activeRevision = (entry) => sha256(enrollmentManifest(entry.dir));
const pending = new Set();
function assertTrusted(entry, wardenRoot) {
    if (enrollmentTampering(entry.dir, join(wardenRoot, TRUST_SIGNERS)).length) {
        throw new PackSettingsError(409, "Restore the signed active policy before changing this pack.");
    }
}
async function withPackChange(entry, action) {
    if (pending.has(entry.dir))
        throw new PackSettingsError(409, "A pack change is already in progress.");
    pending.add(entry.dir);
    try {
        return await action();
    }
    finally {
        pending.delete(entry.dir);
    }
}
function enabledIn(dir) {
    const path = join(enrollmentPolicyDir(dir), "config.yaml");
    const config = parseConfig(path, readFileSync(path, "utf8"));
    return config.packs.some((pack) => pack.id === ACTIVATABLE_PACK && pack.enabled !== false);
}
export function packActivation(entry, wardenRoot) {
    const dir = stagePath(entry);
    const review = enrollmentReview(entry, wardenRoot, dir);
    const change = review.stage === null ? null : {
        base: readFileSync(join(dir, metadata), "utf8"),
        enabled: enabledIn(dir),
    };
    const receipt = readEvidence(entry.project).filter((run) => run.trigger === "pack activation" && run.root === entry.root && run.ref === entry.ref && run.packs?.includes(ACTIVATABLE_PACK)).at(-1);
    return { ...review, change, stale: change !== null && change.base !== activeRevision(entry), receipt: receipt ?? null };
}
function assertActivatable(input) {
    if (!Array.isArray(input) || input.length !== 1 || input[0]?.id !== ACTIVATABLE_PACK || typeof input[0]?.enabled !== "boolean") {
        throw new PackSettingsError(422, "Published pack changes in Checks are currently available for Collection Folders.");
    }
}
export function stagePackActivation(entry, wardenRoot, revision, input) {
    return withPackChange(entry, async () => {
        assertActivatable(input);
        assertTrusted(entry, wardenRoot);
        const dir = stagePath(entry);
        if (existsSync(dir))
            throw new PackSettingsError(409, "Finish or discard the pending pack change.");
        const base = activeRevision(entry);
        const draft = await draftPackSettings(entry.root, wardenRoot, enrollmentPolicyDir(entry.dir), { project: entry.project, revision, input });
        if (draft.config === undefined)
            return { changed: false };
        mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
        const scratch = mkdtempSync(join(dirname(dir), ".prepare-"));
        try {
            for (const name of ["enrollment.json", "policy", "data"]) {
                if (existsSync(join(entry.dir, name)))
                    cpSync(join(entry.dir, name), join(scratch, name), { recursive: true });
            }
            writeFileSync(join(enrollmentPolicyDir(scratch), "config.yaml"), draft.config);
            await compileEnrollment(scratch, wardenRoot);
            if (activeRevision(entry) !== base)
                throw new PackSettingsError(409, "The active policy changed. Reload Checks and try again.");
            writeFileSync(join(scratch, metadata), base);
            renameSync(scratch, dir);
            return { changed: true };
        }
        finally {
            rmSync(scratch, { recursive: true, force: true });
        }
    });
}
const installRoot = () => join(wardenHome(), "pack-install");
function recordInstall(project, journal) {
    const path = join(journal, "receipt.json");
    if (!existsSync(path))
        return;
    const receipt = JSON.parse(readFileSync(path, "utf8"));
    const runOf = (value) => {
        if (value === null || value === undefined)
            throw new Error(`${path} holds ${value} instead of a Warden receipt.`);
        return isRecord(value) ? value.run : undefined;
    };
    if (!readEvidence(project).some((event) => event.run === runOf(receipt)))
        appendEvidenceJson(project, receipt);
}
export function recoverPackInstallations() {
    if (!existsSync(installRoot()))
        return;
    for (const name of readdirSync(installRoot()).filter((item) => /^[a-f0-9]{16}$/.test(item))) {
        const journal = join(installRoot(), name);
        const target = join(enrollmentsDir(), name);
        const backup = join(journal, "previous");
        if (!existsSync(backup)) {
            rmSync(journal, { recursive: true, force: true });
            continue;
        }
        if (!existsSync(target)) {
            renameSync(backup, target);
        }
        else {
            const { project } = JSON.parse(readFileSync(join(target, "enrollment.json"), "utf8"));
            recordInstall(project, journal);
            rmSync(join(wardenHome(), "staged-pack-enrollments", name), { recursive: true, force: true });
        }
        rmSync(journal, { recursive: true, force: true });
    }
}
function promote(entry, scratch, receipt) {
    const proposed = join(scratch, "proposed");
    const checkpoint = "checkpoint.json";
    if (existsSync(join(entry.dir, checkpoint)))
        copyFileSync(join(entry.dir, checkpoint), join(proposed, checkpoint));
    if (receipt !== undefined)
        writeFileSync(join(scratch, "receipt.json"), JSON.stringify(receipt), { flush: true });
    const journal = join(installRoot(), basename(entry.dir));
    renameSync(scratch, journal);
    const backup = join(journal, "previous");
    try {
        renameSync(entry.dir, backup);
        renameSync(join(journal, "proposed"), entry.dir);
        recordInstall(entry.project, journal);
    }
    catch (error) {
        if (existsSync(backup)) {
            if (existsSync(entry.dir))
                renameSync(entry.dir, join(journal, "proposed"));
            renameSync(backup, entry.dir);
        }
        rmSync(journal, { recursive: true });
        throw error;
    }
    rmSync(stagePath(entry), { recursive: true, force: true });
    rmSync(journal, { recursive: true });
}
const editRules = (proposed) => {
    const lock = join(enrollmentPolicyDir(proposed), "lock.json");
    return Object.entries(readLockFile(lock, readFileSync(lock, "utf8")).guardrails)
        .filter(([, rule]) => rule.implementation.startsWith("fs:collection-folders/") && rule.runs.includes("edit"))
        .map(([id]) => id);
};
const everyRuleChecked = (receipt, rules) => {
    const checked = new Set([...Object.keys(receipt.rules ?? {}), ...receipt.cachedRules ?? []]);
    return receipt.outcome === "ran" && receipt.exit === 0 && rules.length === 4 && checked.size === rules.length && rules.every((id) => checked.has(id));
};
function assertComplete(receipt, rules) {
    if (!everyRuleChecked(receipt, rules) || receipt.killedRules?.length || receipt.erroredRules?.length) {
        throw new PackSettingsError(422, receipt.next ?? "Warden could not complete all four Collection Folders rules. Retry the signed change from Checks.");
    }
}
async function firstRun(entry, wardenRoot, proposed, signal) {
    const candidate = { ...entry, dir: proposed };
    assertTrusted(candidate, wardenRoot);
    const receipt = enabledIn(proposed) ? await checkEnrollmentPack(candidate, ACTIVATABLE_PACK, { wardenRoot, signal }) : undefined;
    if (receipt !== undefined)
        assertComplete(receipt, editRules(proposed));
    return receipt;
}
export function finishPackActivation(entry, wardenRoot, { revision, discard }, exclusive) {
    return withPackChange(entry, async () => {
        const { stage, change, stale } = packActivation(entry, wardenRoot);
        if (stage === null || change === null || stage.revision !== revision) {
            throw new PackSettingsError(409, "The pending pack change was replaced. Reload Checks.");
        }
        const dir = stagePath(entry);
        if (discard) {
            rmSync(dir, { recursive: true });
            return { changed: false };
        }
        if (stale)
            throw new PackSettingsError(409, "The active policy changed. Discard this review and prepare the pack again.");
        if (!stage.verified)
            await signReviewedEnrollment(entry, wardenRoot, revision, { directory: dir });
        return exclusive(async (signal) => {
            assertTrusted(entry, wardenRoot);
            if (activeRevision(entry) !== change.base)
                throw new PackSettingsError(409, "The active policy changed while signing. Prepare the pack again.");
            mkdirSync(installRoot(), { recursive: true, mode: 0o700 });
            const scratch = mkdtempSync(join(installRoot(), ".activate-"));
            try {
                const proposed = join(scratch, "proposed");
                cpSync(approvedEnrollmentDir(entry, revision), proposed, { recursive: true });
                if (sha256(enrollmentManifest(proposed)) !== revision)
                    throw new PackSettingsError(409, "The approved policy files changed. Prepare the pack again.");
                const receipt = await firstRun(entry, wardenRoot, proposed, signal);
                signal.throwIfAborted();
                if (activeRevision(entry) !== change.base)
                    throw new PackSettingsError(409, "The active policy changed during the first run. Prepare the pack again.");
                promote(entry, scratch, receipt);
                return { changed: true };
            }
            finally {
                if (existsSync(entry.dir))
                    rmSync(scratch, { recursive: true, force: true });
            }
        });
    });
}
