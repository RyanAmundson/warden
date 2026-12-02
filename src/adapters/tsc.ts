import { readFileSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { RecordError } from "../records/load.js";
import type { Guardrail, RecordSet } from "../records/types.js";
import { targetOf } from "./pack-code.js";
import { GENERATED_TSCONFIG } from "./tsc-config.js";
import type { TscReply, TscRequest } from "./tsc-worker.js";
import { type Adapter, PARSE_ERROR, type RunContext, type RunResult, type Violation } from "./types.js";

const BASELINE = "baseline-errors";
const BASELINE_ID = `tsc:${BASELINE}`;
const DIAGNOSTIC = /^((.+)\((\d+),\d+\)): error TS(\d+): (.*)$/;
const OPTIONS_DIAGNOSTIC = /^error TS(\d+): (.*)$/;

const FLAG_CODES: Record<string, number[]> = {
  strictNullChecks: [2454, 2531, 2532, 2533, 2721, 2722, 2723, 18047, 18048, 18049],
  noImplicitAny: [7005, 7006, 7008, 7009, 7010, 7013, 7015, 7016, 7017, 7019, 7020, 7022, 7023, 7024, 7031, 7032, 7033, 7034, 7052, 7053],
  noUnusedLocals: [6133, 6138, 6192, 6196, 6198, 6199],
  noUnusedParameters: [6133, 6198, 6205],
  noImplicitReturns: [7030],
  noFallthroughCasesInSwitch: [7029],
  noImplicitThis: [2683],
  noImplicitOverride: [4114, 4116],
  noPropertyAccessFromIndexSignature: [4111],
  exactOptionalPropertyTypes: [2375, 2379, 2412],
  strictPropertyInitialization: [2564],
  allowUnreachableCode: [7027],
  allowUnusedLabels: [7028],
};

const NULL_ASSIGNMENT = /\b[Tt]ype '(undefined|null)' is not assignable to (?:parameter of )?type '(?!never')/;

const PREREQUISITES: Record<string, string[]> = { exactOptionalPropertyTypes: ["strictNullChecks"] };

export const unmappedFlag = (g: Guardrail): string | undefined => {
  if (!g.implementation.startsWith("tsc:")) return undefined;
  const flag = targetOf(g);
  return flag === BASELINE || flag in FLAG_CODES ? undefined : `tsc:${flag} has no known diagnostic codes, so its errors would count as tsc:${BASELINE}. Next action: change the implementation to one of ${Object.keys(FLAG_CODES).map((f) => `tsc:${f}`).join(", ")}, then run warden compile.`;
};

const emit = (gs: Guardrail[], _set: RecordSet): Record<string, string> => {
  const compilerOptions: Record<string, unknown> = { noEmit: true };
  for (const g of gs) {
    if (targetOf(g) !== BASELINE) compilerOptions[targetOf(g)] = g.options === undefined ? true : g.options;
  }
  for (const flag of Object.keys(compilerOptions)) {
    if (compilerOptions[flag]) for (const prerequisite of PREREQUISITES[flag] ?? []) compilerOptions[prerequisite] ??= true;
  }
  const config = { extends: "../../tsconfig.json", compilerOptions };
  return { [GENERATED_TSCONFIG]: `${JSON.stringify(config, null, 2)}\n` };
};

const WORKER = new URL(`./tsc-worker${extname(fileURLToPath(import.meta.url))}`, import.meta.url);

let worker: Worker | undefined;
let busy = false;

const ask = (request: TscRequest, budgetMs: number | undefined, signal?: AbortSignal): Promise<{ reply?: TscReply; ms: number }> =>
  new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    if (busy) throw new Error("the tsc adapter checks one program at a time; await the previous run");
    busy = true;
    const w = (worker ??= new Worker(WORKER));
    const start = performance.now();
    const settle = (lost: boolean): number => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      w.off("message", onReply).off("error", onError).off("exit", onExit);
      busy = false;
      if (lost) worker = undefined;
      else w.unref();
      return performance.now() - start;
    };
    const onReply = (reply: TscReply): void => resolve({ reply, ms: settle(false) });
    const onError = (cause: Error): void => {
      settle(true);
      reject(new Error(`tsc ended with ${cause.message}`));
    };
    const onExit = (code: number): void => {
      settle(true);
      reject(new Error(`tsc ended with exit code ${code}`));
    };
    const onAbort = (): void => {
      settle(true);
      void w.terminate();
      reject(signal?.reason);
    };
    const timer =
      budgetMs === undefined
        ? undefined
        : setTimeout(() => {
            const ms = settle(true);
            void w.terminate();
            resolve({ ms });
          }, budgetMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    w.ref();
    w.on("message", onReply).on("error", onError).on("exit", onExit);
    w.postMessage(request);
  });

