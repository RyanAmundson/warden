import { clockTicks } from "../runner/sources/clock.js";
import { requestServer } from "./sources/request-server.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { mkdir } from "../io/sinks/files.js";
import { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { RecordError } from "../records/load.js";
import { type Daemon } from "../runner/daemon-runtime.js";
import { HEARTBEAT_MS, readHeartbeat } from "../runner/daemon-state.js";
import { startWatching } from "../runner/daemon.js";
import { wardenHome } from "../runner/evidence.js";
import { resourceMonitor } from "./resource-discipline.js";
import { route } from "./daemon-api.js";
import { dashboardEvidence, projectsOf } from "./daemon-projects.js";
import { sendError, sendJson } from "./daemon-http.js";
import { type Settings, applyPackChange, changeProjectPacks, changeWatch, signPolicy } from "./daemon-settings.js";
import { assetOf, sendAsset, sendFile, splashFile, videoFile } from "./daemon-web.js";
import { type LaunchAgent, agentPlist, installAgent, uninstallAgent } from "./launch-agent.js";
import { recoverPackInstallations } from "./pack-activation.js";

const LABEL = "warden.daemon";

interface ServeOptions {
  intervalMs?: number;
  debounceMs?: number;
  enrolledAudits?: boolean;
}

export interface Served {
  server: Server;
  daemon: Daemon;
  port: number;
  close(): Promise<void>;
}

interface Exchange extends Settings {
  req: IncomingMessage;
  res: ServerResponse;
  bound: number;
  clients: Set<ServerResponse>;
  evidence: ReturnType<typeof dashboardEvidence>;
}

type Write = (x: Settings, request: IncomingMessage) => Promise<unknown>;

const writes: Record<string, Write> = {
  "/api/packs": changeProjectPacks,
  "/api/watch": changeWatch,
  "/api/pack-activation": applyPackChange,
  "/api/enrollment-signing": signPolicy,
};

const refuseHost = ({ req, res, bound }: Exchange): boolean => {
  const host = req.headers.host ?? "";
  if (host === `127.0.0.1:${bound}` || host === `localhost:${bound}`) return false;
  sendJson(res, 403, { error: `Host ${req.headers.host ?? "(none)"} is not this daemon`, next: `open http://127.0.0.1:${bound}/ directly` });
  return true;
};

const refuseMethod = ({ req, res }: Exchange, write: Write | undefined): boolean => {
  if (req.method === "GET" || write !== undefined) return false;
  sendJson(res, 405, { error: `${req.method} is not supported`, next: "send a GET request" });
  return true;
};

const subscribe = ({ req, res, clients }: Exchange): void => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.write(`retry: ${HEARTBEAT_MS}\n\n`);
  clients.add(res);
  req.on("close", () => clients.delete(res));
};

const sendVideo = ({ req, res, daemon, url }: Exchange): void => {
  videoFile(daemon, url)
    .then((video) => sendFile(req, res, video))
    .catch((cause: unknown) => sendError(res, cause));
};

const reply = ({ req, res, daemon, wardenRoot, url, evidence }: Exchange, write: Write | undefined): void => {
  const result = write === undefined ? route(daemon, wardenRoot, url, evidence) : write({ daemon, wardenRoot, url }, req);
  result.then(
    (body) => sendJson(res, 200, body),
    (cause: unknown) => sendError(res, cause),
  );
};

const answer = (x: Exchange): void => {
  const write = x.req.method === "POST" ? writes[x.url.pathname] : undefined;
  if (refuseHost(x) || refuseMethod(x, write)) return;
  const asset = assetOf(x.url.pathname);
  if (asset !== undefined) {
    sendAsset(x.res, x.wardenRoot, asset);
    return;
  }
  const media = splashFile(x.url.pathname, x.wardenRoot);
  if (media !== undefined) {
    sendFile(x.req, x.res, media).catch((cause: unknown) => sendError(x.res, cause));
    return;
  }
  if (x.url.pathname === "/api/events") {
    subscribe(x);
    return;
  }
  if (x.url.pathname === "/api/video") {
    sendVideo(x);
    return;
  }
  reply(x, write);
};

const listen = async (server: Server, port: number): Promise<number> => {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The daemon server is not listening on a port.");
  return address.port;
};

const closeServer = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

interface Start {
  wardenRoot: string;
  port: number;
  opts: ServeOptions;
  send: (event: string, data: unknown) => void;
  projectsChanged: (project: string) => void;
}

