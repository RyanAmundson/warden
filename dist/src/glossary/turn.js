import { openFile } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { isFields } from "../records/load.js";
async function* newestLines(file) {
    const handle = await firstValueFrom(openFile(file, "r"));
    try {
        const stat = await handle.stat();
        if (!stat.isFile())
            throw new Error("Expected a transcript file.");
        let end = stat.size;
        let suffix = Buffer.alloc(0);
        while (end > 0) {
            const size = Math.min(end, 65536);
            const chunk = Buffer.alloc(size);
            end -= size;
            const { bytesRead } = await handle.read(chunk, 0, size, end);
            if (bytesRead !== size)
                throw new Error("The transcript changed during review.");
            const bytes = Buffer.concat([chunk, suffix]);
            let right = bytes.length;
            while (right > 0) {
                const left = bytes.lastIndexOf(10, right - 1);
                if (left < 0)
                    break;
                if (left + 1 < right)
                    yield bytes.toString("utf8", left + 1, right);
                right = left;
            }
            suffix = bytes.subarray(0, right);
        }
        if (suffix.length)
            yield suffix.toString("utf8");
    }
    finally {
        await handle.close();
    }
}
function textBlocks(content) {
    if (typeof content === "string")
        return content;
    if (!Array.isArray(content))
        return "";
    return content.filter(isFields).filter((b) => (b.type === "text" || b.type === "Text") && typeof b.text === "string").map((b) => b.text).join("\n");
}
function message(row, reply, harness) {
    if (harness === "claude") {
        if (row.sessionId !== reply.session || row.isMeta || row.isSidechain || !isFields(row.message))
            return;
        if (row.type !== "assistant" && row.type !== "user")
            return;
        return { role: row.type, text: textBlocks(row.message.content), id: row.uuid };
    }
    const p = row.payload;
    if (row.type !== "event_msg" || !isFields(p))
        return;
    if (p.type === "task_started")
        return { role: "boundary", text: "" };
    if (p.turn_id !== reply.turn || p.type !== "item_completed" || !isFields(p.item))
        return;
    const item = p.item;
    if (item.type !== "UserMessage" && item.type !== "AgentMessage")
        return;
    return { role: item.type === "UserMessage" ? "user" : "assistant", text: textBlocks(item.content), id: item.id };
}
export async function readReply(input, harness) {
    const e = JSON.parse(input);
    if (!isFields(e) || e.hook_event_name !== "Stop" || typeof e.session_id !== "string" || typeof e.last_assistant_message !== "string") {
        throw new Error("Expected a Stop event with a session ID and final assistant text.");
    }
    const final = e.last_assistant_message;
    const reply = { session: e.session_id, turn: typeof e.turn_id === "string" ? e.turn_id : "", messages: [final], prompt: "" };
    try {
        if (typeof e.transcript_path !== "string" || !e.transcript_path)
            throw new Error("No transcript path.");
        const messages = [];
        for await (const line of newestLines(e.transcript_path)) {
            const row = JSON.parse(line);
            const m = isFields(row) ? message(row, reply, harness) : undefined;
            if (m?.role === "boundary")
                break;
            if (!m?.text)
                continue;
            if (m.role === "user") {
                if (messages.length && messages[0] !== final)
                    break;
                reply.prompt = m.text;
                reply.messages = messages.length ? messages.reverse() : [final];
                if (!reply.turn && typeof m.id === "string")
                    reply.turn = m.id;
                return reply;
            }
            messages.push(m.text);
        }
        throw new Error("Could not match the current exchange in the transcript.");
    }
    catch (error) {
        reply.contextIssue = String(error);
        return reply;
    }
}
