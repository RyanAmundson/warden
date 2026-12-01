import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentPlist, installAgent, uninstallAgent } from "./launch-agent.js";
const menuBarAgent = { label: "warden.menubar", command: "warden menubar" };
export function installMenuBar(wardenRoot, port) {
    const script = readFileSync(join(wardenRoot, "menubar", "menubar.js"), "utf8");
    const text = agentPlist(menuBarAgent.label, ["/usr/bin/osascript", "-l", "JavaScript", "-e", script, String(port)]);
    return installAgent(menuBarAgent, text, "click the shield in the menu bar to open the dashboard");
}
export const uninstallMenuBar = () => uninstallAgent(menuBarAgent);
