import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { findWardenRoot } from "../records/load.js";
import { DEFAULT_PORT } from "../runner/daemon-state.js";
import { wardenHome } from "../runner/evidence.js";
import { installDaemon, runDaemon, uninstallDaemon } from "./daemon.js";
import { installMenuBar, uninstallMenuBar } from "./menubar.js";
import { oneOf, root } from "./command-context.js";
import { loadView, plainDeterminism, plainLayers, plainView, plainViolations } from "./view.js";
import { liveView } from "./view-live.js";
const portOf = (command, value, lowest) => {
    const port = Number(value);
    if (!Number.isInteger(port) || port < lowest || port > 65535)
        throw new Error(`--port must be an integer from ${lowest} to 65535, not ${value}. Next action: run warden ${command} --port ${DEFAULT_PORT}`);
    return port;
};
function screenOf(options) {
    const screens = ["layers", "violations", "determinism"].filter((name) => options[name] === true);
    if (screens.length > 1)
        throw new Error("--layers, --violations, and --determinism each open one screen. Next action: run warden with only one of them");
    return screens[0] ?? "runs";
}
function plainScreen(model, screen, cols) {
    if (screen === "violations")
        return plainViolations(model, cols);
    if (screen === "layers")
        return plainLayers(model, cols);
    return screen === "determinism" ? plainDeterminism(model, cols) : plainView(model, cols);
}
function toViewModel(model) {
    return { ...model, projects: model.projects.map(({ project, run }) => (run === undefined ? { project } : { project, run })) };
}
function serviceCommands(program, entry) {
    program
        .command("daemon [action]")
        .description("run the per-machine daemon that watches .warden projects and serves the local API; install or uninstall it as a launchd agent")
        .option("--port <n>", "the 127.0.0.1 port for the API", String(DEFAULT_PORT))
        .action(async (action, o) => {
        const port = portOf("daemon", o.port, 0);
        const chosen = action === undefined ? "run" : oneOf("daemon", "action", action, ["install", "uninstall"]);
        if (chosen === "install")
            process.exitCode = await installDaemon(entry, port);
        else if (chosen === "uninstall")
            process.exitCode = uninstallDaemon();
        else
            process.exitCode = await runDaemon(findWardenRoot(), port);
    });
    program
        .command("menubar <action>")
        .description("install or uninstall a macOS menu bar item that shows the open alert count and opens the dashboard in a window")
        .option("--port <n>", "the 127.0.0.1 port of the daemon", String(DEFAULT_PORT))
        .action((action, o) => {
        const port = portOf("menubar install", o.port, 1);
        const chosen = oneOf("menubar", "action", action, ["install", "uninstall"]);
        process.exitCode = chosen === "install" ? installMenuBar(findWardenRoot(), port) : uninstallMenuBar();
    });
}
export function dashboardCommands(program, entry) {
    serviceCommands(program, entry);
    program
        .option("--layers", "show the layers screen: every rule by strength, and the packs")
        .option("--violations", "show the violations screen: baselined and new violations for each pack and Guardrail")
        .option("--determinism", "show the determinism screen: each project's last-run failures split into deterministic, judgment, and prose")
        .action(async (options, command) => {
        const [word] = command.args;
        if (word !== undefined)
            throw new Error(`unknown command ${word}. Next action: run warden --help`);
        const project = root();
        const wardenRoot = findWardenRoot();
        const screen = screenOf(options);
        const model = toViewModel(await loadView(project, wardenRoot));
        if (process.stdout.isTTY !== true || process.stdin.isTTY !== true) {
            process.stdout.write(plainScreen(model, screen, Number(process.env.COLUMNS) || 80));
            return;
        }
        const watchDir = join(wardenHome(), "evidence");
        mkdirSync(watchDir, { recursive: true });
        let child;
        const rerun = () => {
            if (child !== undefined && child.exitCode === null)
                return;
            child = spawn(process.execPath, [entry, "check", "--base", model.base, "--trigger", "manual"], { cwd: project, stdio: "ignore" });
        };
        try {
            process.exitCode = await liveView({ input: process.stdin, output: process.stdout, watchDir, file: `${model.project}.jsonl`, screen, rerun, load: async () => toViewModel(await loadView(project, wardenRoot)) });
        }
        finally {
            if (child !== undefined && child.exitCode === null)
                child.kill();
        }
    });
}