interface Placed {
  at: string;
  file: string;
  line: string;
  code: string;
  text: string;
}

interface Reader {
  gs: Guardrail[];
  ctx: RunContext;
  project: string;
  lines: string[];
  owners: Map<string, string>;
  parameters: Set<string>;
  baseline: string;
  nullGuardrail: string | undefined;
  byGuardrail: Map<string, Violation[]>;
  program: string[];
  refused: RecordError | undefined;
}

const place = (m: RegExpExecArray | null): Placed | undefined => {
  if (m === null) return undefined;
  const [, at = "", file = "", line = "", code = "", text = ""] = m;
  return { at, file, line, code, text };
};

const isSyntax = (p: Placed): boolean => Number(p.code) >= 1000 && Number(p.code) < 2000;

const configSyntaxError = (r: Reader, p: Placed): RecordError => {
  const config = resolve(r.ctx.root, p.file);
  return new RecordError(config, "", `tsc could not parse the configuration at ${p.at}: TS${p.code}: ${p.text}. Next action: fix the syntax in ${config}:${p.line}, then run warden check again.`);
};

const refusalOf = (at: string, code: string, text: string): string => `tsc refused the compiler options${at}: TS${code}: ${text}`;

const bareRefusal = (r: Reader, line: string): RecordError | undefined => {
  const bare = OPTIONS_DIAGNOSTIC.exec(line);
  if (bare === null) return undefined;
  const tsconfig = join(r.ctx.root, "tsconfig.json");
  return new RecordError(tsconfig, "/compilerOptions", `${refusalOf("", bare[1] ?? "", bare[2] ?? "")} Next action: change compilerOptions in ${tsconfig} so tsc accepts them, then run warden check again.`);
};

const optionKey = (r: Reader, p: Placed): string => {
  const line = readFileSync(join(r.ctx.root, r.project), "utf8").split("\n")[Number(p.line) - 1] ?? "";
  return /"([^"]+)"\s*:/.exec(line)?.[1] ?? "";
};

const related = (flag: string, key: string): boolean =>
  flag === key || (PREREQUISITES[flag] ?? []).includes(key) || (PREREQUISITES[key] ?? []).includes(flag);

const blames = (r: Reader, key: string, refusal: string): RecordError | undefined => {
  const guilty = r.gs.filter((g) => g.options !== undefined && related(targetOf(g), key));
  if (guilty.length === 0) return undefined;
  const names = guilty.map((g) => `${g.id} (${g.implementation} options ${JSON.stringify(g.options)})`).join(", ");
  return new RecordError(join(r.ctx.root, r.project), `/compilerOptions/${key}`, `${refusal} The Guardrail options of ${names} produce it. Next action: change or remove the options of ${guilty.map((g) => g.id).join(", ")} so tsc accepts them, then run warden compile and warden check again.`);
};

const locatedRefusal = (r: Reader, p: Placed): RecordError | undefined => {
  if (!p.file.endsWith(".json")) return undefined;
  const refusal = refusalOf(` at ${p.at}`, p.code, p.text);
  if (p.file === r.project) {
    const blamed = blames(r, optionKey(r, p), refusal);
    if (blamed !== undefined) return blamed;
  }
  const tsconfig = p.file === r.project ? join(r.ctx.root, "tsconfig.json") : resolve(r.ctx.root, p.file);
  return new RecordError(tsconfig, "/compilerOptions", `${refusal} Next action: change compilerOptions in ${tsconfig} so tsc accepts them, then run warden check again.`);
};

const optionsError = (r: Reader, line: string, p: Placed | undefined): RecordError | undefined =>
  p === undefined ? bareRefusal(r, line) : locatedRefusal(r, p);

const assignsNull = (lines: string[], from: number): boolean => {
  for (let i = from; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (i > from && !/^\s+\S/.test(line)) return false;
    if (NULL_ASSIGNMENT.test(line)) return true;
  }
  return false;
};

const ownerOf = (r: Reader, p: Placed, at: number): string => {
  if (isSyntax(p)) return PARSE_ERROR;
  const owner = r.owners.get(`${p.code}${r.parameters.has(p.at) ? "p" : ""}`);
  return owner ?? (r.nullGuardrail !== undefined && assignsNull(r.lines, at) ? r.nullGuardrail : r.baseline);
};

