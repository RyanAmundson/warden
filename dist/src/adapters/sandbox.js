import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { Socket } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { RecordError, findWardenRoot } from "../records/load.js";
const CHILD = fileURLToPath(new URL(`./sandbox-child${extname(fileURLToPath(import.meta.url))}`, import.meta.url));
const STDERR_LINES = 20;
const GUARD = 'process.stdin.on("end", () => { try { process.kill(Number(process.argv[1]), "SIGKILL"); } catch {} process.exit(0); }); process.stdin.resume();';
const boxes = new Map();
const hops = (path) => {
    const seen = [path];
    for (let at = path; lstatSync(at).isSymbolicLink();) {
        at = resolve(dirname(at), readlinkSync(at));
        seen.push(at);
    }
    return [...seen, realpathSync(path)];
};
const TOOLS = ["eslint", "typescript-eslint", "typescript", "marked"];
const installDirs = () => {
    const root = findWardenRoot();
    const require = createRequire(import.meta.url);
    const modules = join(root, "node_modules");
    const toolDirs = TOOLS.map((name) => dirname(dirname(require.resolve(`${name}/package.json`))));
    return [root, ...(existsSync(modules) ? [modules] : []), ...toolDirs].flatMap(hops);
};
const idle = (b, quiet) => {
    for (const handle of [b.proc, b.proc.stdin, b.replies, b.proc.stderr]) {
        if (quiet)
            handle.unref();
        else
            handle.ref();
    }
};
const stop = (b) => {
    if (boxes.get(b.packDir) === b)
        boxes.delete(b.packDir);
    b.exited = true;
    b.guard.kill("SIGKILL");
    b.proc.kill("SIGKILL");
};
process.on("exit", () => {
    for (const b of boxes.values())
        stop(b);
});
const isPiped = (proc) => proc.stdin instanceof Socket && proc.stderr instanceof Socket;
const start = (packDir) => {
    const dirs = new Set([...installDirs(), ...hops(packDir)]);
    const child = spawn(process.execPath, ["--permission", "--no-experimental-sqlite", ...[...dirs].map((d) => `--allow-fs-read=${d}`), CHILD], { stdio: ["pipe", "ignore", "pipe", "pipe"], env: {} });
    const replies = child.stdio[3];
    if (!isPiped(child) || !(replies instanceof Socket)) {
        child.kill("SIGKILL");
        throw new Error("Warden could not open the sandbox reply pipe");
    }
    const proc = child;
    const guard = spawn(process.execPath, ["-e", GUARD, String(proc.pid)], { stdio: ["pipe", "ignore", "ignore"], env: {} });
    guard.unref();
    if (guard.stdin instanceof Socket)
        guard.stdin.unref();
    guard.stdin.on("error", () => undefined);
    const b = { proc, replies, guard, packDir, stderr: [], exited: false, queue: Promise.resolve() };
    createInterface({ input: replies }).on("line", (line) => b.onReply?.(line)).on("close", () => {
        if (!b.exited)
            stop(b);
    });
    createInterface({ input: proc.stderr }).on("line", (line) => {
        b.stderr.push(line);
        if (b.stderr.length > STDERR_LINES)
            b.stderr.shift();
    });
    proc.stdin.on("error", () => undefined);
    proc.on("close", () => {
        if (boxes.get(packDir) === b)
            boxes.delete(packDir);
        b.exited = true;
        guard.kill("SIGKILL");
        b.onExit?.();
    });
    boxes.set(packDir, b);
    idle(b, true);
    return b;
};
const boxFor = (packDir) => boxes.get(packDir) ?? start(packDir);
const crashed = (entry, detail) => new RecordError(entry.packFile, entry.pointer, `Guardrail ${entry.guardrail}: ${entry.implementation} in ${entry.file} stopped Warden's sandbox: ${oneLine(detail)}. Next action: fix ${entry.name} in ${entry.file}, then run warden compile.`);
const oneLine = (text) => text.trim().replace(/\s*\n\s*/g, " ").replace(/\.$/, "");
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isFailure = (value) => isRecord(value) && typeof value.file === "string" && typeof value.pointer === "string" && typeof value.message === "string";
const isReply = (reply) => "read" in reply ? typeof reply.read === "string"
    : "load" in reply ? typeof reply.load === "string"
        : "crash" in reply ? typeof reply.crash === "string"
            : "failure" in reply ? isFailure(reply.failure)
                : "done" in reply;
const replyTo = (text) => {
    const reply = JSON.parse(text);
    if (reply === null || typeof reply !== "object" || Object.keys(reply).length !== 1)
        return undefined;
    return isReply(reply) ? reply : undefined;
};
const decodeReply = (line, tag) => {
    const prefix = `${tag} `;
    if (!line.startsWith(prefix))
        return undefined;
    try {
        return replyTo(line.slice(prefix.length));
    }
    catch {
        return undefined;
    }
};
const messageOf = (cause) => (isRecord(cause) ? cause.message : undefined);
const textOf = (read, file) => {
    try {
        return { text: read(file) };
    }
    catch (cause) {
        return { error: messageOf(cause) };
    }
};
const valueOf = (load, file) => {
    try {
        if (load === undefined)
            throw new Error("this adapter loads no modules");
        return { value: load(file) };
    }
    catch (cause) {
        return { error: messageOf(cause) };
    }
};
const settle = (line, run, s) => {
    const reply = decodeReply(line, run.tag);
    if (reply === undefined) {
        s.finish();
        stop(run.box);
        s.reject(crashed(run.blamed, "it sent an invalid reply for the active request"));
    }
    else if ("read" in reply)
        run.box.proc.stdin.write(`${JSON.stringify(textOf(run.read, reply.read))}\n`);
    else if ("load" in reply)
        run.box.proc.stdin.write(`${JSON.stringify(valueOf(run.load, reply.load))}\n`);
    else {
        s.finish();
        if ("failure" in reply)
            s.reject(new RecordError(reply.failure.file, reply.failure.pointer, reply.failure.message));
        else if ("crash" in reply)
            s.reject(crashed(run.blamed, reply.crash));
        else
            s.resolve(reply.done);
    }
};
const ask = (run) => new Promise((resolve, reject) => {
    const b = run.box;
    run.signal?.throwIfAborted();
    if (b.exited) {
        reject(crashed(run.blamed, b.stderr.at(-1) ?? "it exited"));
        return;
    }
    const finish = () => {
        b.onReply = undefined;
        b.onExit = undefined;
        run.signal?.removeEventListener("abort", abort);
        idle(b, true);
    };
    const abort = () => {
        finish();
        stop(b);
        reject(run.signal?.reason);
    };
    run.signal?.addEventListener("abort", abort, { once: true });
    b.onExit = () => {
        finish();
        reject(crashed(run.blamed, b.stderr.at(-1) ?? "it exited"));
    };
    run.tag = randomUUID();
    b.onReply = (line) => settle(line, run, { finish, resolve, reject });
    idle(b, false);
    b.proc.stdin.write(`${JSON.stringify({ tag: run.tag, job: run.job })}\n`);
});
export function inSandbox(blamed, job, read, call = {}) {
    const run = { box: boxFor(realpathSync(blamed.packDir)), blamed, job, read, signal: call.signal, load: call.load, tag: "" };
    const next = run.box.queue.then(() => ask(run), () => ask(run));
    run.box.queue = next.catch(() => undefined);
    return next;
}
