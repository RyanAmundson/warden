import { copyDirectory } from "../io/copy.js";
import { createTempDir, mkdir, rename, rm, writeFile } from "../io/sinks/files.js";
import { directoryItems, linkStatus, pathExists } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { fileBytes, fileText } from "../io/sources/file-contents.js";
import { readFileText } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { isUtf8 } from "node:buffer";
import { commandReply } from "../io/sources/command-reply.js";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { canonicalJson, readLockFile, sha256 } from "../compiler/lock.js";
import { ENROLLMENT_NAMESPACE, type EnrolledProject, enrollmentManifest, writeEnrollmentSignature } from "../runner/enrollment-record.js";
import { wardenHome } from "../runner/evidence.js";
import { TRUST_SIGNERS, signedBy } from "../runner/trust.js";
import { PackSettingsError } from "./pack-settings.js";
import { isRecord } from "./type-guards.js";
import { requireOwnerKey } from "./trust.js";

let prompting = false;

interface PolicyManifest {
  enrollment: Record<string, unknown>;
  files: Record<string, string>;
}

const isManifest = (value: unknown): value is PolicyManifest =>
  isRecord(value) && isRecord(value.enrollment) && isRecord(value.files) && Object.values(value.files).every((digest) => typeof digest === "string");

function parseManifest(dir: string, text: string): PolicyManifest {
  const value: unknown = JSON.parse(text);
  if (!isManifest(value)) throw new Error(`${dir} holds no Warden policy manifest.`);
  return value;
}

export const stagedEnrollmentDir = (entry: EnrolledProject) => join(wardenHome(), "staged-enrollments", basename(entry.dir));

const approvedParent = (entry: EnrolledProject) => join(wardenHome(), "approved-enrollments", basename(entry.dir));
export const approvedEnrollmentDir = (entry: EnrolledProject, revision: string) => join(approvedParent(entry), revision);

function validateDirectory(dir: string) {
  if (!readSnapshot(linkStatus(dirname(dir))).isDirectory() || !readSnapshot(linkStatus(dir)).isDirectory() || readSnapshot(directoryItems(dir, { recursive: true, withFileTypes: true }))
    .some((file) => !file.isFile() && !file.isDirectory())) {
    throw new PackSettingsError(422, "Enrollment review requires regular files and directories.");
  }
}

function stagedPolicy(entry: EnrolledProject, dir: string) {
  if (!readSnapshot(pathExists(dir))) return undefined;
  validateDirectory(dir);
  const text = enrollmentManifest(dir);
  const staged = parseManifest(dir, text);
  const { project, root, ref } = staged.enrollment;
  if (project !== entry.project || root !== entry.root || ref !== entry.ref) {
    throw new PackSettingsError(409, "The staged policy belongs to a different project, checkout, or branch.");
  }
  return { dir, text, staged, revision: sha256(text) };
}

function diffEntries<T>(current: Record<string, T>, proposed: Record<string, T>) {
  return [...new Set([...Object.keys(current), ...Object.keys(proposed)])].sort().flatMap((name) => {
    const before = Object.hasOwn(current, name) ? current[name] : undefined;
    const after = Object.hasOwn(proposed, name) ? proposed[name] : undefined;
    if (canonicalJson(before) === canonicalJson(after)) return [];
    return [{ name, change: before === undefined ? "Added" : after === undefined ? "Removed" : "Changed", before, after }];
  });
}

function reviewedFile(dir: string, name: string, digest: string) {
  const file = join(dir, name);
  const bytes = readSnapshot(fileBytes(file));
  if (sha256(bytes) !== digest) {
    throw new PackSettingsError(409, "The policy files changed during review. Reload the project's Checks tab.");
  }
  return isUtf8(bytes) ? { text: bytes.toString("utf8"), binary: false } : { text: bytes.toString("base64"), binary: true };
}

export function enrollmentReview(entry: EnrolledProject, wardenRoot: string, directory = stagedEnrollmentDir(entry)) {
  const policy = stagedPolicy(entry, directory);
  if (policy === undefined) return { ref: entry.ref, stage: null };
  const { dir, staged, text, revision } = policy;
  const approved = approvedEnrollmentDir(entry, revision);
  const signed = join(approved, "signed.json");
  const signature = `${signed}.sig`;
  const verified = readSnapshot(pathExists(signed)) && readSnapshot(pathExists(signature)) && readSnapshot(fileText(signed, "utf8")) === text &&
    signedBy(join(wardenRoot, TRUST_SIGNERS), ENROLLMENT_NAMESPACE, text, readSnapshot(fileText(signature, "utf8"))) &&
    enrollmentManifest(approved) === text;
  validateDirectory(entry.dir);
  const active = parseManifest(entry.dir, enrollmentManifest(entry.dir));
  const lockName = "policy/lock.json";
  const rules = (directory: string, files: Record<string, string>) =>
    readLockFile(join(directory, lockName), reviewedFile(directory, lockName, files[lockName] ?? "").text).guardrails;
  return { ref: entry.ref, stage: {
    revision, verified, canSign: process.platform === "darwin",
    settings: diffEntries(active.enrollment, staged.enrollment),
    rules: diffEntries(rules(entry.dir, active.files), rules(dir, staged.files)),
    files: diffEntries(active.files, staged.files).map(({ name, change, before, after }) => ({
      name, change,
      before: before === undefined ? undefined : reviewedFile(entry.dir, name, before),
      after: after === undefined ? undefined : reviewedFile(dir, name, after),
    })),
  } };
}