const record = (r: Reader, guardrail: string, p: Placed): void => {
  const violations = r.byGuardrail.get(guardrail) ?? [];
  violations.push({ guardrail, file: p.file, line: Number(p.line), message: `TS${p.code}: ${p.text}` });
  r.byGuardrail.set(guardrail, violations);
};

const noteProgramLine = (r: Reader, line: string): void => {
  if (isAbsolute(line)) r.program.push(line);
  else throw new Error(`tsc printed an unparsable line: ${line}`);
};

const readLine = (r: Reader, at: number, line: string): void => {
  const p = place(DIAGNOSTIC.exec(line));
  if (p !== undefined && isSyntax(p) && p.file.endsWith(".json")) throw configSyntaxError(r, p);
  const option = optionsError(r, line, p);
  if (option !== undefined) {
    r.refused ??= option;
  } else if (p === undefined) {
    noteProgramLine(r, line);
  } else {
    record(r, ownerOf(r, p, at), p);
  }
};

const readOutput = (r: Reader, stdout: string): void => {
  r.lines = stdout.split("\n");
  for (const [at, line] of r.lines.entries()) {
    if (line.trim() === "" || /^\s/.test(line)) continue;
    readLine(r, at, line);
  }
  if (r.refused !== undefined) throw r.refused;
};

const ownersOf = (gs: Guardrail[]): Map<string, string> => {
  const owners = new Map<string, string>();
  for (const g of gs) {
    for (const code of FLAG_CODES[targetOf(g)] ?? []) owners.set(`${code}${targetOf(g) === "noUnusedParameters" ? "p" : ""}`, g.id);
  }
  return owners;
};

const baselineOf = (gs: Guardrail[], flag: string): string | undefined => gs.find((g) => targetOf(g) === flag)?.id;

const tallyOf = (gs: Guardrail[], baseline: string): Map<string, Violation[]> =>
  new Map([[baseline, []], ...gs.map((g): [string, Violation[]] => [g.id, []])]);

const readerOf = (gs: Guardrail[], ctx: RunContext, reply: TscReply | undefined): Reader => {
  const project = join(relative(ctx.root, ctx.generatedDir), "tsconfig.json");
  const baseline = baselineOf(gs, BASELINE) ?? BASELINE_ID;
  return {
    gs, ctx, project, lines: [], owners: ownersOf(gs), parameters: new Set(reply?.parameters ?? []),
    baseline, nullGuardrail: baselineOf(gs, "strictNullChecks"), byGuardrail: tallyOf(gs, baseline), program: [], refused: undefined,
  };
};

const killedResults = (r: Reader, ms: number): RunResult[] => [...r.byGuardrail].map(([guardrail, violations]): RunResult =>
  ({ guardrail, status: "killed", violations, ms, command: `npx tsc -p ${r.project} --pretty false` }));

const resultsOf = (r: Reader, ms: number): RunResult[] => {
  const size = r.ctx.omitTscProgramSize === true ? {} : { files: r.program.length, bytes: r.program.reduce((n, f) => n + statSync(f).size, 0) };
  return [...r.byGuardrail].map(([guardrail, violations]): RunResult => ({ guardrail, status: violations.length > 0 ? "fail" : "pass", violations, ms, ...size }));
};

const run = async (gs: Guardrail[], _files: string[], ctx: RunContext): Promise<RunResult[]> => {
  const budgetMs = ctx.unbudgeted === true ? undefined : Math.min(...gs.map((g) => g.budgetMs));
  const project = join(relative(ctx.root, ctx.generatedDir), "tsconfig.json");
  const { reply, ms } = await ask({
    cwd: ctx.root,
    project,
    parameterCodes: FLAG_CODES.noUnusedParameters ?? [],
    lockedConfig: ctx.lockedTscConfig,
    includeProgramSize: ctx.omitTscProgramSize !== true,
  }, budgetMs, ctx.signal);
  if (reply?.configError !== undefined) throw new RecordError(reply.configError.file, "", reply.configError.message);
  if (reply === undefined) return killedResults(readerOf(gs, ctx, reply), ms);
  const r = readerOf(gs, ctx, reply);
  readOutput(r, reply.stdout);
  const parsed = [...r.byGuardrail.values()].some((v) => v.length > 0);
  if (reply.code !== 0 && !parsed) {
    throw new Error(`tsc exited with ${reply.code} and printed no diagnostics`);
  }
  return resultsOf(r, ms);
};

export const tscAdapter: Adapter = { id: "tsc", needs: [{ file: "tsconfig.json" }], emit, run };
