import { rmSync, writeFileSync } from "../io/sinks/files.js";
import { processResult, processText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { directoryNames, pathExists, temporaryDirectory } from "../io/sources/paths.js";
import { fileText } from "../io/sources/file-contents.js";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wardenHome, writeAtomic } from "./evidence.js";
const TRUST_NAMESPACE = "warden-trust";
export const TRUST_SIGNERS = "trust_signers";
export const trustDir = () => join(wardenHome(), "daemon", "trust");
const message = (t) => `${JSON.stringify({ repo: t.repo, commit: t.commit, reason: t.reason, at: t.at })}\n`;
export const keygen = (args, input) => {
    const r = readSnapshot(processText("ssh-keygen", args, { input, encoding: "utf8", stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] }));
    if (r.error !== undefined)
        throw new Error(`ssh-keygen could not run, so trust signatures cannot be checked: ${r.error.message}. Next action: install OpenSSH so ssh-keygen is on PATH`);
    return { status: r.status, stdout: r.stdout };
};
const inTemp = (run) => {
    const dir = readSnapshot(temporaryDirectory(join(tmpdir(), "warden-trust-")));
    try {
        return run(dir);
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
};
export const signerLines = (signers) => readSnapshot(pathExists(signers)) ? readSnapshot(fileText(signers, "utf8")).split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#")) : [];
export function signedBy(signers, namespace, text, signature) {
    return inTemp((dir) => {
        const sig = join(dir, "signed.sig");
        writeFileSync(sig, signature);
        const found = keygen(["-Y", "find-principals", "-s", sig, "-f", signers]);
        if (found.status !== 0)
            return false;
        return found.stdout.split("\n").filter((p) => p !== "").some((p) => keygen(["-Y", "verify", "-f", signers, "-I", p, "-n", namespace, "-s", sig], text).status === 0);
    });
}
export const signatureValid = (signers, t) => signedBy(signers, TRUST_NAMESPACE, message(t), t.signature);
export function signText(key, namespace, text, again) {
    return inTemp((dir) => {
        const file = join(dir, "signed");
        writeFileSync(file, text);
        const r = readSnapshot(processResult("ssh-keygen", ["-q", "-Y", "sign", "-f", key, "-n", namespace, file], { stdio: ["inherit", "ignore", "inherit"] }));
        if (r.error !== undefined || r.status !== 0)
            throw new Error(`ssh-keygen could not sign with ${key}${r.error === undefined ? "" : `: ${r.error.message}`}. Next action: ${again} in a terminal and enter the key's passphrase`);
        return readSnapshot(fileText(`${file}.sig`, "utf8"));
    });
}
export const signTrust = (key, t) => ({ ...t, signature: signText(key, TRUST_NAMESPACE, message(t), "run warden trust again") });
const trustFile = (t) => join(trustDir(), `${createHash("sha256").update(t.repo).digest("hex").slice(0, 12)}-${t.commit}.json`);
export const writeTrust = (t) => {
    const file = trustFile(t);
    writeAtomic(file, `${JSON.stringify(t, null, 2)}\n`);
    return file;
};
const isRecord = (v) => typeof v === "object" && v !== null;
const isTrust = (v) => isRecord(v) && [v.repo, v.commit, v.reason, v.at, v.signature].every((f) => typeof f === "string");
export function readTrustFiles() {
    const dir = trustDir();
    if (!readSnapshot(pathExists(dir)))
        return [];
    return readSnapshot(directoryNames(dir))
        .filter((name) => name.endsWith(".json"))
        .map((name) => {
        const file = join(dir, name);
        const text = readSnapshot(fileText(file, "utf8"));
        let value;
        try {
            value = JSON.parse(text);
        }
        catch {
            value = undefined;
        }
        return isTrust(value) ? { file, text, record: value } : { file, text };
    });
}
