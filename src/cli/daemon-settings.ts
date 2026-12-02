import { execFile } from "node:child_process";
import type { IncomingMessage } from "node:http";
import { promisify } from "node:util";
import { type Daemon } from "../runner/daemon-runtime.js";
import { isProjectName } from "../runner/watch-settings.js";
import { HttpError } from "./daemon-http.js";
import { projectCheckout, projectPolicyRoot, projectsOf, signingEntry } from "./daemon-projects.js";
import { signReviewedEnrollment } from "./enrollment-signing.js";
import { finishPackActivation, stagePackActivation } from "./pack-activation.js";
import { PackSettingsError, savePackSettings, settingsBody } from "./pack-settings.js";

export interface Settings {
  daemon: Daemon;
  wardenRoot: string;
  url: URL;
}

const runFileDialog = promisify(execFile);
let folderDialogOpen = false;

const stderrOf = (cause: unknown): string => (typeof cause === "object" && cause !== null && "stderr" in cause ? String(cause.stderr ?? "") : "");

async function chooseProjectFolder(): Promise<string | undefined> {
  if (process.platform !== "darwin") throw new HttpError(501, "The native folder picker requires the macOS Warden daemon.", "run warden init in the project to register it");
  if (folderDialogOpen) throw new HttpError(409, "A project folder picker is already open.", "finish choosing a project folder");
  folderDialogOpen = true;
  try {
    const { stdout } = await runFileDialog("/usr/bin/osascript", ["-e", 'POSIX path of (choose folder with prompt "Choose a project for Warden to watch")'], { timeout: 300_000 });
    return stdout.replace(/\r?\n$/, "");
  } catch (cause) {
    if (/-128\)\s*$/.test(stderrOf(cause))) return undefined;
    throw new HttpError(503, "Warden could not open the project folder picker.", "open the dashboard on the Mac running Warden and try again");
  } finally {
    folderDialogOpen = false;
  }
}

export const changeProjectPacks = async ({ daemon, wardenRoot, url }: Settings, request: IncomingMessage): Promise<unknown> => {
  const { revision, changes } = await settingsBody(request);
  const entry = projectsOf(daemon).find((project) => project.project === url.searchParams.get("project"));
  if (!entry) throw new PackSettingsError(404, "Select a watched project.");
  if (entry.auditOnly) {
    if (url.searchParams.has("root")) throw new PackSettingsError(409, "Published audits use a signed policy.");
    return stagePackActivation(entry.auditOnly, wardenRoot, revision, changes);
  }
  const root = await (url.searchParams.has("root") ? projectCheckout(daemon, entry, url) : projectPolicyRoot(daemon, entry));
  return savePackSettings(root, entry.project, wardenRoot, { revision, input: changes });
};

const chosenWatch = async (daemon: Daemon, body: Record<string, unknown>): Promise<unknown> => {
  if (body.choose === true && Object.keys(body).length === 1) {
    const root = await chooseProjectFolder();
    return root === undefined ? { cancelled: true } : { project: await daemon.addWatch(root) };
  }
  if (typeof body.root === "string" && Object.keys(body).length === 1) return { project: await daemon.addWatch(body.root.trim()) };
  return undefined;
};

const watchTarget = (body: Record<string, unknown>): { project: string; watching: boolean } => {
  const { project, watching } = body;
  if (!isProjectName(project) || typeof watching !== "boolean" || Object.keys(body).length !== 2) {
    throw new HttpError(400, "Choose a project folder or specify a project and watch status.", "open Configuration in the dashboard");
  }
  return { project, watching };
};

const isUnknownProject = (daemon: Daemon, project: string): boolean => {
  const { added, paused } = daemon.watchSettings;
  return !paused.includes(project) && !added.some((entry) => entry.project === project) && !projectsOf(daemon).some((entry) => entry.project === project);
};

export const changeWatch = async ({ daemon }: Settings, request: IncomingMessage): Promise<unknown> => {
  const body = await settingsBody(request);
  const chosen = await chosenWatch(daemon, body);
  if (chosen !== undefined) return chosen;
  const { project, watching } = watchTarget(body);
  if (isUnknownProject(daemon, project)) throw new HttpError(404, `Warden has no project named ${project}.`, "reload Configuration and try again");
  await daemon.setWatch(project, watching);
  return { project };
};

export const signPolicy = async ({ daemon, wardenRoot, url }: Settings, request: IncomingMessage): Promise<unknown> => {
  const body = await settingsBody(request);
  if (Object.keys(body).length !== 1 || typeof body.revision !== "string") {
    throw new PackSettingsError(400, "Send the reviewed policy revision.");
  }
  return signReviewedEnrollment(signingEntry(daemon, url), wardenRoot, body.revision);
};

export const applyPackChange = async ({ daemon, wardenRoot, url }: Settings, request: IncomingMessage): Promise<unknown> => {
  const { revision, discard } = await settingsBody(request);
  if (typeof revision !== "string" || (discard !== undefined && discard !== true)) {
    throw new PackSettingsError(400, "Send the reviewed pack revision.");
  }
  const entry = signingEntry(daemon, url);
  return finishPackActivation(entry, wardenRoot, { revision, discard: discard === true }, (action) => daemon.withEnrollmentAudit(entry.project, action));
};
