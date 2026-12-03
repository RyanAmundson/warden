import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const cli = resolve(import.meta.dirname, "../../bin/warden.js");

const MAKE = `import { readFileSync, writeFileSync } from "node:fs";
const want = "hello\\n";
if (!process.argv.includes("--check")) writeFileSync("gen/greeting.txt", want);
else if (readFileSync("gen/greeting.txt", "utf8") !== want) { console.error("gen/greeting.txt is stale"); process.exit(1); }
`;

const region = (body: string, hash = createHash("sha256").update(body).digest("hex")): string =>
  `export const before = 1;\n// warden:generated-begin table sha256:${hash}\n${body}// warden:generated-end table\n`;

const TABLE = "export const table = [1, 2, 3];\n";

it("reports a hand edit to a generator's output and passes once the generator reruns", () => {
  const root = mkdtempSync(join(tmpdir(), "warden-generators-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, stdio: "pipe" });
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
  const write = (file: string, text: string) => writeFileSync(join(root, file), text);
  const failures = (tier: string, rule: string): { message: string }[] => {
    const r = run("check", "--tier", tier, "--base", "main", "--rule", rule, "--format", "json");
    return (JSON.parse(r.stdout) as { failures: { message: string }[] }).failures;
  };
  try {
    git("init", "-q", "-b", "main");
    mkdirSync(join(root, ".warden"));
    mkdirSync(join(root, "gen"));
    mkdirSync(join(root, "src"));
    write(".warden/config.yaml", `project: generators-fixture
base: main
packs:
  - id: generators
    paths: []
    settings:
      generators:
        - { name: greeting, paths: ["gen/*.txt"], check: "node gen/make.mjs --check", fix: "node gen/make.mjs" }
        - { name: table, fix: "npm run generate:table" }
tierBudgetMs: { edit: 5000, commit: 30000, boundary: 120000 }
loopBreakerRepeats: 3
bench: { baseFiles: 1, maxFiles: 4, minMarginalMs: 1000 }
`);
    write("gen/make.mjs", MAKE);
    write("gen/greeting.txt", "hello\n");
    write("src/table.ts", region(TABLE));
    write("src/stale.ts", region("stale\n", "0".repeat(64)));
    const compiled = run("compile");
    expect(compiled.status, compiled.stderr + compiled.stdout).toBe(0);
    git("add", ".");
    git("commit", "-qm", "Add generated outputs");
    git("checkout", "-qb", "edit-outputs");

    const snapshot = run("audit", "--tier", "edit", "--snapshot-pack", "generators", "--format", "json");
    expect(JSON.parse(snapshot.stdout).failures).toMatchObject([{ guardrail: "warden-generated-region-digest", message: expect.stringContaining("src/stale.ts") }]);

    write("gen/greeting.txt", "hello, by hand\n");
    const drifted = failures("boundary", "warden-generator-outputs");
    expect(drifted).toHaveLength(1);
    expect(drifted[0]?.message).toContain("gen/greeting.txt differs from what generator greeting produces");
    expect(drifted[0]?.message).toContain("Next action: run `node gen/make.mjs`");

    const combined = run("audit-packs", "--base", "main");
    expect(combined.status).toBe(0);
    expect(combined.stdout).toContain("generators · edit");
    expect(combined.stdout).toContain("src/stale.ts");
    expect(combined.stdout).toContain("generators · boundary");
    expect(combined.stdout).toContain("gen/greeting.txt differs");

    execFileSync(process.execPath, ["gen/make.mjs"], { cwd: root });
    write("gen/extra.txt", "a new owned file the check accepts\n");
    expect(failures("boundary", "warden-generator-outputs")).toEqual([]);

    rmSync(join(root, "gen/greeting.txt"));
    expect(failures("boundary", "warden-generator-outputs")[0]?.message).toContain("gen/extra.txt, gen/greeting.txt differ from what generator greeting produces");
    execFileSync(process.execPath, ["gen/make.mjs"], { cwd: root });

    write("src/table.ts", region("export const table = [1, 2, 3, 4];\n", createHash("sha256").update(TABLE).digest("hex")));
    const edited = failures("edit", "warden-generated-regions");
    expect(edited).toHaveLength(1);
    expect(edited[0]?.message).toContain("src/table.ts:3: the generated region table no longer matches the hash its generator wrote");
    expect(edited[0]?.message).toContain("Next action: run `npm run generate:table`");

    write("src/table.ts", region("export const table = [1, 2, 3, 4];\n"));
    expect(failures("edit", "warden-generated-regions")).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

it("reports region markers that do not pair up, and ignores marker text outside a comment", async () => {
  const { regionFindings } = await import(resolve(import.meta.dirname, "../../packs/generators/check.js")) as { regionFindings: (file: string, text: string, generators: { name: string; fix: string }[]) => string[] };
  const generators = [{ name: "table", fix: "npm run generate:table" }];
  expect(regionFindings("a.ts", "# warden:generated-begin table\nx\n", generators)).toEqual([
    "a.ts:1: the generated region table has no sha256:<hash> on its begin marker. Next action: run `npm run generate:table` instead of editing the region by hand.",
    "a.ts:1: the generated region table has no warden:generated-end table marker. Next action: run `npm run generate:table` instead of editing the region by hand.",
  ]);
  expect(regionFindings("a.ts", "<!-- warden:generated-end other -->\n", generators)).toEqual([
    "a.ts:1: the generated region other ends here but does not begin above. Next action: rerun generator other, and declare it under the generators setting of the generators pack in .warden/config.yaml so Warden can name its command.",
  ]);
  expect(regionFindings("a.ts", 'const s = "// warden:generated-begin table";\n', generators)).toEqual([]);
  expect(regionFindings("a.json", '  "warden:generated-begin table",\n', generators)).toEqual([]);
  const body = "x\n";
  const hash = createHash("sha256").update(body).digest("hex");
  expect(regionFindings("a.md", `<!-- warden:generated-begin table sha256:${hash}-->\n${body}<!-- warden:generated-end table-->\n`, generators)).toEqual([]);
});

it("keeps every generator's finding and fix command when check output is long", async () => {
  const { outputFindings, printed } = await import(resolve(import.meta.dirname, "../../packs/generators/check.js")) as {
    outputFindings: (files: string[], generators: object[], run: (command: string) => object) => { findings: string[]; output: string[] };
    printed: (result: { findings: string[]; output?: string[] }) => string[];
  };
  const generators = ["a", "b", "c"].map((name) => ({ name, paths: [`${name}.txt`], check: `check-${name}`, fix: `fix-${name}` }));
  const noisy = () => ({ status: 1, stdout: Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"), stderr: "" });
  const lines = printed(outputFindings(["a.txt", "b.txt", "c.txt"], generators, noisy));
  expect(lines.length).toBeLessThanOrEqual(20);
  for (const name of ["a", "b", "c"]) expect(lines.some((l) => l.includes(`Next action: run \`fix-${name}\``))).toBe(true);
  const many = printed({ findings: Array.from({ length: 25 }, (_, i) => `finding ${i}`) });
  expect(many).toHaveLength(20);
  expect(many.at(-1)).toBe("6 more findings are not shown. Next action: fix the findings above, then run warden check again.");
});