const startDaemon = async (server: Server, { wardenRoot, port, opts, send, projectsChanged }: Start): Promise<{ daemon: Daemon; bound: number }> => {
  const bound = await listen(server, port);
  recoverPackInstallations();
  const daemon = await startWatching({
    wardenRoot, port: bound, ...opts,
    onDetection: (d) => send("tamper", d),
    onEvidence: (project) => send("evidence", { project }),
    onAlerts: (project) => send("alerts", { project }),
    onProjects: projectsChanged,
  });
  return { daemon, bound };
};

export async function serve(wardenRoot: string, port: number, opts: ServeOptions = {}): Promise<Served> {
  const clients = new Set<ServerResponse>();
  const evidence = dashboardEvidence();
  const send = (event: string, data: unknown): void => {
    for (const res of clients) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  let running: Daemon | undefined;
  const projectsChanged = (project: string): void => {
    if (running) evidence.track(project, projectsOf(running).some((entry) => entry.project === project));
    send("projects", {});
  };
  const server: Server = readSnapshot(requestServer((req, res) => {
    void ready.then(({ daemon, bound }) => {
      if (res.destroyed) return;
      if (!server.listening) {
        res.setHeader("connection", "close");
        return sendJson(res, 503, { error: "The daemon is stopping.", next: "retry after the daemon restarts" });
      }
      answer({ req, res, daemon, wardenRoot, url: new URL(req.url ?? "/", `http://127.0.0.1:${bound}`), bound, clients, evidence });
    }, () => sendJson(res, 503, { error: "The daemon could not start.", next: "check the daemon log and retry" }));
  }));
  const ready = startDaemon(server, { wardenRoot, port, opts, send, projectsChanged });
  const { daemon, bound } = await ready.catch(async (cause: unknown) => {
    await closeServer(server);
    throw cause;
  });
  running = daemon;
  const resources = resourceMonitor(daemon, wardenRoot, () => projectsOf(daemon), (project) => send("alerts", { project }));
  resources.tick(0);
  for (const { project } of projectsOf(daemon)) evidence.track(project, true);
  const beat = clockTicks(opts.intervalMs ?? HEARTBEAT_MS).subscribe((tick) => {
    resources.tick((tick + 1) * (opts.intervalMs ?? HEARTBEAT_MS));
    void readHeartbeat().then((beat) => send("heartbeat", beat ?? null)).catch((cause: unknown) => process.stderr.write(`${String(cause)}\n`));
  });
  return {
    server,
    daemon,
    port: bound,
    close: async () => {
      const closed = closeServer(server);
      resources.close();
      beat.unsubscribe();
      for (const res of clients) res.end();
      clients.clear();
      await Promise.all([closed, daemon.stop()]);
    },
  };
}

const startupFailure = (cause: unknown, port: number): string => {
  const problem = cause instanceof Error ? cause : new Error(String(cause));
  if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "EADDRINUSE") {
    return `port ${port} on 127.0.0.1 is in use, perhaps by another warden daemon. Next action: run warden daemon --port <a free port>`;
  }
  if (!problem.message.includes("Next action: ")) {
    return `the daemon could not start: ${problem.message}. Next action: fix what that names under ${wardenHome()}, then run warden daemon`;
  }
  return `the daemon could not start: ${cause instanceof RecordError ? `${cause.file} ` : ""}${problem.message}`;
};

export async function runDaemon(wardenRoot: string, port: number): Promise<number> {
  let served: Served;
  try {
    served = await serve(wardenRoot, port);
  } catch (cause) {
    process.stderr.write(`${startupFailure(cause, port)}\n`);
    return 2;
  }
  const count = served.daemon.projects.size;
  process.stdout.write(`warden daemon listening on http://127.0.0.1:${served.port}, watching ${count} project${count === 1 ? "" : "s"}\n`);
  await new Promise<void>((resolve) => {
    process.once("SIGTERM", resolve);
    process.once("SIGINT", resolve);
  });
  await served.close();
  return 0;
}

const daemonAgent: LaunchAgent = { label: LABEL, command: "warden daemon" };

const plist = (main: string, port: number): string => {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", WARDEN_HOME: wardenHome(), ...(process.env.CLAUDE_CONFIG_DIR === undefined ? {} : { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }) };
  return agentPlist(LABEL, [process.execPath, main, "daemon", "--port", String(port)], { env, log: join(wardenHome(), "daemon", "daemon.log") });
};

export async function installDaemon(main: string, port: number): Promise<number> {
  await mkdir(join(wardenHome(), "daemon"), { recursive: true });
  return installAgent(daemonAgent, plist(main, port), `the daemon serves http://127.0.0.1:${port}`);
}

export const uninstallDaemon = (): number => uninstallAgent(daemonAgent);
