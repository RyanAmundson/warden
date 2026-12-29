import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, matchesGlob, resolve } from "node:path";
import { fileBytes, fileText, linkStatus, linkTarget, pathExists, processText, rmSync, snapshot, temporaryDirectory } from "./dist/io.js";

function run(bin, args, extra = {}, report) {
  const result = snapshot(processText(bin, args, { encoding: "utf8", env: { ...process.env, ...extra }, maxBuffer: 16 * 1024 * 1024 }));
  if (result.error) throw result.error;
  if (result.status !== 0 && report && snapshot(pathExists(report))) {
    const { testResults } = JSON.parse(snapshot(fileText(report, "utf8")));
    const failures = testResults.flatMap(suite => suite.assertionResults.filter(test => test.status === "failed")
      .map(test => test.fullName + ": " + test.failureMessages.join(" ").slice(0, 500)));
    if (failures.length) throw new Error(failures.join("\n"));
  }
  if (result.status !== 0) throw new Error(`${bin} ${args[0]} failed: ${(result.stderr || result.stdout).slice(-2000)}`);
  return result.stdout;
}

function revision() {
  const files = run("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean).sort();
  const head = run("git", ["rev-parse", "HEAD"]).trim();
  const digest = createHash("sha256").update(head);
  for (const file of files) {
    const stat = snapshot(linkStatus(file));
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error("Cannot fingerprint " + file);
    digest.update(JSON.stringify([file, stat.mode, stat.size])).update(stat.isSymbolicLink() ? snapshot(linkTarget(file)) : snapshot(fileBytes(file)));
  }
  return { files, head, hash: digest.digest("hex") };
}

function execute(runner, files, scratch, events) {
  const report = join(scratch, "results.json");
  const env = { WARDEN_E2E_EVENTS: events };
  if (runner === "node") {
    run(process.execPath, ["--test", "--test-reporter=" + join(import.meta.dirname, "reporter.js"), "--test-reporter-destination=" + report, ...files], env);
    return JSON.parse(snapshot(fileText(report, "utf8")));
  }
  run(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--reporter=json", "--outputFile=" + report, ...files], env, report);
  const result = JSON.parse(snapshot(fileText(report, "utf8")));
  if (!result.success) throw new Error("Vitest failed");
  return result.testResults.flatMap(suite => suite.assertionResults.map(test => ({
    file: suite.name, name: test.fullName.trim(), passed: test.status === "passed",
  })));
}

function validateSettings(settings) {
  const { inventory, suites, journeys, runner } = settings;
  if (!inventory || !suites?.length || !journeys?.length || !runner) throw new Error("Configure inventory, runner, suites and journeys for e2e-coverage");
}

function discover({ inventory, suites }, before) {
  if (!before.files.includes(inventory)) throw new Error("Missing project inventory " + inventory);
  const { commands, routes } = JSON.parse(run(process.execPath, [inventory]));
  if (![commands, routes].every(list => Array.isArray(list) && list.every(item => typeof item === "string" && item.trim())) || !commands.length && !routes.length) {
    throw new Error("Inventory must return registered commands and routes with at least one entry");
  }
  const files = before.files.filter(file => suites.some(glob => matchesGlob(file, glob)));
  if (!files.length) throw new Error("No end-to-end test files discovered");
  return { files, commands, routes };
}

function validateTests(files, tests, missing) {
  for (const file of files) {
    if (!tests.some(test => resolve(test.file) === resolve(file))) missing.push("No tests executed in " + file);
  }
  const names = new Set();
  for (const test of tests) {
    if (!test.passed || names.has(test.name)) missing.push("Failed, skipped or ambiguous test: " + test.name);
    names.add(test.name);
  }
  if (!tests.length) throw new Error("No end-to-end tests executed");
  return names;
}

function commandName(commands, command, test) {
  if (!Array.isArray(command) || command.includes("--help") || command.includes("-h")) throw new Error("Expected command execution in " + test);
  const path = commands.filter(name => name.split(" ").every((word, i) => word === command[i])).sort((a, b) => b.length - a.length)[0];
  if (path) return path;
  if (!command.length && commands.includes("<root>")) return "<root>";
  throw new Error("Unregistered command: " + command.join(" "));
}

function observations(events, names, inventory) {
  const { commands, routes } = inventory;
  if (!snapshot(pathExists(events))) throw new Error("No command or route evidence was recorded");
  const seen = new Set();
  const observed = new Set();
  for (const line of snapshot(fileText(events, "utf8")).trim().split("\n")) {
    const { test, command, route } = JSON.parse(line);
    if (!names.has(test)) throw new Error("Observation outside a completed test: " + test);
    if (command) {
      seen.add("command " + commandName(commands, command, test));
    } else if (routes.includes(route)) seen.add("route " + route);
    else throw new Error("Missing command or route for " + test);
    observed.add(test);
  }
  return { seen, observed };
}

function check(settings, scratch) {
  const { runner, journeys } = settings;
  validateSettings(settings);
  const before = revision();
  const inventory = discover(settings, before);
  const { files, commands, routes } = inventory;
  const events = join(scratch, "events.jsonl");
  const tests = execute(runner, files, scratch, events);
  if (revision().hash !== before.hash) throw new Error("Project changed during end-to-end execution");
  const missing = [];
  const names = validateTests(files, tests, missing);
  const { seen, observed } = observations(events, names, inventory);
  for (const name of journeys) if (!observed.has(name)) missing.push("journey " + name);
  for (const name of commands) if (!seen.has("command " + name)) missing.push("command " + name);
  for (const name of routes) if (!seen.has("route " + name)) missing.push("route " + name);
  if (missing.length) throw new Error("Missing E2E coverage: " + missing.join(", "));
  console.log(JSON.stringify({ head: before.head, hash: before.hash, tests: tests.length, journeys, commands, routes }));
}

const scratch = snapshot(temporaryDirectory(join(tmpdir(), "warden-coverage-")));
try {
  check(JSON.parse(process.env.WARDEN_SETTINGS || "{}"), scratch);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
