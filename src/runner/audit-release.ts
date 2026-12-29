import { delimiter, dirname, join } from "node:path";
import { firstValueFrom } from "rxjs";
import { RELEASES } from "../compiler/emit.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { createTempDir, mkdir, rename, rm } from "../io/sinks/files.js";
import { commandReply } from "../io/sources/command-reply.js";
import { pathExists } from "../io/sources/paths.js";
import { gitEnv } from "./enrollment-checkout.js";
import { type EnrolledProject, POLICY } from "./enrollment-record.js";
import { wardenHome } from "./evidence.js";
import { optionalRecordText } from "./sources/record-files.js";
import { runningVersion } from "./sources/watch-targets.js";

const VERSION = /^\d+\.\d+\.\d+$/;

const INSTALL_FLAGS = ["--no-audit", "--no-fund", "--omit=dev", "--ignore-scripts"];

export const policyAction = ({ root, ref }: Pick<EnrolledProject, "root" | "ref">): string =>
  `run warden enroll compile ${root} --ref ${ref}, then have the owner review the policy and run warden enroll sign ${root} --ref ${ref} --key <their trust key> in a terminal`;

const lockedVersion = async (e: EnrolledProject): Promise<string | undefined> => {
  const file = join(e.dir, POLICY, "lock.json");
  const text = await firstValueFrom(optionalRecordText(file));
  if (text === undefined) return undefined;
  const lock: unknown = JSON.parse(text);
  const version = typeof lock === "object" && lock !== null && "warden" in lock ? lock.warden : undefined;
  if (typeof version === "string" && VERSION.test(version)) return version;
  throw new Error(`${file} names no Warden release. Next action: ${policyAction(e)}`);
};

const programIn = (dir: string): string => join(dir, "node_modules", "warden", "bin", "warden.js");

const isInstalled = (dir: string): boolean => readSnapshot(pathExists(programIn(dir)));

const npmEnv = (): NodeJS.ProcessEnv => {
  const env = gitEnv();
  delete env.GIT_ALLOW_PROTOCOL;
  return { ...env, PATH: [dirname(process.execPath), env.PATH ?? ""].join(delimiter) };
};

interface Install {
  version: string;
  releases: string;
  signal: AbortSignal | undefined;
}

const installInto = async (dir: string, { version, releases, signal }: Install): Promise<void> => {
  await firstValueFrom(commandReply("npm", ["install", ...INSTALL_FLAGS, "--prefix", dir, `${releases}#v${version}`], { cwd: dir, env: npmEnv(), maxBuffer: 64 * 1024 * 1024, signal }));
  const installed = await firstValueFrom(runningVersion(join(dir, "node_modules", "warden")));
  if (installed !== version || !isInstalled(dir)) throw new Error(`the package at tag v${version} is Warden ${String(installed)}`);
};

const installRelease = async (dir: string, install: Install): Promise<void> => {
  const releases = dirname(dir);
  await mkdir(releases, { recursive: true, mode: 0o700 });
  const staging = await firstValueFrom(createTempDir(join(releases, `.v${install.version}.`)));
  try {
    await installInto(staging, install);
    await rename(staging, dir);
  } catch (cause) {
    if (!isInstalled(dir)) throw cause;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
};

const reasonOf = (cause: unknown): string => {
  const text = cause instanceof Error ? cause.message : String(cause);
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("Command failed") && !line.startsWith("npm warn"));
  return (lines.find((line) => /fatal|ENOTFOUND|ETIMEDOUT/.test(line)) ?? lines[0] ?? text).slice(0, 300);
};

export interface ReleaseOptions {
  wardenRoot: string;
  releases?: string;
  signal?: AbortSignal;
}

export async function auditProgram(e: EnrolledProject, { wardenRoot, releases = RELEASES, signal }: ReleaseOptions): Promise<string> {
  const version = await lockedVersion(e);
  if (version === undefined || version === await firstValueFrom(runningVersion(wardenRoot))) return join(wardenRoot, "bin", "warden.js");
  const dir = join(wardenHome(), "releases", `v${version}`);
  if (isInstalled(dir)) return programIn(dir);
  try {
    await installRelease(dir, { version, releases, signal });
  } catch (cause) {
    if (signal?.aborted === true) throw cause;
    throw new Error(`Warden ${version} compiled this signed policy and could not be installed from ${releases}: ${reasonOf(cause)}. Next action: check this Mac's network and npm, and the daemon tries again. To move the policy to the installed release instead, ${policyAction(e)}`);
  }
  return programIn(dir);
}
