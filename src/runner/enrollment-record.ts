import { fileBytes, fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { directoryItems, directoryNames, pathExists } from "../io/sources/paths.js";
import { isAbsolute, join } from "node:path";
import { canonicalJson, sha256 } from "../compiler/lock.js";
import { RecordError } from "../records/load.js";
import { wardenHome, writeAtomic } from "./evidence.js";
import { isBaseline, parseBaseline } from "./baseline.js";
import { signText, signedBy } from "./trust.js";

export const ENROLLMENT_NAMESPACE = "warden-enrollment";

export const POLICY = "policy";

export const DATA = "data";

export const SIGNED = "signed.json";

export const BASELINE = `${POLICY}/baseline.json`;

export const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

const PROJECT_ID = /^[a-z0-9][a-z0-9-]*$/;

export interface Enrollment {
  project: string;
  root: string;
  ref: string;
  data: string[];
  links: string[];
  keepLocal?: boolean;
  initialBase?: string;
  reportAdapters?: string[];
}

export interface EnrolledProject extends Enrollment {
  dir: string;
}

export interface EnrollmentTamper {
  file: string;
  detail: "unsigned" | "untrusted-signature" | "changed" | "added" | "removed" | "loosened";
  guardrail?: string;
}

interface Manifest {
  enrollment: Enrollment;
  files: Record<string, string>;
  baseline: unknown;
}

type SignedManifest = Pick<Manifest, "files" | "baseline"> & { enrollment: unknown };

export const enrollmentsDir = (): string => join(wardenHome(), "enrollments");

export const enrollmentDir = (root: string, ref: string): string => join(enrollmentsDir(), sha256(`${root}\0${ref}`).slice(0, 16));

export const enrollmentPolicyDir = (dir: string): string => join(dir, POLICY);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const messageOf = (cause: unknown): unknown => {
  if (cause === null || cause === undefined) throw new Error(`Warden caught ${String(cause)} while reading an enrollment, which carries no message`);
  return isRecord(cause) ? cause.message : undefined;
};

const relativePath = (path: unknown): boolean =>
  typeof path === "string" && path !== "" && !isAbsolute(path) && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

const isDataGlob = (glob: unknown): boolean => typeof glob === "string" && glob !== "" && !isAbsolute(glob);

const isAdapter = (id: unknown): boolean => typeof id === "string" && PROJECT_ID.test(id) && id !== "eslint";

const hasIdentity = (value: Record<string, unknown>): boolean =>
  typeof value.project === "string" && PROJECT_ID.test(value.project) &&
  typeof value.root === "string" && isAbsolute(value.root) &&
  typeof value.ref === "string" && value.ref.startsWith("refs/");

const hasFiles = (value: Record<string, unknown>): boolean =>
  Array.isArray(value.data) && value.data.every(isDataGlob) && Array.isArray(value.links) && value.links.every(relativePath);

const hasAdapters = (value: Record<string, unknown>): boolean =>
  value.reportAdapters === undefined || (Array.isArray(value.reportAdapters) &&
    new Set(value.reportAdapters).size === value.reportAdapters.length && value.reportAdapters.every(isAdapter));

const hasInitialBase = (value: Record<string, unknown>): boolean =>
  value.initialBase === undefined || (typeof value.initialBase === "string" && COMMIT.test(value.initialBase));

const isEnrollment = (value: unknown): value is Enrollment =>
  isRecord(value) && (value.keepLocal === undefined || typeof value.keepLocal === "boolean") && hasIdentity(value) && hasFiles(value) && hasAdapters(value) && hasInitialBase(value);

export const readEnrollment = (dir: string): Enrollment => {
  const file = join(dir, "enrollment.json");
  let value: unknown;
  try {
    value = JSON.parse(readSnapshot(fileText(file, "utf8")));
  } catch (cause) {
    throw new RecordError(file, "", `cannot be read: ${messageOf(cause)}. Next action: run warden enroll migrate again for this repository and ref`);
  }
  if (!isEnrollment(value)) {
    throw new RecordError(file, "", "needs a project ID, an absolute repository path, a full ref, data globs, relative links, optional unique report adapter IDs, and an optional full initialBase commit. Next action: run warden enroll migrate again for this repository and ref");
  }
  return value;
};

export function readEnrollments(): Map<string, EnrolledProject> {
  const dir = enrollmentsDir();
  const projects = new Map<string, EnrolledProject>();
  if (!readSnapshot(pathExists(dir))) return projects;
  for (const name of readSnapshot(directoryNames(dir)).sort()) {
    const enrolled = join(dir, name);
    if (!readSnapshot(pathExists(join(enrolled, "enrollment.json")))) continue;
    const enrollment = readEnrollment(enrolled);
    if (projects.has(enrollment.project)) {
      throw new RecordError(join(enrolled, "enrollment.json"), "/project", `project ${enrollment.project} is enrolled twice. Next action: delete one of the two enrollment folders under ${dir}`);
    }
    projects.set(enrollment.project, { ...enrollment, dir: enrolled });
  }
  return projects;
}

const filesUnder = (dir: string, prefix: string): string[] => {
  if (!readSnapshot(pathExists(join(dir, prefix)))) return [];
  return readSnapshot(directoryItems(join(dir, prefix), { recursive: true, withFileTypes: true })).flatMap((entry) => {
    const path = join(entry.parentPath, entry.name).slice(dir.length + 1);
    if (entry.isSymbolicLink()) throw new RecordError(join(dir, path), "", "is a symbolic link, which an enrollment cannot hold. Next action: replace it with the file it points to");
    return entry.isFile() ? [path] : [];
  });
};

const manifestOf = (dir: string): Manifest => {
  const files = [...filesUnder(dir, POLICY), ...filesUnder(dir, DATA)].sort();
  let baseline: unknown = {};
  const digests = files.map((file) => {
    const bytes = readSnapshot(fileBytes(join(dir, file)));
    if (file === BASELINE) baseline = JSON.parse(bytes.toString("utf8"));
    return [file, sha256(bytes)] as const;
  });
  return { enrollment: readEnrollment(dir), files: Object.fromEntries(digests), baseline };
};

export const enrollmentManifest = (dir: string): string => `${canonicalJson(manifestOf(dir))}\n`;

export function signEnrollment(dir: string, key: string): void {
  const text = enrollmentManifest(dir);
  const signature = signText(key, ENROLLMENT_NAMESPACE, text, "run warden enroll sign again");
  writeEnrollmentSignature(dir, text, signature);
}

export function writeEnrollmentSignature(dir: string, text: string, signature: string): void {
  writeAtomic(join(dir, SIGNED), text);
  writeAtomic(join(dir, `${SIGNED}.sig`), signature);
}

const signedText = (file: string): string | undefined => (readSnapshot(pathExists(file)) ? readSnapshot(fileText(file, "utf8")) : undefined);

const isFileMap = (value: unknown): value is Record<string, string> =>
  isRecord(value) && !Array.isArray(value) && Object.values(value).every((digest) => typeof digest === "string");

const signedManifest = (dir: string, text: string): SignedManifest => {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || !isFileMap(value.files)) {
    throw new Error(`The signed manifest at ${join(dir, SIGNED)} must map policy files to digests. Next action: run warden enroll sign again`);
  }
  return { files: value.files, baseline: value.baseline, enrollment: value.enrollment };
};

