import { firstValueFrom } from "rxjs";
import { monotonicTime } from "../runner/sources/clock.js";
import { runExamples } from "../compiler/examples.js";
import { checkCommands, renderSkill, skillGenerationAdapter } from "../compiler/skills.js";
import { loadRecords } from "../records/load.js";
import type { Capability, Guardrail, Pack, Practice, RecordSet } from "../records/types.js";
import { reviewAdapters } from "../review/adapter.js";
import { missingTools } from "../runner/needs.js";
import { prefixOf } from "../runner/run.js";

interface Result {
  status: "passed" | "failed" | "waiting" | "instruction";
  details: string[];
}

const completed = (details: string[]): Result => ({ status: details.length ? "failed" : "passed", details });

async function examples(set: RecordSet, pack: Pack, practice: Practice, rule: Guardrail): Promise<Result> {
  if (rule.kind === "instruction") return { status: "instruction", details: [] };
  const missing = missingTools(rule);
  if (missing.length) return { status: "waiting", details: missing };
  const scoped = { ...pack, practices: [{ ...practice, guardrails: [rule] }] };
  return completed((await runExamples({ ...set, packs: [scoped] })).map(({ message }) => message));
}

async function capability(set: RecordSet, pack: Pack, entry: Capability, wardenRoot: string): Promise<Result> {
  const findings = await checkCommands({ ...set, packs: [{ ...pack, capabilities: [entry] }] }, wardenRoot);
  const details = findings.map(({ message }) => message);
  if (entry.kind === "skill") renderSkill(set, entry.id, "codex", "capability");
  if (entry.review && !reviewAdapters.has(entry.review.adapter)) details.push(`Unknown review adapter ${entry.review.adapter}.`);
  return completed(details);
}

async function measure(id: string, check: string, adapters: string[], verify: () => Promise<Result>) {
  const start = await firstValueFrom(monotonicTime());
  let result: Result;
  try {
    result = await verify();
  } catch (cause) {
    result = { status: "failed", details: [cause instanceof Error ? cause.message : String(cause)] };
  }
  return { id, check, adapters, ...result, ms: Math.round(await firstValueFrom(monotonicTime()) - start) };
}

async function verifyPack(set: RecordSet, pack: Pack, wardenRoot: string) {
  const entries = [];
  for (const practice of pack.practices) {
    for (const rule of practice.guardrails) {
      const adapters = rule.kind === "instruction" ? [] : [prefixOf(rule)];
      entries.push(await measure(rule.id, "rule examples", adapters, () => examples(set, pack, practice, rule)));
    }
  }
  for (const entry of pack.capabilities) {
    const adapters = entry.kind === "skill" ? [skillGenerationAdapter.id] : [];
    if (entry.review) adapters.push(entry.review.adapter);
    entries.push(await measure(entry.id, entry.kind === "skill" ? "skill rendering and command resolution" : "command resolution", adapters, () => capability(set, pack, entry, wardenRoot)));
  }
  return { pack: pack.id, entries };
}

export async function verifyPacks(root: string, wardenRoot: string, id: string | undefined, json: boolean): Promise<void> {
  const set = await loadRecords(root, wardenRoot);
  const selected = set.packs.filter((pack) => id === undefined || pack.id === id);
  if (!selected.length) throw new Error(`No enabled pack matches ${id ?? "the selection"}. Run warden packs to list enabled packs.`);
  const packs = [];
  for (const pack of selected) packs.push(await verifyPack(set, pack, wardenRoot));
  if (json) {
    process.stdout.write(`${JSON.stringify({ packs }, null, 2)}\n`);
    return;
  }
  for (const pack of packs) {
    process.stdout.write(`${pack.pack}\n`);
    for (const entry of pack.entries) process.stdout.write(`  ${entry.id}  ${entry.check}  ${entry.adapters.join(", ")}  ${entry.status}  ${entry.ms} ms${entry.details.map((detail) => "\n    " + detail).join("")}\n`);
  }
}
