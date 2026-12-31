import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { defineConfig, rolldown } from "rolldown";

// Command packs can be copied out of an installation. Bundle only the operations
// each pack uses, including RxJS, inside its signed directory.
const entries = {
  "e2e-coverage": [
    "fileBytes", "fileText", "linkStatus", "linkTarget", "pathExists", "processText", "rmSync", "snapshot", "temporaryDirectory",
  ],
  "folder-contents": [
    "directoryItems", "existingLinkStatus", "firstValueFrom", "openFile", "snapshot",
  ],
  "generators": [
    "fileText", "pathExists", "pathStatus", "processText", "shellResult", "snapshot",
  ],
  "idempotency": [
    "propertyCases",
  ],
  "proofs": [
    "propertyCases", "canonicalPath", "directoryItems", "fileText", "linkStatus", "pathExists", "processText",
    "snapshot",
  ],
  "review": [
    "canonicalPath", "directoryItems", "existingLinkStatus", "fileBytes", "fileCopy", "fileText",
    "linkStatus", "mkdirSync", "monotonicTime", "pathExists", "processResult", "processText",
    "renameSync", "rmSync", "snapshot", "symlinkSync", "temporaryDirectory", "unlinkSync",
    "writeFileSync",
  ],
  "tla": [
    "canonicalPath", "directoryNames", "fileBytes", "linkStatus", "processText", "rmSync",
    "snapshot", "temporaryDirectory", "writeFileSync",
  ],
};

const operations = [
  "src/io/sources/async-files.ts",
  "src/io/sources/paths.ts",
  "src/io/bridges/snapshot.ts",
  "src/io/sources/process-output.ts",
  "src/io/sources/file-contents.ts",
  "src/io/sinks/files.ts",
  "src/io/copy.ts",
  "src/property-cases.ts",
  "src/runner/sources/clock.ts",
];

const packBundles = Object.entries(entries).map(([pack, names]) => ({
  input: "warden:pack-io",
  platform: "neutral",
  resolve: { mainFields: ["module", "main"], conditionNames: ["import", "es2015", "default"] },
  external: /^node:/,
  plugins: [{
    name: "pack-io",
    resolveId(id) {
      if (id === "warden:pack-io" || id === "warden:operations") return id;
    },
    load(id) {
      if (id === "warden:pack-io") return `export { ${names.join(", ")} } from "warden:operations";`;
      if (id === "warden:operations") return [
        'export { firstValueFrom } from "rxjs";',
        ...operations.map((file) => `export * from ${JSON.stringify(resolve(file))};`),
      ].join("\n");
    },
  }],
  output: { file: `packs/${pack}/dist/io.js`, format: "esm", minify: true },
}));

// Each sandbox starts a new process. Reading the linter, the TypeScript parser, and
// RxJS from one file each is faster than loading them from hundreds. TypeScript stays
// outside, because it is one file already and the pack checks share it.
const lintTools = {
  input: "warden:lint-tools",
  platform: "node",
  external: /^typescript(\/|$)/,
  plugins: [{
    name: "lint-tools",
    resolveId(id) {
      if (id === "warden:lint-tools") return id;
    },
    load(id) {
      if (id === "warden:lint-tools") return [
        'export { Linter } from "eslint/universal";',
        'export * as parser from "@typescript-eslint/parser";',
        'export { parse } from "espree";',
      ].join("\n");
    },
  }],
  output: { file: "sandbox-dist/lint.cjs", format: "cjs", minify: true },
};

const sandboxIo = {
  input: "src/adapters/sandbox-io.ts",
  platform: "neutral",
  resolve: { mainFields: ["module", "main"], conditionNames: ["import", "es2015", "default"] },
  external: /^node:/,
  output: { file: "sandbox-dist/sandbox-io.js", format: "esm", minify: true },
};

const bundles = defineConfig([...packBundles, lintTools, sandboxIo]);

export default bundles;

// Verify the signed artifacts without rewriting them.
if (import.meta.main) {
  for (const { output, ...options } of bundles) {
    const bundle = await rolldown(options);
    try {
      const generated = await bundle.generate(output);
      if (generated.output.length !== 1 || generated.output[0].code !== await readFile(output.file, "utf8")) {
        throw new Error(`Stale bundle: ${output.file}`);
      }
    } finally {
      await bundle.close();
    }
  }
}
