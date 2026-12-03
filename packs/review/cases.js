import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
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
  const result = JSON.parse(readFileSync(output, "utf8"));
  if (!validCases(result.cases)) throw new Error("Vitest returned an empty, duplicate or invalid case manifest");
  if (status.status !== Number(result.outcome === "assertion-failed")) throw new Error("Vitest output disagrees with its exit status");
  return result;
}

export async function runGroups({ report, measure, execute, size }, file, scope, side) {
  const record = async (phase, group) => {
    let cases;
    const outcome = await measure(report, side + "-" + phase, file, async () => {
      const result = await caseWorker(file, scope, group, execute);
      if (group && !sameCases(result.cases, group)) throw new Error("executed cases differ from the collected group");
      cases = result.cases;
      return result.outcome;
    });
    report.scopes.at(-1).cases = cases;
    return { cases, outcome };
  };
  const inventory = await record("collection");
  for (const group of groupsOf(inventory.cases, size)) {
    const result = await record("case-group", group);
    if (result.outcome === "assertion-failed") return result.outcome;
  }
  return "passed";
}

function matchesGroup(row, file, side, group) {
  return row?.phase === side + "-case-group" && row.file === file && sameCases(row.cases, group);
}

function readGroups(rows, index, { file, side, size }) {
  const inventory = rows[index];
  if (!validCases(inventory.cases) || inventory.outcome !== "collected") return;
  for (const group of groupsOf(inventory.cases, size)) {
    const row = rows[++index];
    if (!matchesGroup(row, file, side, group)) return;
    if (side === "base" && row.outcome === "assertion-failed") return { index, outcome: row.outcome };
    if (row.outcome !== "passed") return;
  }
  return { index, outcome: "passed" };
}

export function fileScopes(rows, settings) {
  const results = [];
  for (let index = 0; index < rows.length; index++) {
    const { phase, file, outcome } = rows[index];
    if (!phase.endsWith("-collection")) {
      if (file && groupedFile(settings, file)) return [];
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
