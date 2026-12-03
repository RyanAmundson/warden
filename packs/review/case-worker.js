import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { assertionFailed } from "./vitest-result.js";

const [file, request, output] = process.argv.slice(2);
const { group } = JSON.parse(readFileSync(request, "utf8"));
const fromProject = createRequire(join(process.cwd(), "package.json"));
// Match Vitest CLI initialization before the project config reads its environment.
process.env.TEST = "true";
process.env.VITEST = "true";
process.env.NODE_ENV ??= "test";
const { createVitest } = await import(pathToFileURL(fromProject.resolve("vitest/node")).href);
const ctx = await createVitest("test", { watch: false, run: true, maxWorkers: 2, includeTaskLocation: true, reporters: ["default"] });
const identity = (test) => [test.project.name, test.id, test.fullName];

function checkErrors({ testModules, unhandledErrors }) {
  const errors = [...unhandledErrors, ...testModules.flatMap((module) =>
    [module, ...module.children.allSuites()].flatMap((suite) => suite.errors()))];
  if (!testModules.length || errors.length) throw new Error(errors[0]?.message ?? "Vitest collected no matching modules");
}

async function collect() {
  const result = await ctx.collect([file]);
  checkErrors(result);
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
  checkErrors(result);
  const ran = result.testModules.flatMap((module) => [...module.children.allTests()]).filter((test) => test.result().state !== "skipped");
  const sources = new Map();
  const failed = ran.filter((test) => test.result().state !== "passed");
  if (failed.some((test) => !assertionFailed(test, sources))) throw new Error("a selected case failed without a verified body assertion");
  return { cases: ran.map(identity), outcome: failed.length ? "assertion-failed" : "passed" };
}

try {
  const result = group ? await run() : { cases: await collect(), outcome: "collected" };
  writeFileSync(output, JSON.stringify(result), { flag: "wx" });
  // Only confirmed body assertions produce a negative result.
  if (result.outcome === "assertion-failed") process.exitCode = 1;
} finally {
  await ctx.close();
}