const changedFiles = (dir: string, signed: SignedManifest, now: Manifest): EnrollmentTamper[] =>
  [...new Set([...Object.keys(signed.files), ...Object.keys(now.files)])].sort().flatMap((file) => {
    if (file === BASELINE) return [];
    const was = signed.files[file];
    const is = now.files[file];
    if (was === is) return [];
    const detail: EnrollmentTamper["detail"] = was === undefined ? "added" : is === undefined ? "removed" : "changed";
    return [{ file: join(dir, file), detail }];
  });

const loosened = (dir: string, signed: SignedManifest, now: Manifest): EnrollmentTamper[] => {
  const file = join(dir, BASELINE);
  const before = signed.baseline;
  if (!isBaseline(before) || !isBaseline(now.baseline)) return [{ file, detail: "changed" }];
  return Object.entries(now.baseline).flatMap(([guardrail, entries]) =>
    Object.entries(entries).some(([path, n]) => n > (before[guardrail]?.[path] ?? 0))
      ? [{ file, detail: "loosened", guardrail }]
      : []);
};

export function enrollmentTampering(dir: string, signers: string): EnrollmentTamper[] {
  const text = signedText(join(dir, SIGNED));
  const signature = signedText(join(dir, `${SIGNED}.sig`));
  if (text === undefined || signature === undefined) return [{ file: join(dir, SIGNED), detail: "unsigned" }];
  if (!signedBy(signers, ENROLLMENT_NAMESPACE, text, signature)) return [{ file: join(dir, `${SIGNED}.sig`), detail: "untrusted-signature" }];
  const signed = signedManifest(dir, text);
  const now = manifestOf(dir);
  const found: EnrollmentTamper[] = [];
  if (canonicalJson(signed.enrollment) !== canonicalJson(now.enrollment)) found.push({ file: join(dir, "enrollment.json"), detail: "changed" });
  return [...found, ...changedFiles(dir, signed, now), ...loosened(dir, signed, now)];
}

export const baselineGaps = (text: string, file: string): number =>
  Object.values(parseBaseline(text, file)).reduce((sum, counts) => Object.values(counts).reduce((n, value) => n + value, sum), 0);
