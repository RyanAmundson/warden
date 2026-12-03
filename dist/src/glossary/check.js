import { fork } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { CHAT_GLOSSARY } from "../compiler/emit.js";
import { bansIn } from "../records/terms.js";
import { readLock, sha256 } from "../compiler/lock.js";
import { recordValidator } from "../records/guards.js";
import { isFields, readText } from "../records/load.js";
import { linkRecord, writeAtomic } from "../runner/evidence.js";
import { sessionDirectory, takeFeedback } from "./feedback.js";
import { authoredProse } from "./prose.js";
import { readReply } from "./turn.js";
async function glossary(root) {
    const text = await readText(join(root, CHAT_GLOSSARY));
    if (text === undefined)
        return;
    const lock = readLock(root);
    if (lock.generated[CHAT_GLOSSARY] !== sha256(text) || lock.sources[".warden/config.yaml"] !== sha256(await readFile(join(root, ".warden/config.yaml")))) {
        throw new Error("The compiled glossary or pack selection changed. Run warden compile.");
    }
    const policy = JSON.parse(text);
    const validTerm = recordValidator("term");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(lock.config.project))
        throw new Error("Invalid glossary project ID.");
    if (!isFields(policy) || !Array.isArray(policy.terms) || !policy.terms.every(term => validTerm(term)))
        throw new Error("Invalid compiled glossary. Run warden compile.");
    return { terms: policy.terms, project: lock.config.project };
}
async function launch(work) {
    const child = fork(new URL("./worker.js", import.meta.url), [], { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], execArgv: [] });
    try {
        await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.send(work, (error) => error ? reject(error) : resolve());
        });
    }
    finally {
        child.unref();
        child.channel?.unref();
    }
}
export async function checkReply(root, harness, event, feedback = false) {
    if (process.env.WARDEN_GLOSSARY_REVIEWER === "1")
        return;
    const policy = await glossary(root);
    if (!policy)
        return;
    if (feedback) {
        const hook = JSON.parse(event);
        if (!isFields(hook) || hook.hook_event_name !== "UserPromptSubmit" || typeof hook.session_id !== "string")
            throw new Error("Expected a UserPromptSubmit event with a session ID.");
        const notes = await takeFeedback(sessionDirectory(root, policy.project, harness, hook.session_id));
        if (notes.length)
            process.stdout.write(JSON.stringify({ hookSpecificOutput: {
                    hookEventName: "UserPromptSubmit", additionalContext: "Warden glossary advisories from previous replies:\n" + notes.join("\n"),
                } }) + "\n");
        return;
    }
    const reply = await readReply(event, harness);
    const prose = authoredProse(reply.messages, reply.prompt);
    if (!prose)
        return;
    const synonyms = policy.terms.flatMap(term => bansIn(prose, term).map(phrase => ({ phrase, term: term.id })));
    const dir = sessionDirectory(root, policy.project, harness, reply.session);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const key = sha256(JSON.stringify([root, harness, reply.session, reply.turn, prose, reply.prompt, policy.terms]));
    const path = join(dir, key + ".json");
    const receipt = { at: new Date().toISOString(), harness, session: reply.session, turn: reply.turn, ...(reply.contextIssue ? { contextIssue: reply.contextIssue } : {}), synonyms };
    try {
        linkRecord(path, { ...receipt, status: "pending" });
    }
    catch (error) {
        if (!(isFields(error) && error.code === "EEXIST"))
            throw error;
        const existing = JSON.parse(await readFile(path, "utf8"));
        if (isFields(existing) && (existing.status === "reviewed" || existing.status === "review-error" ||
            (existing.status === "pending" && typeof existing.at === "string" && Date.now() - Date.parse(existing.at) < 10 * 60_000)))
            return;
        writeAtomic(path, JSON.stringify({ ...receipt, status: "pending" }));
    }
    try {
        await launch({ input: { terms: policy.terms, prose, prompt: reply.prompt }, receipt, path });
    }
    catch (error) {
        writeAtomic(path, JSON.stringify({ ...receipt, status: "review-error", error: String(error) }));
        throw error;
    }
    const changes = synonyms.map(({ phrase, term }) => `Use ${term} for ${phrase}.`);
    process.stdout.write(JSON.stringify({ systemMessage: [...changes, `Glossary review: ${path}`].join(" ") }) + "\n");
}
