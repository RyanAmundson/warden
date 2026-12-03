import { fileText, snapshot as readSnapshot, writeFileSync } from "./dist/io.js";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { directBodyAssertion } from "./vitest-result.js";

const [file, request, output] = process.argv.slice(2);
const { group } = JSON.parse(readSnapshot(fileText(request, "utf8")));
const fromProject = createRequire(join(process.cwd(), "package.json"));
// Match Vitest CLI initialization before the project config reads its environment.
process.env.TEST = "true";
process.env.VITEST = "true";
process.env.NODE_ENV ??= "test";
const { createVitest } = await import(pathToFileURL(fromProject.resolve("vitest/node")).href);
const ctx = await createVitest("test", { watch: false, run: true, maxWorkers: 2, includeTaskLocation: true, reporters: ["default"] });
const identity = (test) => [test.project.name, test.id, test.fullName];

const errorRecord = (error) => ({ name: error.name ?? "Error", message: error.message ?? String(error) });

function runErrors({ testModules, unhandledErrors }) {
  return [...unhandledErrors, ...testModules.flatMap((module) =>
    [module, ...module.children.allSuites()].flatMap((suite) => suite.errors()))].map(errorRecord);
}

async function collect() {
  const result = await ctx.collect([file]);
  const errors = runErrors(result);
  if (errors.length) throw new Error(errors.map((error) => error.message).join("\n"));
  return result.testModules.filter((module) => module.moduleId === resolve(file)).flatMap((module) =>
    [...module.children.allTests()].filter((test) => test.result().state !== "skipped").map(identity));
}

async function run() {
  await ctx.standalone();
  const specs = await ctx.globTestSpecifications([file]);
  const selected = specs.filter((spec) => spec.moduleId === resolve(file) && group.some(([project]) => project === spec.project.name));
  const requests = selected.map((spec) => spec.project.createSpecification(spec.moduleId, {
    testIds: group.filter(([project]) => project === spec.project.name).map(([, id]) => id),
  }, spec.pool));
  const result = await ctx.runTestSpecifications(requests);
  return grade(result);
}

function grade(result) {
  const ran = result.testModules.flatMap((module) => [...module.children.allTests()]).filter((test) => test.result().state !== "skipped");
  const errors = runErrors(result);
  const assertions = [];
  const sources = new Map();
  for (const test of ran) {
    const outcome = test.result();
    if (outcome.state === "passed") continue;
    const failures = outcome.errors ?? [];
    const other = failures.filter((error) => !directBodyAssertion(test, error, sources));
    if (failures.length > other.length) assertions.push(identity(test));
    if (!failures.length) other.push(new Error("Vitest did not report a completed case"));
    errors.push(...other.map((error) => ({ ...errorRecord(error), case: identity(test) })));
  }
  const outcome = assertions.length ? "assertion-failed" : errors.length ? "inconclusive" : "passed";
  return { cases: ran.map(identity), assertions, errors, outcome };
}

try {
  const result = group ? await run() : { cases: await collect(), outcome: "collected" };
  writeFileSync(output, JSON.stringify(result), { flag: "wx" });
  if (["assertion-failed", "inconclusive"].includes(result.outcome)) process.exitCode = 1;
} catch (cause) {
  writeFileSync(output, JSON.stringify({ cases: [], assertions: [], errors: [errorRecord(cause)], outcome: "inconclusive" }), { flag: "wx" });
  process.exitCode = 1;
} finally {
  await ctx.close();
}
