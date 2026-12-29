import { mkdirSync, rmSync, writeFileSync } from "../io/sinks/files.js";
import { processText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { pathExists } from "../io/sources/paths.js";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";

export interface LaunchAgent {
  label: string;
  command: string;
}

const plistFile = (label: string): string => join(homedir(), "Library/LaunchAgents", `${label}.plist`);

const xml = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const agentPlist = (label: string, args: string[], { env, log }: { env?: Record<string, string>; log?: string } = {}): string => [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  '<plist version="1.0">',
  "<dict>",
  `  <key>Label</key><string>${label}</string>`,
  "  <key>ProgramArguments</key>",
  "  <array>",
  ...args.map((a) => `    <string>${xml(a)}</string>`),
  "  </array>",
  ...(env === undefined ? [] : [
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...Object.entries(env).map(([k, v]) => `    <key>${k}</key><string>${xml(v)}</string>`),
    "  </dict>",
  ]),
  "  <key>RunAtLoad</key><true/>",
  "  <key>KeepAlive</key><true/>",
  ...(log === undefined ? [] : [
    `  <key>StandardOutPath</key><string>${xml(log)}</string>`,
    `  <key>StandardErrorPath</key><string>${xml(log)}</string>`,
  ]),
  "</dict>",
  "</plist>",
  "",
].join("\n");

const domain = (): string => `gui/${userInfo().uid}`;

const launchctl = (...args: string[]): { status: number | null; err: string } => {
  const r = readSnapshot(processText("launchctl", args, { encoding: "utf8" }));
  if (r.error !== undefined) throw r.error;
  return { status: r.status, err: r.stderr.trim() };
};

const loaded = (label: string): boolean => launchctl("print", `${domain()}/${label}`).status === 0;

const REPLACE_TRIES = 40;
const REPLACE_WAIT_MS = 250;

const pause = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const bootstrap = (file: string, tries: number): { status: number | null; err: string } => {
  const out = launchctl("bootstrap", domain(), file);
  if (out.status === 0 || tries <= 1) return out;
  pause(REPLACE_WAIT_MS);
  return bootstrap(file, tries - 1);
};

export function installAgent({ label, command }: LaunchAgent, text: string, result: string): number {
  const file = plistFile(label);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  const replaces = loaded(label);
  if (replaces) {
    const out = launchctl("bootout", `${domain()}/${label}`);
    if (out.status !== 0) {
      process.stderr.write(`launchctl bootout failed: ${out.err}. Next action: run launchctl bootout ${domain()}/${label}, then ${command} install\n`);
      return 2;
    }
  }
  const out = bootstrap(file, replaces ? REPLACE_TRIES : 1);
  if (out.status !== 0) {
    process.stderr.write(`launchctl bootstrap failed: ${out.err}. Next action: run launchctl bootstrap ${domain()} ${file} and fix the error it prints\n`);
    return 2;
  }
  process.stdout.write(`Installed ${file}; ${result}\n`);
  return 0;
}

export function uninstallAgent({ label, command }: LaunchAgent): number {
  if (loaded(label)) {
    const out = launchctl("bootout", `${domain()}/${label}`);
    if (out.status !== 0) {
      process.stderr.write(`launchctl bootout failed: ${out.err}. Next action: run launchctl bootout ${domain()}/${label}, then ${command} uninstall\n`);
      return 2;
    }
  }
  const file = plistFile(label);
  const had = readSnapshot(pathExists(file));
  rmSync(file, { force: true });
  process.stdout.write(had ? `Removed ${file}\n` : `${file} was not installed; nothing to remove\n`);
  return 0;
}
