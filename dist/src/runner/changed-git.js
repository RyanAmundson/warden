import { firstValueFrom } from "rxjs";
import { commandBytes, commandText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { commandReply } from "../io/sources/command-reply.js";
import { gitRecordScan } from "./sources/git-record-scan.js";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RecordError } from "../records/load.js";
const noGrafts = join(tmpdir(), `warden-no-grafts-${randomUUID()}`);
export const env = () => ({
    ...process.env,
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_GRAFT_FILE: noGrafts,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.commitGraph",
    GIT_CONFIG_VALUE_0: "false",
});
const isRecord = (value) => typeof value === "object" && value !== null;
const textOf = (value) => (typeof value === "string" ? value : "");
export const git = (root, args, input) => {
    try {
        return { ok: true, out: readSnapshot(commandText("git", args, { cwd: root, env: env(), encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] })), err: "" };
    }
    catch (cause) {
        if (cause === null || cause === undefined)
            throw new Error(`git ${args.join(" ")} failed with ${JSON.stringify(cause)} instead of an error`);
        if (!isRecord(cause) || typeof cause.status !== "number")
            throw cause;
        return { ok: false, out: textOf(cause.stdout), err: textOf(cause.stderr) };
    }
};
export const names = (text) => text.split("\0").filter((l) => l !== "");
export const commitOf = (root, ref) => {
    const result = git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
    return result.ok ? result.out.trim() : undefined;
};
export const hasCommit = (root, ref) => commitOf(root, ref) !== undefined;
const baseName = (base) => typeof base === "string" ? base : base.name;
export function resolveBaseCommit(root, name) {
    const local = commitOf(root, name);
    if (local === undefined)
        return undefined;
    const head = "refs/heads/";
    const ref = name === "HEAD" || name === "@" ? "" : git(root, ["rev-parse", "--symbolic-full-name", "--verify", "--end-of-options", name]).out.trim();
    if (!ref.startsWith(head))
        return { name, commit: local };
    const fromOrigin = git(root, ["show-ref", "--hash", "--verify", `refs/remotes/origin/${ref.slice(head.length)}`]);
    if (fromOrigin.ok)
        return { name, commit: fromOrigin.out.trim() };
    const upstream = git(root, ["for-each-ref", "--count=1", "--format=%(upstream)", ref]).out.trim();
    return { name, commit: upstream.startsWith("refs/remotes/") ? (commitOf(root, upstream) ?? local) : local };
}
export const comparisonCommit = (root, base) => typeof base === "string" ? (resolveBaseCommit(root, base)?.commit ?? base) : base.commit;
export const must = (root, args, input) => {
    const r = git(root, args, input);
    if (!r.ok)
        throw new Error(`git ${args.join(" ")} failed: ${r.err.trim()}`);
    return r.out;
};
const LIST_BYTES = 1 << 28;
export const fileList = (root, args) => readSnapshot(commandText("git", args, { cwd: root, env: env(), encoding: "utf8", maxBuffer: LIST_BYTES, stdio: ["ignore", "pipe", "pipe"] })).split("\0").filter((file) => file !== "");
export const mergeBase = (root, comparison) => {
    const r = git(root, ["merge-base", comparisonCommit(root, comparison), "HEAD"]);
    return checkedMergeBase(root, comparison, r);
};
export async function mergeBaseForScan(root, comparison, head) {
    const args = ["merge-base", comparisonCommit(root, comparison), head ?? "HEAD"];
    const result = await firstValueFrom(commandReply("git", args, { cwd: root, env: env() }, "")).then(({ stdout }) => ({ ok: true, out: stdout }), (cause) => {
        if (!isRecord(cause) || typeof cause.code !== "number")
            throw cause;
        return { ok: false, out: textOf(cause.stdout) };
    });
    return checkedMergeBase(root, comparison, result);
}
function checkedMergeBase(root, comparison, r) {
    const base = baseName(comparison);
    if (r.ok)
        return r.out.trim();
    if (git(root, ["rev-parse", "--is-shallow-repository"]).out.trim() === "true") {
        throw new RecordError("", "/base", `${base} and HEAD have no merge base in this shallow clone. Next action: run git fetch --unshallow, then run warden check --base ${base} again.`);
    }
    throw new RecordError("", "/base", `${base} and HEAD share no history. Next action: run warden check --base <the branch this work merges into>.`);
}
export function historyOf(root, path) {
    const commits = names(must(root, ["log", "-z", "--full-history", "--format=%H", "HEAD", "--", path]));
    if (commits.length === 0)
        return [];
    const out = readSnapshot(commandBytes("git", ["cat-file", "--batch"], { cwd: root, env: env(), input: commits.map((sha) => `${sha}:./${path}\n`).join(""), maxBuffer: 1 << 30, stdio: ["pipe", "pipe", "pipe"] }));
    const texts = [];
    for (let at = 0; at < out.length;) {
        const end = out.indexOf(10, at);
        const header = out.subarray(at, end).toString("utf8");
        at = end + 1;
        if (header.endsWith(" missing"))
            continue;
        const size = Number(header.slice(header.lastIndexOf(" ") + 1));
        texts.push(out.subarray(at, at + size).toString("utf8"));
        at += size + 1;
    }
    return texts;
}
export const gitRecords = (scan) => firstValueFrom(gitRecordScan({ ...scan, environment: env() }));
export async function gitLines(root, args, input) {
    const lines = [];
    const error = await gitRecords({ root, args, delimiter: "\n", receive: (line) => lines.push(line), input });
    if (error !== undefined)
        throw new Error(`git ${args[0]} failed: ${error}`);
    return lines;
}
export const WORKTREE_FILES = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
const worktreePresent = (root) => firstValueFrom(commandReply("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, env: env() })).then(() => true, (cause) => {
    if (isRecord(cause) && typeof cause.code === "number")
        return false;
    throw cause;
});
export function lazyWorktreeFiles(root) {
    let result;
    return () => result ??= (async () => {
        if (!await worktreePresent(root))
            return [];
        const files = [];
        const failure = await gitRecords({ root, args: WORKTREE_FILES, delimiter: "\0", receive: (file) => files.push(file) });
        if (failure !== undefined)
            throw new Error(`git ls-files failed: ${failure}`);
        return files;
    })();
}
