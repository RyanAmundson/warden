import { propertyCases as cases } from "./dist/io.js";

const { findSpecs, inputsOf, loadSpec, main, same, settingsOf, show } = cases;

const SUFFIX = [".idempotency.js", ".idempotency.mjs", ".idempotency.ts"];

class Crash extends Error {}

async function attempt(spec, world, input, crashAt) {
  let count = 0;
  const step = () => {
    count += 1;
    if (count === crashAt) throw new Crash();
  };
  try {
    await spec.run(world, input, step);
  } catch (error) {
    if (!(error instanceof Crash)) throw error;
  }
  return count;
}

// Runs the operation once per plan entry against one fresh world. A nonzero entry throws
// from the operation's k-th step() call, standing in for a process crash at that point.
async function outcome(spec, input, plan) {
  const world = await spec.setup();
  try {
    let steps = 0;
    for (const crashAt of plan) steps = Math.max(steps, await attempt(spec, world, input, crashAt));
    return { state: await spec.snapshot(world), steps };
  } finally {
    await spec.teardown?.(world);
  }
}

const modes = ["determinism", "replay", "retry"];
const resultsFor = (selected) => Object.fromEntries(selected.map((mode) => [mode, { findings: [] }]));

const crashRecovery = async (spec, input, once) => {
  for (let crashAt = 1; crashAt <= once.steps; crashAt += 1) {
    const retried = await outcome(spec, input, [crashAt, 0]);
    if (!same(once.state, retried.state)) return `a crash at step ${crashAt} of ${once.steps} and a retry left ${show(retried.state)}, but one clean run leaves ${show(once.state)}`;
  }
};

const replay = async (spec, input, once) => {
  const twice = await outcome(spec, input, [0, 0]);
  if (!same(once.state, twice.state)) return `running twice left ${show(twice.state)}, but one run leaves ${show(once.state)}`;
};

const compare = async (row, run, label) => {
  if (!row || row.findings.length || row.problem) return;
  try {
    const difference = await run();
    if (difference) row.findings.push(label(difference));
  } catch (cause) {
    row.problem = label(cause.message);
  }
};

async function inspectSpec(file, spec, settings, selected) {
  for (const key of ["setup", "run", "snapshot"]) {
    if (typeof spec[key] !== "function") throw new Error(`${file}: export ${key} as a function`);
  }
  const rows = resultsFor(selected);
  for (const { input, label } of inputsOf(file, spec, settings.runs, settings.seed)) {
    const message = (reason) => `${file}: ${reason} (${label}, input ${show(input)})`;
    const once = await outcome(spec, input, [0]);
    const again = await outcome(spec, input, [0]);
    if (!same(once.state, again.state)) {
      const detail = message(`one run from a fresh setup gave two different snapshots, ${show(once.state)} and ${show(again.state)}, so snapshot only state the operation decides`);
      if (rows.determinism && !rows.determinism.findings.length) rows.determinism.findings.push(detail);
      if (rows.replay) rows.replay.problem = detail;
      if (rows.retry) rows.retry.problem = detail;
      continue;
    }
    await compare(rows.replay, () => replay(spec, input, once), message);
    await compare(rows.retry, () => crashRecovery(spec, input, once), message);
  }
  return rows;
}

export async function checkSpec(file, spec, settings) {
  const rows = await inspectSpec(file, spec, settings, modes);
  return findingsOf(rows);
}

function findingsOf(rows) {
  const findings = Object.values(rows).flatMap((row) => row.findings);
  const error = Object.values(rows).find((row) => row.problem && !findings.includes(row.problem));
  if (error) throw new Error(error.problem);
  return findings;
}

export default async function runSelected(selected) {
  const root = process.cwd();
  const settings = settingsOf({ runs: 50, seed: 1 });
  const paths = JSON.parse(process.env.WARDEN_CHECK_PATHS ?? "null");
  const selectedSpecs = paths?.length && paths.every((file) => SUFFIX.some((suffix) => file.endsWith(suffix))) ? new Set(paths) : undefined;
  const files = findSpecs(root, SUFFIX).filter((file) => !selectedSpecs || selectedSpecs.has(file));
  if (files.length === 0) throw new Error("Add an operation spec named <operation>.idempotency.js, .mjs, or .ts");
  const rows = resultsFor(selected);
  for (const file of files) {
    const result = await inspectSpec(file, await loadSpec(root, file), settings, selected);
    for (const mode of selected) {
      rows[mode].findings.push(...result[mode].findings);
      if (result[mode].problem) rows[mode].problem = result[mode].problem;
    }
  }
  return rows;
}

export async function check() {
  return findingsOf(await runSelected(modes));
}

if (import.meta.main) await main(async () => findingsOf(await runSelected(process.argv[2] ? [process.argv[2]] : modes)));
