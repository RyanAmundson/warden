import { join } from "node:path";
import type { Capability, Pack, Practice, RecordSet, Term } from "../records/types.js";
import { unmappedFlag } from "../adapters/tsc.js";
import { ESLINT_PASS, RUN_TOTAL } from "../runner/evidence.js";
import { folderOf } from "../records/paths.js";
import { reviewAdapters } from "../review/adapter.js";
import { literalCommand } from "./emit.js";

export interface Finding {
  code: string;
  record: string;
  message: string;
}

const CODES = [
  "duplicate-term",
  "duplicate-practice",
  "duplicate-guardrail",
  "reserved-id",
  "unmapped-tsc-flag",
  "prose-only",
  "conflict-overlap",
  "conflict-scope",
  "conflict-same-pack",
  "undefined-conflict",
  "undefined-term",
  "banned-synonym",
  "duplicate-capability",
  "same-purpose",
  "undefined-upheld",
  "undefined-serves",
  "unknown-review-adapter",
  "registered-command-replacement",
  "duplicate-command-replacement",
  "layer-order",
];

const contains = (outer: string, inner: string): boolean => inner === outer || inner.startsWith(`${outer}/`);

const overlaps = (a: string, b: string): boolean => contains(a, b) || contains(b, a);

const packPaths = (set: RecordSet, pack: string): string[] => set.config.packs.find((p) => p.id === pack)?.paths ?? [];

const effectiveFolders = (set: RecordSet, practice: Practice): string[] => {
  const packFolders = packPaths(set, practice.pack).flatMap((g) => folderOf(g) ?? []);
  if (practice.paths.length === 0) return packFolders;
  return packFolders.flatMap((f) =>
    practice.paths.flatMap((p) => {
      const g = folderOf(p);
      if (g === undefined) return [f];
      return contains(f, g) ? [g] : contains(g, f) ? [f] : [];
    }),
  );
};

const escape = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const commandPattern = (command: string): RegExp => {
  const normalized = literalCommand(command);
  const words = normalized.split(" ");
  const pattern = words.map((word, index) => {
    const reviewPaths = normalized.startsWith("warden review ") && words[index - 1] === "--requirements" && word === "<paths>";
    if (reviewPaths || /^<[\w-]+\.\.\.>$/.test(word)) return "[^ ]+(?: [^ ]+)*";
    return /^<[\w-]+>$/.test(word) ? "[^ ]+" : escape(word);
  }).join(" ");
  return new RegExp(`^${pattern}(?![\\s\\S])`);
};

const duplicates = (ids: string[]): string[] => ids.filter((id, i) => ids.indexOf(id) !== i);

interface Audit {
  set: RecordSet;
  elsewhere: ReadonlyMap<string, string>;
  findings: Finding[];
  terms: Term[];
  practices: Practice[];
  capabilities: Capability[];
}

const add = (audit: Audit, code: string, record: string, message: string): void => {
  audit.findings.push({ code, record, message });
};

const packFile = (set: RecordSet, id: string): string | undefined => set.packs.find((pack) => pack.id === id)?.file;

function checkDuplicates(audit: Audit): void {
  for (const id of duplicates(audit.terms.map((t) => t.id))) add(audit, "duplicate-term", id, `Term ${id} is defined more than once.`);
  for (const id of duplicates(audit.practices.map((p) => p.id))) add(audit, "duplicate-practice", id, `Practice ${id} is defined more than once.`);
  const guardrails = audit.practices.flatMap((p) => p.guardrails);
  for (const id of duplicates(guardrails.map((g) => g.id))) add(audit, "duplicate-guardrail", id, `Guardrail ${id} is defined more than once.`);
}

function checkGuardrailIds(audit: Audit, pack: Pack): void {
  for (const g of pack.practices.flatMap((p) => p.guardrails)) {
    if (g.id === RUN_TOTAL || g.id === ESLINT_PASS) {
      add(audit, "reserved-id", g.id, `Guardrail id ${g.id} is reserved for Warden's own cost and scaling rows. Next action: rename Guardrail ${g.id} in ${pack.file}, then run warden compile.`);
    }
    const unmapped = unmappedFlag(g);
    if (unmapped !== undefined) add(audit, "unmapped-tsc-flag", g.id, `Guardrail ${g.id} in ${pack.file}: ${unmapped}`);
  }
}

function checkEnforced(audit: Audit, pack: Pack): void {
  for (const p of pack.practices) {
    if (!p.guardrails.some((g) => g.kind !== "instruction")) {
      add(audit, "prose-only", p.id, `Practice ${p.id} has no Guardrail that a tool enforces. Next action: add a Guardrail whose kind is not instruction, with mustFail and mustPass examples, to Practice ${p.id} in ${pack.file}, then run warden compile.`);
    }
  }
}

