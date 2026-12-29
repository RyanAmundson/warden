import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { processText } from "../io/sources/process-output.js";
import { pathExists } from "../io/sources/paths.js";
import { wallTime } from "../runner/sources/clock.js";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { git } from "../runner/changed-git.js";
import { join } from "node:path";
import { commitOf, commonDir } from "../runner/changed.js";
import { TRUST_SIGNERS, keygen, signTrustBatch, signatureValid, signerLines, writeTrust, writeTrustBatch } from "../runner/trust.js";

const inAgent = (pub: string): boolean => {
  const blob = readSnapshot(fileText(pub, "utf8")).split(" ")[1];
  const listed = readSnapshot(processText("ssh-add", ["-L"], { encoding: "utf8" }));
  return (listed.stdout ?? "").split("\n").some((line) => line.split(" ")[1] === blob);
};

export function requireOwnerKey(key: string, signers: string, again: string): void {
  if (keygen(["-y", "-P", "", "-f", key]).status === 0) throw new Error(`${key} has no passphrase, so any process running as you could sign with it. Next action: run ssh-keygen -p -f ${key} to set one, then ${again}`);
  if (!readSnapshot(pathExists(`${key}.pub`))) throw new Error(`${key}.pub is missing, so Warden cannot check whether ssh-agent holds the key. Next action: run ssh-keygen -y -f ${key} > ${key}.pub, then ${again}`);
  if (inAgent(`${key}.pub`)) throw new Error(`${key} is loaded in ssh-agent, so any process running as you could sign with it without the passphrase. Next action: run ssh-add -d ${key}.pub, then ${again}`);
  if (signerLines(signers).length === 0) throw new Error(`${signers} lists no owner key, so nothing can be signed. Next action: make a passphrase-protected key with ssh-keygen -t ed25519 -f ~/.ssh/warden_owner, never add it to ssh-agent, and add a line "<you> <public key>" for it to ${signers}`);
}

interface TrustRequest {
  commit: string;
  key: string;
  reason: string;
}

export function runTrust(root: string, wardenRoot: string, request: TrustRequest): number {
  const { commit, key, reason } = request;
  const signers = join(wardenRoot, TRUST_SIGNERS);
  requireOwnerKey(key, signers, "run warden trust again");
  const full = commitOf(root, commit);
  if (full === undefined) throw new Error(`${commit} is not a commit in ${root}. Next action: pass the full id the daemon's alert names`);
  const [trust] = signed(key, signers, { repo: commonDir(root), commits: [full] }, reason);
  if (!trust) throw new Error("No signed record received. Next action: run warden trust again");
  process.stdout.write(`Trusted ${trust.commit} for ${trust.repo} in ${writeTrust(trust)}. The daemon clears its alert at its next scan.\n`);
  return 0;
}

interface Batch {
  repo: string;
  commits: string[];
}

function signed(key: string, signers: string, batch: Batch, reason: string) {
  const at = new Date(readSnapshot(wallTime())).toISOString();
  const records = signTrustBatch(key, batch.commits.map(commit => ({ repo: batch.repo, commit, reason, at })));
  if (!records.every(record => signatureValid(signers, record))) throw new Error(`${key} is not an owner key in ${signers}, so the daemon would not honor this trust. Next action: sign with the key that ${signers} lists`);
  return records;
}

export interface TrustOptions {
  commit?: string | undefined;
  key?: string;
  reason?: string;
  pending?: boolean;
  preview?: boolean;
}

async function pending(root: string): Promise<Batch> {
  const { openAlerts } = await import("../runner/daemon-alerts.js");
  const ids = (await openAlerts(root)).filter(a => a.detail === "unchecked-commit").map(a => a.file);
  return { repo: commonDir(root), commits: [...new Set(ids)].sort() };
}

function showBatch(root: string, batch: Batch): void {
  process.stdout.write(`Unchecked commits in ${JSON.stringify(batch.repo)} (${batch.commits.length})\n`);
  for (const id of batch.commits) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) throw new Error("Invalid commit ID in daemon alerts. Next action: inspect warden status");
    const result = git(root, ["show", "-s", "--format=%H %s", id, "--"]);
    if (!result.ok || !result.out.startsWith(id + " ")) throw new Error(`Cannot resolve ${id}. Next action: verify the commit in this checkout`);
    process.stdout.write(`${id}  ${JSON.stringify(result.out.slice(id.length + 1).trim())}\n`);
  }
}

async function confirmBatch(count: number, supplied?: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Owner confirmation requires a terminal. Next action: run warden trust --pending in a terminal");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const reason = (supplied ?? await prompt.question("Reason for trusting these commits: ")).trim();
    if (!reason) throw new Error("Approval cancelled. Next action: provide a reason");
    const expected = `APPROVE ${count}`;
    const answer = await prompt.question(`Reason: ${JSON.stringify(reason)}\nType ${expected} to trust every listed commit: `);
    if (answer !== expected) throw new Error("Approval cancelled. Next action: review the list before confirming");
    return reason;
  } finally {
    prompt.close();
  }
}

async function requireSameBatch(root: string, batch: Batch): Promise<void> {
  if (JSON.stringify(await pending(root)) !== JSON.stringify(batch)) {
    throw new Error("Pending commits changed. No approvals saved. Next action: rerun warden trust --pending and review the new list");
  }
}

async function trustPending(root: string, wardenRoot: string, options: TrustOptions): Promise<number> {
  const batch = await pending(root);
  if (!batch.commits.length) {
    process.stdout.write("No unchecked commits pending in this repository.\n");
    return 0;
  }
  showBatch(root, batch);
  if (options.preview) return 0;
  const key = options.key ?? join(homedir(), ".ssh", "warden_owner");
  const signers = join(wardenRoot, TRUST_SIGNERS);
  requireOwnerKey(key, signers, "run warden trust --pending again");
  const reason = await confirmBatch(batch.commits.length, options.reason);
  await requireSameBatch(root, batch);
  const records = signed(key, signers, batch, reason);
  await requireSameBatch(root, batch);
  writeTrustBatch(records);
  process.stdout.write(`Trusted ${records.length} commits. The daemon clears their alerts at its next scan.\n`);
  return 0;
}

export async function runTrustCommand(root: string, wardenRoot: string, options: TrustOptions): Promise<number> {
  const { commit, key, reason } = options;
  if (options.pending && commit === undefined) return trustPending(root, wardenRoot, options);
  if (options.pending || options.preview || !commit || !key || !reason?.trim()) {
    throw new Error("Next action: use warden trust <commit> --key <file> --reason <text> or warden trust --pending [--preview]");
  }
  return runTrust(root, wardenRoot, { commit, key, reason });
}
