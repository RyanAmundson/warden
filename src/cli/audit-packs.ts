import { releaseAuditSandboxes } from "../adapters/sandbox.js";
import { commitOf, cleanHead } from "../runner/changed.js";
import { auditChangeReview, type AuditGate } from "../review/audit.js";
import { loadRecords } from "../records/load.js";
import type { RuleOutcome } from "../runner/evidence.js";
import type { Pack, Practice } from "../records/types.js";
import { runAuditScope } from "./check.js";

type Scope = { snapshotPack: string; tier: "edit" | "boundary" } | { rule: string; tier: "commit" };

function commitScopes(practice: Practice): Scope[] {
  const executable = practice.guardrails.filter((rule) => rule.kind !== "instruction");
  const only = executable.filter((rule) => rule.runs.includes("commit") && !rule.runs.includes("edit") && !rule.runs.includes("boundary"));
  if (!only.length) return [];
  const ids = only.length === executable.length ? [practice.id] : only.map((rule) => rule.id);
  return ids.map((rule) => ({ tier: "commit", rule }));
}

function packScopes(pack: Pack): Scope[] {
  const rules = pack.practices.flatMap((p) => p.guardrails).filter((g) => g.kind !== "instruction");
  const scopes: Scope[] = [];
  if (rules.some((g) => g.runs.includes("edit"))) scopes.push({ tier: "edit", snapshotPack: pack.id });
  if (rules.some((g) => g.runs.includes("boundary") && !g.runs.includes("edit"))) scopes.push({ tier: "boundary", snapshotPack: pack.id });
  return scopes.concat(pack.practices.flatMap(commitScopes));
}

export function gatesCheckedComparison(outcomes: Record<string, RuleOutcome>, head: string, base: string): boolean {
  return ["review-candidate-tests", "review-regression-witness"].every(id => {
    const rule = outcomes[id];
    return rule?.status === "pass" && rule.comparison?.committed && rule.comparison.head === head && rule.comparison.base === base;
  });
}

function checksAtBase(byBase: Map<string, AuditGate["checks"]>, base: string, outcomes: AuditGate["checks"]) {
  const checks = byBase.get(base) ?? {};
  Object.assign(checks, outcomes);
  byBase.set(base, checks);
  return checks;
}

export async function auditPacks(root: string, wardenRoot: string, base?: string): Promise<number> {
  const set = await loadRecords(root, wardenRoot);
  const capability = set.packs.flatMap(pack => pack.capabilities).find(c => c.id === "change-review" && c.review?.adapter === "superpowers-review");
  const head = capability && commitOf(root, "HEAD");
  const checksByBase = new Map<string, AuditGate["checks"]>();
  let gate: AuditGate | undefined;
  let verdict = 0;
  for (const pack of set.packs) {
    for (const scope of packScopes(pack)) {
      process.stdout.write(`${pack.id} · ${scope.tier}${"rule" in scope ? " · " + scope.rule : ""}\n`);
      try {
        const scopeHead = head && cleanHead(root);
        const result = await runAuditScope({ root, wardenRoot, format: "text", ...scope, ...(base ? { base } : {}),
          onAuditOutcomes: (mergeBase, outcomes, complete) => {
            if (!head) return;
            const sameHead = scopeHead === head && cleanHead(root) === head;
            const checks = checksAtBase(checksByBase, mergeBase, sameHead ? outcomes : {});
            if (pack.id !== capability?.pack || scope.tier !== "boundary") return;
            const passed = gatesCheckedComparison(outcomes, head, mergeBase);
            gate = { base: mergeBase, head, checks, ready: sameHead && complete && (passed || head === mergeBase) };
          } });
        verdict = Math.max(verdict, result);
      } finally {
        releaseAuditSandboxes();
      }
    }
  }
  if (capability) await auditChangeReview(set, capability, { gate, head });
  return verdict;
}
