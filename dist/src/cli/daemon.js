import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { RecordError } from "../records/load.js";
import { HEARTBEAT_MS, readHeartbeat, startWatching } from "../runner/daemon.js";
import { wardenHome } from "../runner/evidence.js";
import { route } from "./daemon-api.js";
import { sendError, sendJson } from "./daemon-http.js";
import { applyPackChange, changeProjectPacks, changeWatch, signPolicy } from "./daemon-settings.js";
import { assetOf, sendAsset, sendFile, videoFile } from "./daemon-web.js";
import { agentPlist, installAgent, uninstallAgent } from "./launch-agent.js";
import { recoverPackInstallations } from "./pack-activation.js";
const LABEL = "warden.daemon";
const writes = {
    "/api/packs": changeProjectPacks,
    "/api/watch": changeWatch,
    "/api/pack-activation": applyPackChange,
    "/api/enrollment-signing": signPolicy,
};
const refuseHost = ({ req, res, bound }) => {
    const host = req.headers.host ?? "";
    if (host === `127.0.0.1:${bound}` || host === `localhost:${bound}`)
        return false;
    sendJson(res, 403, { error: `Host ${req.headers.host ?? "(none)"} is not this daemon`, next: `open http://127.0.0.1:${bound}/ directly` });
    return true;
};
const refuseMethod = ({ req, res }, write) => {
    if (req.method === "GET" || write !== undefined)
        return false;
    sendJson(res, 405, { error: `${req.method} is not supported`, next: "send a GET request" });
    return true;
};
const subscribe = ({ req, res, clients }) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(`retry: ${HEARTBEAT_MS}\n\n`);
    clients.add(res);
    req.on("close", () => clients.delete(res));
};
const sendVideo = ({ req, res, daemon, url }) => {
    videoFile(daemon, url)
        .then((video) => sendFile(req, res, video))
        .catch((cause) => sendError(res, cause));
};
const reply = ({ req, res, daemon, wardenRoot, url }, write) => {
    const result = write === undefined ? route(daemon, wardenRoot, url) : write({ daemon, wardenRoot, url }, req);
    result.then((body) => sendJson(res, 200, body), (cause) => sendError(res, cause));
};
const answer = (x) => {
    const write = x.req.method === "POST" ? writes[x.url.pathname] : undefined;
    if (refuseHost(x) || refuseMethod(x, write))
        return;
    const asset = assetOf(x.url.pathname);
    if (asset !== undefined) {
        sendAsset(x.res, x.wardenRoot, asset);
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
const listen = async (port) => {
    const server = createServer();
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
            server.off("error", reject);
            resolve();
        });
    });
    const address = server.address();
    if (address === null || typeof address === "string")
        throw new Error("The daemon server is not listening on a port.");
    return { server, port: address.port };
};
const startDaemon = async (server, { wardenRoot, bound, opts, send }) => {
    try {
        recoverPackInstallations();
        return startWatching({ wardenRoot, port: bound, ...opts, onDetection: (d) => send("tamper", d), onEvidence: (project) => send("evidence", { project }) });
    }
    catch (cause) {
        await new Promise((resolve) => server.close(() => resolve()));
        throw cause;
    }
};
export async function serve(wardenRoot, port, opts = {}) {
    const clients = new Set();
    const send = (event, data) => {
        for (const res of clients)
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const { server, port: bound } = await listen(port);
    const daemon = await startDaemon(server, { wardenRoot, bound, opts, send });
    const beat = setInterval(() => send("heartbeat", readHeartbeat() ?? null), opts.intervalMs ?? HEARTBEAT_MS);
    server.on("request", (req, res) => answer({ req, res, daemon, wardenRoot, url: new URL(req.url ?? "/", `http://127.0.0.1:${bound}`), bound, clients }));
    return {
        server,
        daemon,
        port: bound,
        close: async () => {
            clearInterval(beat);
            for (const res of clients)
                res.end();
            clients.clear();
            await daemon.stop();
            await new Promise((resolve) => server.close(() => resolve()));
        },
    };
}
const startupFailure = (cause, port) => {
    const problem = cause instanceof Error ? cause : new Error(String(cause));
    if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "EADDRINUSE") {
        return `port ${port} on 127.0.0.1 is in use, perhaps by another warden daemon. Next action: run warden daemon --port <a free port>`;
    }
    if (!problem.message.includes("Next action: ")) {
        return `the daemon could not start: ${problem.message}. Next action: fix what that names under ${wardenHome()}, then run warden daemon`;
    }
    return `the daemon could not start: ${cause instanceof RecordError ? `${cause.file} ` : ""}${problem.message}`;
};
export async function runDaemon(wardenRoot, port) {
    let served;
    try {
        served = await serve(wardenRoot, port);
    }
    catch (cause) {
        process.stderr.write(`${startupFailure(cause, port)}\n`);
        return 2;
    }
    const count = served.daemon.projects.size;
    process.stdout.write(`warden daemon listening on http://127.0.0.1:${served.port}, watching ${count} project${count === 1 ? "" : "s"}\n`);
    await new Promise((resolve) => {
        process.once("SIGTERM", resolve);
        process.once("SIGINT", resolve);
    });
    await served.close();
    return 0;
}
const daemonAgent = { label: LABEL, command: "warden daemon" };
const plist = (main, port) => {
    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", WARDEN_HOME: wardenHome(), ...(process.env.CLAUDE_CONFIG_DIR === undefined ? {} : { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }) };
    return agentPlist(LABEL, [process.execPath, main, "daemon", "--port", String(port)], { env, log: join(wardenHome(), "daemon", "daemon.log") });
};
export async function installDaemon(main, port) {
    await mkdir(join(wardenHome(), "daemon"), { recursive: true });
    return installAgent(daemonAgent, plist(main, port), `the daemon serves http://127.0.0.1:${port}`);
}
export const uninstallDaemon = () => uninstallAgent(daemonAgent);
