import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { admit } from "../src/compiler/bench.js";
import { wardenVersion } from "../src/compiler/compile.js";
import { runExamples } from "../src/compiler/examples.js";
import { loadRecords } from "../src/records/load.js";
import { missingTools } from "../src/runner/needs.js";

const wardenRoot = resolve(import.meta.dirname, "..");
const ADMISSION_MS = 300_000;

it.for(readdirSync(join(wardenRoot, "packs")))("bundled pack %s passes admission, because a project's compile trusts it", { timeout: ADMISSION_MS }, async (pack, ctx) => {
  const root = await mkdtemp(join(tmpdir(), `warden-${pack}-admission-`));
  try {
    await mkdir(join(root, ".warden"), { recursive: true });
    await writeFile(join(root, ".warden/config.yaml"), ["project: admission", "base: main", "packs:", `  - id: ${pack}`, '    paths: ["**/*"]', "tierBudgetMs: { edit: 1000, commit: 2000, boundary: 5000 }", "loopBreakerRepeats: 3", ""].join("\n"));
    const set = await loadRecords(root, wardenRoot);
    expect(await runExamples(set)).toEqual([]);
    const tools = set.packs.flatMap((p) => p.practices.flatMap((x) => x.guardrails.flatMap(missingTools)));
    expect(await admit(set, await wardenVersion(wardenRoot))).toEqual({ findings: [], notices: [] });
    ctx.skip(tools.length > 0, `not admitted in full: this machine lacks ${[...new Set(tools)].join(", ")}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
