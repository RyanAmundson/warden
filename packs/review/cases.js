import { fileText, snapshot as readSnapshot, writeFileSync } from "./dist/io.js";
import { randomUUID } from "node:crypto";
import { join, matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";

export const groupedFile = (settings, file) => settings !== undefined && (settings.caseFiles?.some((glob) => matchesGlob(file, glob)) ?? true);

const validIdentity = (value) => Array.isArray(value) && value.length === 3 && value.every((field) => typeof field === "string") && value[1].length > 0;
const key = (entry) => JSON.stringify(entry);

function validCases(cases) {
  return Array.isArray(cases) && cases.length > 0 && cases.every(validIdentity) &&
    new Set(cases.map(([project, id]) => key([project, id]))).size === cases.length;
}

function sameCases(actual, expected) {
  return validCases(actual) && actual.length === expected.length && key(actual.map(key).sort()) === key(expected.map(key).sort());
}

function subset(actual, expected) {
  return Array.isArray(actual) && (!actual.length || validCases(actual)) &&
    actual.every((entry) => expected.some((option) => key(option) === key(entry)));
}

function groupEvidence(row, group) {
  if (!subset(row.cases, group) || !subset(row.assertions, row.cases) || !Array.isArray(row.errors)) return false;
  if (row.outcome === "passed") return sameCases(row.cases, group) && !row.assertions.length && !row.errors.length;
  if (row.outcome === "inconclusive") return !row.assertions.length && row.errors.length > 0;
  return row.outcome === "assertion-failed" && row.assertions.length > 0;
}

function groupsOf(cases, size) {
  if (!Number.isSafeInteger(size) || size < 1) throw new Error("invalid case group size");
  const groups = [];
  for (let i = 0; i < cases.length; i += size) groups.push(cases.slice(i, i + size));
  return groups;
}

async function caseWorker(file, scope, group, execute) {
  const request = join(scope.env.HOME, randomUUID());
  const output = request + ".json";
  writeFileSync(request, JSON.stringify({ group }));
  const runner = fileURLToPath(new URL("./case-worker.js", import.meta.url));
  const status = await execute("node", [runner, file, request, output], scope.cwd, scope.env);
  if (status.signal || ![0, 1].includes(status.status)) throw new Error("Vitest could not finish the case scope");
  const result = JSON.parse(readSnapshot(fileText(output, "utf8")));
  if (status.status !== Number(["assertion-failed", "inconclusive"].includes(result.outcome))) throw new Error("Vitest output disagrees with its exit status");
  return result;
}

export async function runGroups({ report, measure, execute, size }, file, scope, side) {
  const record = async (phase, group) => {
    let result;
    await measure(report, side + "-" + phase, file, async () => {
      result = await caseWorker(file, scope, group, execute);
      const row = report.scopes.at(-1);
      Object.assign(row, { cases: result.cases, assertions: result.assertions, errors: result.errors });
      if (group && !groupEvidence(result, group)) throw new Error("executed cases differ from the collected group");
      if (!group && !validCases(result.cases)) throw new Error(result.errors?.[0]?.message ?? "invalid case manifest");
      if (side === "candidate" && result.outcome === "inconclusive") throw new Error(result.errors[0].message);
      return result.outcome;
    });
    return result;
  };
  const inventory = await record("collection");
  let outcome = "passed";
  for (const group of groupsOf(inventory.cases, size)) {
    const result = await record("case-group", group);
    if (result.outcome === "assertion-failed") return result.outcome;
    if (result.outcome === "inconclusive") outcome = result.outcome;
  }
  return outcome;
}

function matchesGroup(row, file, side, group) {
  return row?.phase === side + "-case-group" && row.file === file && groupEvidence(row, group);
}

function readGroups(rows, index, { file, side, size }) {
  const inventory = rows[index];
  if (!validCases(inventory.cases) || inventory.outcome !== "collected") return;
  let outcome = "passed";
  for (const group of groupsOf(inventory.cases, size)) {
    const row = rows[++index];
    if (!matchesGroup(row, file, side, group)) return;
    if (side === "base" && row.outcome === "assertion-failed") return { index, outcome: row.outcome };
    if (side === "base" && row.outcome === "inconclusive") outcome = row.outcome;
    else if (row.outcome !== "passed") return;
  }
  return { index, outcome };
}

export function fileScopes(rows, settings) {
  const results = [];
  for (let index = 0; index < rows.length; index++) {
    const { phase, file, outcome } = rows[index];
    if (!phase.endsWith("-collection")) {
      if (outcome === "inconclusive" || file && groupedFile(settings, file)) return [];
      results.push([phase, file ?? null, outcome]);
      continue;
    }
    if (!groupedFile(settings, file)) return [];
    const side = phase.slice(0, -"-collection".length);
    const group = readGroups(rows, index, { file, side, size: settings.casesPerGroup });
    if (!group) return [];
    index = group.index;
    results.push([side + "-test", file, group.outcome]);
  }
  return results;
}
