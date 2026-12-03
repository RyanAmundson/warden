import { resolve } from "node:path";
import { defineConfig } from "rolldown";

// Command packs can be copied out of an installation. Bundle only the operations
// each pack uses, including RxJS, inside its signed directory.
const entries = {
  "folder-contents": [
    "directoryItems", "existingLinkStatus", "firstValueFrom", "openFile", "snapshot",
  ],
  "generators": [
    "fileText", "pathExists", "pathStatus", "processText", "shellResult", "snapshot",
  ],
  "idempotency": [
    "directoryItems", "snapshot",
  ],
  "proofs": [
    "canonicalPath", "directoryItems", "fileText", "linkStatus", "pathExists", "processText",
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
  "src/runner/sources/clock.ts",
];

export default defineConfig(Object.entries(entries).map(([pack, names]) => ({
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
})));
