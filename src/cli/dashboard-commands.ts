import type { Subscription } from "rxjs";
import { manualCheck } from "./sources/manual-check.js";
import { ensureEvidenceDirectory } from "../runner/sinks/evidence-directory.js";
import { Command } from "commander";
import { findWardenRoot } from "../records/load.js";
import { DEFAULT_PORT } from "../runner/daemon-state.js";
import { wardenHome } from "../runner/evidence.js";
import { installMenuBar, uninstallMenuBar } from "./menubar.js";
import { oneOf, root } from "./command-context.js";
import type { Screen, ViewModel, loadView } from "./view.js";

const portOf = (command: string, value: string, lowest: number): number => {
  const port = Number(value);
  if (!Number.isInteger(port) || port < lowest || port > 65535) throw new Error(`--port must be an integer from ${lowest} to 65535, not ${value}. Next action: run warden ${command} --port ${DEFAULT_PORT}`);
  return port;
};

function screenOf(options: { layers?: boolean; violations?: boolean; determinism?: boolean }): Screen {
  const screens = (["layers", "violations", "determinism"] as const).filter((name) => options[name] === true);
  if (screens.length > 1) throw new Error("--layers, --violations, and --determinism each open one screen. Next action: run warden with only one of them");
  return screens[0] ?? "runs";
}

function toViewModel(model: Awaited<ReturnType<typeof loadView>>): ViewModel {
  return { ...model, projects: model.projects.map(({ project, run }) => (run === undefined ? { project } : { project, run })) };
}

function serviceCommands(program: Command, entry: string): void {
  program.command("resources")
    .description("show current Resource Discipline findings from the local daemon")
    .option("--json", "include the measured processes and their owners")
    .option("--commands", "show the agent commands that command rules reported")
    .option("--port <n>", "local daemon port", String(DEFAULT_PORT))
    .action(async (options: { port: string; json?: boolean; commands?: boolean }) => {
      if (options.commands === true) {
        const { commandReport } = await import("./command-rules.js");
        process.stdout.write(await commandReport(options.json === true));
        return;
      }
      const { firstValueFrom } = await import("rxjs");
      const { readResources } = await import("./sources/resource-sample.js");
      const { resourceText } = await import("./resource-discipline.js");
      try {
        const report = await firstValueFrom(readResources(portOf("resources", options.port, 1)));
        process.stdout.write(options.json ? JSON.stringify(report) + "\n" : resourceText(report));
      } catch {
        process.stdout.write(options.json ? '{"status":"unavailable"}\n' : "Resource report unavailable. Check the daemon and port.\n");
      }
    });
  program
    .command("daemon [action]")
    .description("run the per-machine daemon that watches .warden projects and serves the local API; install or uninstall it as a launchd agent")
    .option("--port <n>", "the 127.0.0.1 port for the API", String(DEFAULT_PORT))
    .action(async (action: string | undefined, o: { port: string }) => {
      const port = portOf("daemon", o.port, 0);
      const chosen = action === undefined ? "run" : oneOf("daemon", "action", action, ["install", "uninstall"] as const);
      const { installDaemon, runDaemon, uninstallDaemon } = await import("./daemon.js");
      if (chosen === "install") process.exitCode = await installDaemon(entry, port);
      else if (chosen === "uninstall") process.exitCode = uninstallDaemon();
      else process.exitCode = await runDaemon(findWardenRoot(), port);
    });

  program
    .command("menubar <action>")
    .description("install or uninstall a macOS menu bar item that shows the open alert count and opens the dashboard in a window")
    .option("--port <n>", "the 127.0.0.1 port of the daemon", String(DEFAULT_PORT))
    .action((action: string, o: { port: string }) => {
      const port = portOf("menubar install", o.port, 1);
      const chosen = oneOf("menubar", "action", action, ["install", "uninstall"] as const);
      process.exitCode = chosen === "install" ? installMenuBar(findWardenRoot(), port) : uninstallMenuBar();
    });
}

export function dashboardCommands(program: Command, entry: string): void {
  serviceCommands(program, entry);
  program
    .option("--layers", "show the layers screen: every rule by strength, and the packs")
    .option("--violations", "show the violations screen: baselined and new violations for each pack and Guardrail")
    .option("--determinism", "show the determinism screen: each project's last-run failures split into deterministic, judgment, and prose")
    .action(async (options: { layers?: boolean; violations?: boolean; determinism?: boolean }, command: Command) => {
      const [word]: unknown[] = command.args;
      if (word !== undefined) throw new Error(`unknown command ${word}. Next action: run warden --help`);
      const project = root();
      const wardenRoot = findWardenRoot();
      const screen = screenOf(options);
      const view = await import("./view.js");
      const model = toViewModel(await view.loadView(project, wardenRoot));
      if (process.stdout.isTTY !== true || process.stdin.isTTY !== true) {
        const render = { runs: view.plainView, layers: view.plainLayers, violations: view.plainViolations, determinism: view.plainDeterminism }[screen];
        process.stdout.write(render(model, Number(process.env.COLUMNS) || 80));
        return;
      }
      const watchDir = await ensureEvidenceDirectory(wardenHome());
      let child: Subscription | undefined;
      const rerun = (): void => {
        if (child !== undefined && !child.closed) return;
        child = manualCheck(entry, model.base, project).subscribe({ error: (cause: unknown) => process.stderr.write(String(cause) + "\n") });
      };
      try {
        const { liveView } = await import("./view-live.js");
        process.exitCode = await liveView({ input: process.stdin, output: process.stdout, watchDir, file: `${model.project}.jsonl`, screen, rerun, load: async () => toViewModel(await view.loadView(project, wardenRoot)) });
      } finally {
        child?.unsubscribe();
      }
    });
}
