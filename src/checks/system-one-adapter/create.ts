import { httpResponse } from "../../io/sources/http-response.js";
import * as constants from "node:constants";
import { openFile, readFileText, resolvePath } from "../../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { monotonicTime } from "../../runner/sources/clock.js";
import { snapshot as readSnapshot } from "../../io/bridges/snapshot.js";
import { type FileHandle } from "node:fs/promises";
import { join, posix } from "node:path";
import { canonicalJson, sha256 } from "../../compiler/lock.js";
import { RecordError } from "../../records/load.js";
import type { Guardrail } from "../../records/types.js";
import { linkRecord, wardenHome } from "../../runner/evidence.js";
import type { CreateSystemOneAdapter } from "./system-one-adapter.js";
import type { RunContext, RunResult } from "../../adapters/types.js";

const ENDPOINT = "https://api.typesafe.ai/v1/systemone";
const MAX_INPUTS = 8;
const MAX_BYTES = 16_384;
const TIMEOUT_ACTION = "Check TypeSafe System One availability and the Guardrail budget, then rerun the check.";

type Judgment = NonNullable<RunResult["judgment"]>;
interface Decision {
  probability: number;
  liveMs: number;
}
interface Options {
  model: string;
  question: string;
  inputs: string[];
  failBelow: number;
  passAt: number;
}
interface Input {
  file: string;
  text: string;
}
interface Query {
  g: Guardrail;
  ctx: RunContext;
  options: Options;
  body: string;
  input: string;
  cache: string;
  state: Input[];
  start: number;
}
interface Live {
  decision: Decision;
  source: Judgment["source"];
}

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

const probability = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

const relativePath = (path: unknown): path is string => typeof path === "string" &&
  !/[\\:\p{Cc}]/u.test(path) && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

const contextOf = (g: Guardrail): string => join(g.packDir ?? "", "pack.yaml");

const codeOf = (cause: unknown): unknown => (typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined);

const isModel = (value: unknown): value is string => typeof value === "string" && /^(?:jev|laya)-\d+\.\d+\.\d+$/.test(value);

const isQuestion = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

const isInputs = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.length <= MAX_INPUTS &&
  value.every(relativePath) && new Set(value).size === value.length;

const hasThresholds = (value: Fields): boolean => probability(value.failBelow) && probability(value.passAt) && value.failBelow < value.passAt;

const isOptions = (value: unknown): value is Options =>
  isFields(value) && isModel(value.model) && isQuestion(value.question) && isInputs(value.inputs) && hasThresholds(value);

const optionsOf = (g: Guardrail): Options => {
  const options: unknown = g.options;
  if (g.implementation !== "system-one:noul" || g.kind !== "model" || g.scope !== "project" ||
      g.runs.length !== 1 || g.runs[0] !== "boundary") {
    throw new RecordError(contextOf(g), `/guardrails/${g.id}`, "Use system-one:noul as a project-scoped model Guardrail that runs only at the boundary.");
  }
  if (!isOptions(options)) {
    throw new RecordError(contextOf(g), `/guardrails/${g.id}/options`,
      "Supply an exact model version, a compliance question, distinct project-relative inputs, and thresholds 0 ≤ failBelow < passAt ≤ 1.");
  }
  return options;
};

const inputError = (path: string): Error => new RecordError(path, "", "The System One input must be a regular UTF-8 file at the declared path within the checkout and fit the 16 KiB request limit.");

const readAll = async (descriptor: FileHandle, buffer: Buffer): Promise<number> => {
  let size = 0;
  while (size < buffer.length) {
    const { bytesRead } = await descriptor.read(buffer, size, buffer.length - size, null);
    if (bytesRead === 0) break;
    size += bytesRead;
  }
  return size;
};

async function inputsOf(root: string, paths: string[], inventory: string[]): Promise<Input[]> {
  const actualRoot = await firstValueFrom(resolvePath(root));
  const available = new Set(inventory);
  let remaining = MAX_BYTES;
  const inputs: Input[] = [];
  for (const file of [...paths].sort()) {
    const path = join(actualRoot, ...file.split(posix.sep));
    if (!available.has(file) || await firstValueFrom(resolvePath(path)) !== path) throw inputError(file);
    const descriptor = await firstValueFrom(openFile(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
    try {
      if (!(await descriptor.stat()).isFile()) throw inputError(file);
      const buffer = Buffer.alloc(remaining + 1);
      const size = await readAll(descriptor, buffer);
      if (size > remaining) throw inputError(file);
      remaining -= size;
      inputs.push({ file, text: new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)) });
    } finally {
      await descriptor.close();
    }
  }
  return inputs;
}

const invalidCache = (path: string): Error => new RecordError(path, "", "Invalid System One decision cache. Next action: restore the cache entry from a trusted copy or remove the entry and rerun the check.");

const isLiveMs = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

const isCachedDecision = (value: unknown, model: string, input: string): value is Decision =>
  isFields(value) && value.model === model && value.input === input && probability(value.probability) && isLiveMs(value.liveMs);