function checkPacks(audit: Audit): void {
  for (const pack of audit.set.packs) {
    checkGuardrailIds(audit, pack);
    checkEnforced(audit, pack);
  }
}

interface ConflictState {
  config: string;
  scoped: Set<string>;
  seen: Set<string>;
  byId: Map<string, Practice>;
}

function checkScope(audit: Audit, state: ConflictState, packId: string, conflict: { p: string; q: string }): void {
  if (state.scoped.has(packId)) return;
  state.scoped.add(packId);
  const paths = packPaths(audit.set, packId);
  const why = `and Practice ${conflict.p} conflicts with ${conflict.q}, so its paths must be folder scopes.`;
  if (paths.length === 0) {
    add(audit, "conflict-scope", packId, `Pack ${packId} has no paths in ${state.config}, ${why} Next action: add a folder scope such as src/** to the paths of pack ${packId} in ${state.config}, then run warden compile.`);
  }
  for (const glob of paths.filter((g) => folderOf(g) === undefined)) {
    add(audit, "conflict-scope", packId, `Pack ${packId} has path ${glob} in ${state.config}, ${why} Next action: replace ${glob} in the paths of pack ${packId} in ${state.config} with folder scopes such as src/ui/**, then run warden compile.`);
  }
}

function checkOpposed(audit: Audit, state: ConflictState, first: Practice, second: Practice): void {
  if (first.pack === second.pack) {
    add(audit, "conflict-same-pack", first.id, `Practices ${first.id} and ${second.id} are both in pack ${first.pack} and conflict, so the pack contradicts itself. Next action: remove the conflictsWith entries between Practices ${first.id} and ${second.id} in ${packFile(audit.set, first.pack)}, or move one of them into its own pack, then run warden compile.`);
    return;
  }
  const right = effectiveFolders(audit.set, second);
  const pair = effectiveFolders(audit.set, first).flatMap((a) => right.filter((b) => overlaps(a, b)).map((b) => [a, b]))[0];
  if (pair !== undefined) {
    add(audit, "conflict-overlap", first.id, `Practices ${first.id} and ${second.id} conflict and both apply under ${pair[0]} and ${pair[1]}. Next action: change the paths of pack ${second.pack} in ${state.config} so that no folder contains or is inside ${pair[0]}, then run warden compile.`);
  }
}

function checkConflictWith(audit: Audit, state: ConflictState, p: Practice, otherId: string): void {
  const other = state.byId.get(otherId);
  if (other === undefined) {
    if (audit.elsewhere.has(otherId)) return;
    add(audit, "undefined-conflict", p.id, `Practice ${p.id} conflicts with ${otherId}, which no pack defines. Next action: remove ${otherId} from conflictsWith of Practice ${p.id} in ${packFile(audit.set, p.pack)}, then run warden compile.`);
    return;
  }
  checkScope(audit, state, p.pack, { p: p.id, q: otherId });
  checkScope(audit, state, other.pack, { p: p.id, q: otherId });
  const key = [p.id, otherId].sort().join("\0");
  if (state.seen.has(key)) return;
  state.seen.add(key);
  const [first, second] = p.id < otherId ? [p, other] : [other, p];
  checkOpposed(audit, state, first, second);
}

function checkConflicts(audit: Audit): void {
  const state: ConflictState = {
    config: join(audit.set.root, ".warden", "config.yaml"),
    scoped: new Set<string>(),
    seen: new Set<string>(),
    byId: new Map(audit.practices.map((p) => [p.id, p])),
  };
  for (const p of audit.practices) {
    for (const otherId of p.conflictsWith) checkConflictWith(audit, state, p, otherId);
  }
}

function checkTerms(audit: Audit): void {
  const termIds = new Set(audit.terms.map((t) => t.id));
  for (const p of audit.practices) {
    for (const t of p.terms) {
      if (!termIds.has(t)) add(audit, "undefined-term", p.id, `Practice ${p.id} names Term ${t}, which is not defined. Next action: enable the pack that defines Term ${t} before pack ${p.pack} in .warden/config.yaml, then run warden compile.`);
    }
  }
}

const bansIn = (statement: string, term: Term): string[] => term.bans.filter((ban) => new RegExp(`(?<!\\w)${escape(ban)}(?!\\w)`, "i").test(statement));

function checkBannedSynonyms(audit: Audit): void {
  for (const p of audit.practices) {
    for (const term of audit.terms) {
      for (const ban of bansIn(p.statement, term)) add(audit, "banned-synonym", p.id, `Practice ${p.id} uses "${ban}", which Term ${term.id} bans.`);
    }
  }
}

interface CapabilityState {
  practiceIds: Set<string>;
  termIds: Set<string>;
  firstServing: Map<string, string>;
  registered: RegExp[];
  replacesCommand: Map<string, string>;
}

