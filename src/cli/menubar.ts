import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { join } from "node:path";
import { type LaunchAgent, agentPlist, installAgent, uninstallAgent } from "./launch-agent.js";

const menuBarAgent: LaunchAgent = { label: "warden.menubar", command: "warden menubar" };

export function installMenuBar(wardenRoot: string, port: number): number {
  const script = readSnapshot(fileText(join(wardenRoot, "menubar", "menubar.js"), "utf8"));
  const text = agentPlist(menuBarAgent.label, ["/usr/bin/osascript", "-l", "JavaScript", "-e", script, String(port)]);
  return installAgent(menuBarAgent, text, "click the shield in the menu bar to open the dashboard");
}

export const uninstallMenuBar = (): number => uninstallAgent(menuBarAgent);