async function cachedDecision(path: string, model: string, input: string): Promise<Decision | undefined> {
  let text: string;
  try {
    text = await firstValueFrom(readFileText(path, "utf8"));
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
  let cached: unknown;
  try {
    cached = JSON.parse(text);
  } catch {
    throw invalidCache(path);
  }
  if (!isCachedDecision(cached, model, input)) throw invalidCache(path);
  return { probability: cached.probability, liveMs: cached.liveMs };
}

const apiKey = (g: Guardrail): string => {
  const key = process.env.TYPESAFE_API_KEY;
  if (process.env.WARDEN_TYPESAFE !== "1" || !key) {
    throw new RecordError(contextOf(g), `/guardrails/${g.id}`,
      "System One needs permission to send the declared inputs. Next action: after approving the file transfer, supply TYPESAFE_API_KEY and set WARDEN_TYPESAFE=1 in the trusted runner.");
  }
  return key;
};

const answerOf = async ({ body }: Query, key: string, signal: AbortSignal): Promise<unknown> => {
  const response = await firstValueFrom(httpResponse(ENDPOINT, {
    method: "POST", redirect: "error", signal, body,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  }));
  if (!response.ok) throw new Error(`TypeSafe System One returned HTTP ${response.status}. Next action: check the provider account and available models, then rerun the check.`);
  return response.json();
};

const complianceOf = (returned: unknown): Fields | undefined => {
  if (!isFields(returned) || !isFields(returned.answers)) return undefined;
  return isFields(returned.answers.compliance) ? returned.answers.compliance : undefined;
};

const noulOf = (returned: unknown, model: string): number => {
  const answer = complianceOf(returned);
  if (!isFields(returned) || returned.model !== model || answer?.type !== "noul" || !probability(answer.noul)) {
    throw new Error(`TypeSafe System One returned an invalid answer or a model other than ${model}. Next action: check the pinned model in the provider's model list.`);
  }
  return answer.noul;
};

const recordDecision = async ({ cache, input, options }: Query, decision: Decision): Promise<Live> => {
  try {
    linkRecord(cache, { model: options.model, input, ...decision });
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw error;
    const recorded = await cachedDecision(cache, options.model, input);
    if (recorded === undefined) throw new Error("The System One cache changed during the check. Next action: rerun the check.");
    return { decision: recorded, source: "cache" };
  }
  return { decision, source: "live" };
};

const killed = (g: Guardrail, start: number): RunResult => ({
  guardrail: g.id, status: "killed", violations: [], ms: readSnapshot(monotonicTime()) - start, recovery: TIMEOUT_ACTION,
});

const liveDecision = async (query: Query): Promise<Live | RunResult> => {
  const { g, ctx, options, start } = query;
  const key = apiKey(g);
  const remaining = Math.ceil(g.budgetMs - (readSnapshot(monotonicTime()) - start));
  if (remaining <= 0) return killed(g, start);
  const timeout = AbortSignal.timeout(remaining);
  const signal = ctx.signal === undefined ? timeout : AbortSignal.any([ctx.signal, timeout]);
  let returned: unknown;
  try {
    returned = await answerOf(query, key, signal);
  } catch (error) {
    ctx.signal?.throwIfAborted();
    if (timeout.aborted) return killed(g, start);
    throw error;
  }
  ctx.signal?.throwIfAborted();
  const liveMs = readSnapshot(monotonicTime()) - start;
  if (timeout.aborted || liveMs > g.budgetMs) return killed(g, start);
  return recordDecision(query, { probability: noulOf(returned, options.model), liveMs });
};

const isLive = (value: Live | RunResult): value is Live => "decision" in value;

const judged = ({ g, options, input, body, state, start }: Query, { probability: score, liveMs }: Decision, source: Judgment["source"]): RunResult => {
  const { model, question, failBelow, passAt } = options;
  const verdict: Judgment["verdict"] = score >= passAt ? "pass" : score < failBelow ? "fail" : "needs-review";
  const judgment: Judgment = { model, input, probability: score, verdict, source, liveMs };
  const detail = `${g.id} ${verdict} from ${model} (compliance probability ${score}; fail below ${failBelow}, pass at ${passAt}).`;
  const doThis = verdict === "needs-review" ? `Ask an independent reviewer to assess the declared inputs against: ${question}` : `Update the declared inputs to satisfy: ${question}`;
  return {
    guardrail: g.id, judgment, files: state.length, bytes: Buffer.byteLength(body), status: verdict === "pass" ? "pass" : "fail", ms: readSnapshot(monotonicTime()) - start,
    violations: verdict === "pass" ? [] : [{ guardrail: g.id, file: "", line: 1, message: detail, doThis }],
  };
};

async function checkModel(g: Guardrail, files: string[], ctx: RunContext): Promise<RunResult> {
  const start = readSnapshot(monotonicTime());
  const options = optionsOf(g);
  const { model } = options;
  const state = await inputsOf(ctx.root, options.inputs, files);
  const body = canonicalJson({ model, state, questions: { compliance: { type: "noul", instructions: options.question } } });
  if (Buffer.byteLength(body) > MAX_BYTES) throw inputError(options.inputs[0] ?? "");
  const input = sha256(body);
  const cache = join(wardenHome(), "system-one", `${input}.json`);
  const query: Query = { g, ctx, options, body, input, cache, state, start };
  const cached = await cachedDecision(cache, model, input);
  if (cached !== undefined) return judged(query, cached, "cache");
  const live = await liveDecision(query);
  if (!isLive(live)) return live;
  return judged(query, live.decision, live.source);
}

export const create: CreateSystemOneAdapter = () => ({
  id: "system-one",
  wholeTree: true,
  emit: (gs) => {
    gs.forEach(optionsOf);
    return {};
  },
  run: async (gs, files, ctx) => {
    const results: RunResult[] = [];
    for (const g of gs) results.push(await checkModel(g, files, ctx));
    return results;
  },
});
