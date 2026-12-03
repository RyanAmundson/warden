import { openFile } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { isFields } from "../records/load.js";

export type Harness = "claude" | "codex";
interface Reply {
  session: string;
  turn: string;
  messages: string[];
  prompt: string;
  contextIssue?: string;
}

function* completeLines(bytes: Buffer) {
  let right = bytes.length;
  while (right > 0) {
    const left = bytes.lastIndexOf(10, right - 1);
    if (left < 0) break;
    if (left + 1 < right) yield bytes.toString("utf8", left + 1, right);
    right = left;
  }
  return bytes.subarray(0, right);
}

async function* newestLines(file: string) {
  const handle = await firstValueFrom(openFile(file, "r"));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error("Expected a transcript file.");
    let end = stat.size;
    let suffix: Buffer = Buffer.alloc(0);
    while (end > 0) {
      const size = Math.min(end, 65536);
      const chunk = Buffer.alloc(size);
      end -= size;
      const { bytesRead } = await handle.read(chunk, 0, size, end);
      if (bytesRead !== size) throw new Error("The transcript changed during review.");
      const bytes = Buffer.concat([chunk, suffix]);
      suffix = yield* completeLines(bytes);
    }
    if (suffix.length) yield suffix.toString("utf8");
  } finally {
    await handle.close();
  }
}

function textBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(isFields).filter((b) => (b.type === "text" || b.type === "Text") && typeof b.text === "string").map((b) => b.text).join("\n");
}

function claudeMessage(row: Record<string, unknown>, reply: Reply) {
  if (row.sessionId !== reply.session || row.isMeta || row.isSidechain || !isFields(row.message)) return;
  if (row.type !== "assistant" && row.type !== "user") return;
  return { role: row.type, text: textBlocks(row.message.content), id: row.uuid };
}

function codexMessage(row: Record<string, unknown>, reply: Reply) {
  const p = row.payload;
  if (row.type !== "event_msg" || !isFields(p)) return;
  if (p.type === "task_started") return { role: "boundary", text: "" };
  if (p.turn_id !== reply.turn || p.type !== "item_completed" || !isFields(p.item)) return;
  const item = p.item;
  if (item.type !== "UserMessage" && item.type !== "AgentMessage") return;
  return { role: item.type === "UserMessage" ? "user" : "assistant", text: textBlocks(item.content), id: item.id };
}

const mismatchedFinal = (messages: string[], final: string): boolean => messages.length > 0 && messages[0] !== final;

function finishExchange(reply: Reply, message: { text: string; id?: unknown }, messages: string[], final: string): Reply {
  reply.prompt = message.text;
  reply.messages = messages.length ? messages.reverse() : [final];
  if (!reply.turn && typeof message.id === "string") reply.turn = message.id;
  return reply;
}

async function transcriptReply(path: string, reply: Reply, harness: Harness, final: string): Promise<Reply> {
  const parseMessage = harness === "claude" ? claudeMessage : codexMessage;
  const messages: string[] = [];
  for await (const line of newestLines(path)) {
    const row: unknown = JSON.parse(line);
    const m = isFields(row) ? parseMessage(row, reply) : undefined;
    if (m?.role === "boundary") break;
    if (!m?.text) continue;
    if (m.role === "user") {
      if (mismatchedFinal(messages, final)) break;
      return finishExchange(reply, m, messages, final);
    }
    messages.push(m.text);
  }
  throw new Error("Could not match the current exchange in the transcript.");
}

export async function readReply(input: string, harness: Harness): Promise<Reply> {
  const e: unknown = JSON.parse(input);
  if (!isFields(e) || e.hook_event_name !== "Stop" || typeof e.session_id !== "string" || typeof e.last_assistant_message !== "string") {
    throw new Error("Expected a Stop event with a session ID and final assistant text.");
  }
  const final = e.last_assistant_message;
  const reply: Reply = { session: e.session_id, turn: typeof e.turn_id === "string" ? e.turn_id : "", messages: [final], prompt: "" };
  try {
    if (typeof e.transcript_path !== "string" || !e.transcript_path) throw new Error("No transcript path.");
    return await transcriptReply(e.transcript_path, reply, harness, final);
  } catch (error) {
    reply.contextIssue = String(error);
    return reply;
  }
}
