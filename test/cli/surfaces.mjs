import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";

function commands(program, prefix = []) {
  const names = program._actionHandler ? [prefix.join(" ") || "<root>"] : [];
  return names.concat(program.commands.flatMap(child => commands(child, [...prefix, child.name()])));
}

function routes() {
  const path = "web/app/views/pages.js";
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
  const registry = source.statements.filter(ts.isVariableStatement).flatMap(s => [...s.declarationList.declarations])
    .find(d => d.name.getText(source) === "PAGES")?.initializer;
  if (!registry || !ts.isObjectLiteralExpression(registry)) throw new Error("Cannot read dashboard pages");
  return registry.properties.map(property => {
    if (!ts.isPropertyAssignment(property) || !property.name.text) throw new Error("Unresolved dashboard page");
    return property.name.text;
  });
}

const app = mkdtempSync(join(tmpdir(), "warden-surfaces-"));
try {
  symlinkSync(resolve("node_modules"), join(app, "node_modules"));
  symlinkSync(resolve("package.json"), join(app, "package.json"));
  execFileSync("node_modules/.bin/tsc", ["--outDir", app], { stdio: ["ignore", "inherit", "inherit"] });
  const { createProgram } = await import(join(app, "src/cli/program.js"));
  const program = createProgram(join(app, "src/cli/main.js"), new AbortController().signal);
  console.log(JSON.stringify({ commands: commands(program), routes: routes() }));
} finally {
  rmSync(app, { recursive: true, force: true });
}