function checkUpholds(audit: Audit, state: CapabilityState, c: Capability): void {
  for (const id of c.upholds) {
    if (!state.practiceIds.has(id)) add(audit, "undefined-upheld", c.id, `Capability ${c.id} upholds Practice ${id}, which is not defined. Next action: enable the pack that defines Practice ${id} in .warden/config.yaml, then run warden compile.`);
  }
}

function checkReplacements(audit: Audit, state: CapabilityState, c: Capability): void {
  for (const replaced of c.replaces) {
    if (typeof replaced === "string") continue;
    const command = literalCommand(replaced.command);
    if (state.registered.some((pattern) => pattern.test(command))) add(audit, "registered-command-replacement", c.id, `Capability ${c.id} would block the registered command ${command}. Next action: remove that command from replaces in ${packFile(audit.set, c.pack)}, then run warden compile.`);
    const first = state.replacesCommand.get(command);
    if (first === undefined) state.replacesCommand.set(command, c.id);
    else add(audit, "duplicate-command-replacement", c.id, `The command ${command} is already replaced by Capability ${first}. Next action: remove the duplicate replacement in ${packFile(audit.set, c.pack)}, then run warden compile.`);
  }
}

function checkCapability(audit: Audit, state: CapabilityState, c: Capability, i: number): void {
  const file = packFile(audit.set, c.pack);
  if (audit.capabilities.findIndex((o) => o.id === c.id) !== i) {
    add(audit, "duplicate-capability", c.id, `Capability ${c.id} is defined more than once. Next action: rename Capability ${c.id} in ${file}, then run warden compile.`);
    return;
  }
  const first = state.firstServing.get(c.serves);
  if (first === undefined) state.firstServing.set(c.serves, c.id);
  else add(audit, "same-purpose", c.id, `Capabilities ${first} and ${c.id} both serve Term ${c.serves}. Next action: merge ${c.id} into ${first} in ${file}, then run warden compile.`);
  checkUpholds(audit, state, c);
  if (c.review !== undefined && !reviewAdapters.has(c.review.adapter)) add(audit, "unknown-review-adapter", c.id, `Capability ${c.id} names review adapter ${c.review.adapter}, which Warden does not have. Next action: set review.adapter to one of ${[...reviewAdapters.keys()].join(", ")} in ${file}, then run warden compile.`);
  if (!state.termIds.has(c.serves)) add(audit, "undefined-serves", c.id, `Capability ${c.id} serves Term ${c.serves}, which is not defined. Next action: enable the pack that defines Term ${c.serves} in .warden/config.yaml, then run warden compile.`);
  checkReplacements(audit, state, c);
}

function checkCapabilities(audit: Audit): void {
  const state: CapabilityState = {
    practiceIds: new Set(audit.practices.map((p) => p.id)),
    termIds: new Set(audit.terms.map((t) => t.id)),
    firstServing: new Map<string, string>(),
    registered: ["warden compile", ...audit.capabilities.flatMap((c) => c.commands)].map(commandPattern),
    replacesCommand: new Map<string, string>(),
  };
  audit.capabilities.forEach((c, i) => checkCapability(audit, state, c, i));
}

function checkLayerOrder(audit: Audit): void {
  let free = Math.max(...audit.set.packs.map((p) => p.layer));
  for (const pack of audit.set.packs) {
    const first = audit.set.packs.find((p) => p.layer === pack.layer) ?? pack;
    if (first === pack) continue;
    const local = (p: Pack): boolean => p.file.startsWith(join(audit.set.root, ".warden"));
    const [keep, move] = local(first) && !local(pack) ? [pack, first] : [first, pack];
    add(audit, "layer-order", move.id, `Packs ${keep.id} and ${move.id} both have layer ${pack.layer}. Next action: set layer to ${++free} in ${move.file}, then run warden compile.`);
  }
}

export function checkConsistency(set: RecordSet, elsewhere: ReadonlyMap<string, string>): Finding[] {
  const findings: Finding[] = [];
  const audit: Audit = {
    set,
    elsewhere,
    findings,
    terms: set.packs.flatMap((p) => p.terms),
    practices: set.packs.flatMap((p) => p.practices),
    capabilities: set.packs.flatMap((p) => p.capabilities),
  };
  checkDuplicates(audit);
  checkPacks(audit);
  checkConflicts(audit);
  checkTerms(audit);
  checkBannedSynonyms(audit);
  checkCapabilities(audit);
  checkLayerOrder(audit);
  return findings.sort(
    (a, b) => CODES.indexOf(a.code) - CODES.indexOf(b.code) || (a.record < b.record ? -1 : a.record > b.record ? 1 : 0),
  );
}
