import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const wardenRoot = resolve(import.meta.dirname, "../..");

it("the committed bundles match a fresh build, so the sandbox runs the code and tool versions in this checkout", { timeout: 60_000 }, () => {
  expect(() => execFileSync("node", ["rolldown.config.mjs"], { cwd: wardenRoot, stdio: "pipe" })).not.toThrow();
});

const LIST_LOADED_FILES = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from "node:module";
  const urls = [];
  registerHooks({ load: (url, context, next) => { urls.push(url); return next(url, context); } });
  process.on("exit", () => process.stderr.write("LOADED " + JSON.stringify(urls) + "\\n"));
`)}`;

it.each(["src/adapters/sandbox-child.ts", "dist/src/adapters/sandbox-child.js"])("%s lints from its bundles, not from hundreds of ESLint, parser, and RxJS files", { timeout: 60_000 }, (child) => {
  const file = join(wardenRoot, "packs/architecture/eslint.js");
  const entry = { file, real: file, name: "world-modules", namespace: "architecture", guardrail: "architecture-world-modules", implementation: "eslint:architecture/world-modules", packFile: "pack.yaml", pointer: "" };
  const job = { kind: "eslint", root: "/project", entries: [entry], config: [{ files: ["**/*.ts"], rules: { "architecture/world-modules": ["error", { practice: "p", statement: "s", settings: { world: ["node:fs"] } }] } }], texts: { "src/a.ts": 'import { readFileSync } from "node:fs";\nexport const read = (path: string): string => readFileSync(path, "utf8");\n' } };
  const run = spawnSync("node", ["--import", LIST_LOADED_FILES, join(wardenRoot, child)], { input: `${JSON.stringify({ tag: "t", job })}\n`, stdio: ["pipe", "ignore", "pipe", "pipe"], encoding: "utf8" });
  expect(JSON.parse(String(run.output[3]).slice(2))).toMatchObject({ done: { results: [{ messages: [{ ruleId: "architecture/world-modules" }] }] } });
  const loaded: string[] = JSON.parse(/^LOADED (.*)$/m.exec(run.stderr)?.[1] ?? "[]");
  expect(loaded.filter((url) => url.includes("/sandbox-dist/")).map((url) => url.split("/").at(-1)).sort()).toEqual(["lint.cjs", "sandbox-io.js"]);
  expect(loaded.filter((url) => url.includes("/node_modules/")).map((url) => url.split("/node_modules/")[1])).toEqual(["typescript/lib/typescript.js"]);
});