async function promptForSignature(text: string, key: string, entry: EnrolledProject, revision: string): Promise<string> {
  if (process.platform !== "darwin") throw new PackSettingsError(409, "The native signing prompt requires macOS.");
  const scratch = await firstValueFrom(createTempDir(join(tmpdir(), "warden-sign-")));
  try {
    const message = join(scratch, "policy");
    const askpass = join(scratch, "askpass");
    await writeFile(message, text, { mode: 0o600 });
    const approval = join(scratch, "approval");
    await writeFile(askpass, `#!/bin/sh
/usr/bin/osascript - "$WARDEN_SIGN_PROJECT" "$WARDEN_SIGN_REF" "$WARDEN_SIGN_REVISION" <<'APPLESCRIPT'
on run argv
  set notice to "Sign the reviewed Warden policy for " & item 1 of argv & return & item 2 of argv & return & "Policy " & item 3 of argv
  set response to display dialog notice with title "Warden policy signing" default answer "" with hidden answer buttons {"Cancel", "Sign"} default button "Sign" cancel button "Cancel" giving up after 90
  if gave up of response then error number -128
  return text returned of response
end run
APPLESCRIPT
status=$?
[ "$status" -eq 0 ] || exit "$status"
: > "$WARDEN_SIGN_APPROVAL"
`, { mode: 0o700 });
    const env = { ...process.env };
    delete env.SSH_AUTH_SOCK;
    try {
      await firstValueFrom(commandReply("/usr/bin/ssh-keygen", ["-q", "-Y", "sign", "-f", key, "-n", ENROLLMENT_NAMESPACE, message], {
        env: { ...env, SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: "force", WARDEN_SIGN_PROJECT: entry.project,
          WARDEN_SIGN_REF: entry.ref, WARDEN_SIGN_REVISION: revision, WARDEN_SIGN_APPROVAL: approval },
        timeout: 100_000,
      }));
    } catch {
      throw new PackSettingsError(409, "The signature was not created. Open the prompt again and unlock the owner key.");
    }
    if (!readSnapshot(pathExists(approval))) throw new PackSettingsError(409, "The native signing prompt did not approve this revision.");
    return await firstValueFrom(readFileText(`${message}.sig`, "utf8"));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

type Signer = (text: string, key: string, entry: EnrolledProject, revision: string) => Promise<string>;

interface SigningOptions {
  sign?: Signer;
  key?: string;
  directory?: string;
}

function reviewedPolicy(entry: EnrolledProject, wardenRoot: string, revision: unknown, directory: string) {
  const policy = stagedPolicy(entry, directory);
  if (policy === undefined || policy.revision !== revision) {
    throw new PackSettingsError(409, "The staged policy changed. Review the current changes before signing.");
  }
  const review = enrollmentReview(entry, wardenRoot, directory);
  if (review.stage === null || review.stage.revision !== revision) {
    throw new PackSettingsError(409, "The staged policy changed. Review the current changes before signing.");
  }
  if (review.stage.verified) {
    throw new PackSettingsError(409, "This policy revision already has a verified signature.");
  }
  return { policy, review };
}

async function createSnapshot(entry: EnrolledProject): Promise<string> {
  const parent = approvedParent(entry);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if (!readSnapshot(linkStatus(dirname(parent))).isDirectory() || !readSnapshot(linkStatus(parent)).isDirectory()) {
    throw new PackSettingsError(422, "The approved enrollment store must be a local directory.");
  }
  return await firstValueFrom(createTempDir(join(parent, ".pending-")));
}

async function copyPolicy(source: string, target: string): Promise<void> {
  for (const name of ["enrollment.json", "policy", "data"]) {
    const from = join(source, name);
    if (readSnapshot(pathExists(from))) await firstValueFrom(copyDirectory(from, join(target, name)));
  }
}

function signingTarget(entry: EnrolledProject, options: SigningOptions) {
  return {
    directory: options.directory ?? stagedEnrollmentDir(entry),
    key: options.key ?? join(homedir(), ".ssh", "warden_owner"),
    sign: options.sign ?? promptForSignature,
  };
}

export async function signReviewedEnrollment(entry: EnrolledProject, wardenRoot: string, revision: unknown, options: SigningOptions = {}) {
  const { directory, key, sign } = signingTarget(entry, options);
  const { policy, review } = reviewedPolicy(entry, wardenRoot, revision, directory);
  if (prompting) throw new PackSettingsError(409, "Finish the open signing prompt before starting another.");
  const signers = join(wardenRoot, TRUST_SIGNERS);
  requireOwnerKey(key, signers, "open Policy signing again");
  prompting = true;
  let snapshot: string | undefined;
  try {
    snapshot = await createSnapshot(entry);
    await copyPolicy(policy.dir, snapshot);
    validateDirectory(snapshot);
    if (enrollmentManifest(snapshot) !== policy.text) {
      throw new PackSettingsError(409, "The staged policy changed before signing. Review it again.");
    }
    const signature = await sign(policy.text, key, entry, policy.revision);
    if (stagedPolicy(entry, directory)?.revision !== revision) {
      throw new PackSettingsError(409, "The staged policy changed while you were signing. Review it again.");
    }
    if (!signedBy(signers, ENROLLMENT_NAMESPACE, policy.text, signature)) {
      throw new PackSettingsError(409, "The signature does not match Warden's trusted owner key.");
    }
    writeEnrollmentSignature(snapshot, policy.text, signature);
    await rename(snapshot, approvedEnrollmentDir(entry, policy.revision));
    return { ...review, stage: { ...review.stage, verified: true } };
  } finally {
    prompting = false;
    if (snapshot !== undefined) await rm(snapshot, { recursive: true, force: true });
  }
}
