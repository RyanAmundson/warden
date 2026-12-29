import { linkSync, mkdirSync, rmSync, temporaryDirectory, writeFileSync } from "../io/sinks/files.js";
import { processResult, processText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { directoryNames, pathExists } from "../io/sources/paths.js";
import { fileText } from "../io/sources/file-contents.js";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wardenHome, writeAtomic } from "./evidence.js";

const TRUST_NAMESPACE = "warden-trust";

export const TRUST_SIGNERS = "trust_signers";

export const trustDir = (): string => join(wardenHome(), "daemon", "trust");

interface Trust {
  repo: string;
  commit: string;
  reason: string;
  at: string;
  signature: string;
}

interface TrustFile {
  file: string;
  text: string;
  record?: Trust;
}

const message = (t: Omit<Trust, "signature">): string => `${JSON.stringify({ repo: t.repo, commit: t.commit, reason: t.reason, at: t.at })}\n`;

export const keygen = (args: string[], input?: string): { status: number | null; stdout: string } => {
  const r = readSnapshot(processText("ssh-keygen", args, { input, encoding: "utf8", stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] }));
  if (r.error !== undefined) throw new Error(`ssh-keygen could not run, so trust signatures cannot be checked: ${r.error.message}. Next action: install OpenSSH so ssh-keygen is on PATH`);
  return { status: r.status, stdout: r.stdout };
};

const inTemp = <T>(run: (dir: string) => T): T => {
  const dir = readSnapshot(temporaryDirectory(join(tmpdir(), "warden-trust-")));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

export const signerLines = (signers: string): string[] =>
  readSnapshot(pathExists(signers)) ? readSnapshot(fileText(signers, "utf8")).split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#")) : [];

export function signedBy(signers: string, namespace: string, text: string, signature: string): boolean {
  return inTemp((dir) => {
    const sig = join(dir, "signed.sig");
    writeFileSync(sig, signature);
    const found = keygen(["-Y", "find-principals", "-s", sig, "-f", signers]);
    if (found.status !== 0) return false;
    return found.stdout.split("\n").filter((p) => p !== "").some((p) => keygen(["-Y", "verify", "-f", signers, "-I", p, "-n", namespace, "-s", sig], text).status === 0);
  });
}

export const signatureValid = (signers: string, t: Trust): boolean => signedBy(signers, TRUST_NAMESPACE, message(t), t.signature);

function signTexts(key: string, namespace: string, texts: string[], again: string): string[] {
  if (!texts.length) return [];
  return inTemp((dir) => {
    const files = texts.map((text, index) => {
      const file = join(dir, String(index));
      writeFileSync(file, text);
      return file;
    });
    const r = readSnapshot(processResult("ssh-keygen", ["-q", "-Y", "sign", "-f", key, "-n", namespace, ...files], { stdio: ["inherit", "ignore", "inherit"] }));
    if (r.error !== undefined || r.status !== 0) throw new Error(`ssh-keygen could not sign with ${key}${r.error === undefined ? "" : `: ${r.error.message}`}. Next action: ${again} in a terminal and enter the key's passphrase`);
    return files.map(file => readSnapshot(fileText(`${file}.sig`, "utf8")));
  });
}

function batchItem<T>(items: T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Missing item ${index + 1} from the signing batch. Next action: check the signing output and retry`);
  return item;
}

export const signText = (key: string, namespace: string, text: string, again: string): string =>
  batchItem(signTexts(key, namespace, [text], again), 0);

export function signTrustBatch(key: string, entries: Omit<Trust, "signature">[]): Trust[] {
  const signatures = signTexts(key, TRUST_NAMESPACE, entries.map(message), "run warden trust again");
  return entries.map((entry, index) => ({ ...entry, signature: batchItem(signatures, index) }));
}

export const signTrust = (key: string, t: Omit<Trust, "signature">): Trust => batchItem(signTrustBatch(key, [t]), 0);

const trustFile = (t: Pick<Trust, "repo" | "commit">): string => join(trustDir(), `${createHash("sha256").update(t.repo).digest("hex").slice(0, 12)}-${t.commit}.json`);

export const writeTrust = (t: Trust): string => {
  const file = trustFile(t);
  writeAtomic(file, `${JSON.stringify(t, null, 2)}\n`);
  return file;
};

export function writeTrustBatch(records: Trust[]): void {
  const dir = trustDir();
  mkdirSync(dir, { recursive: true });
  const staging = readSnapshot(temporaryDirectory(join(dir, ".batch-")));
  const targets = records.map(trustFile);
  try {
    const files = records.map((record, index) => {
      const file = join(staging, String(index));
      writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
      return file;
    });
    const existing = targets.find(file => readSnapshot(pathExists(file)));
    if (existing) throw new Error(`Trust record already exists at ${existing}. Next action: review the existing record and refresh the pending list`);
    files.forEach((file, index) => linkSync(file, batchItem(targets, index)));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

const isTrust = (v: unknown): v is Trust =>
  isRecord(v) && [v.repo, v.commit, v.reason, v.at, v.signature].every((f) => typeof f === "string");

export function readTrustFiles(): TrustFile[] {
  const dir = trustDir();
  if (!readSnapshot(pathExists(dir))) return [];
  return readSnapshot(directoryNames(dir))
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const file = join(dir, name);
      const text = readSnapshot(fileText(file, "utf8"));
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        value = undefined;
      }
      return isTrust(value) ? { file, text, record: value } : { file, text };
    });
}
