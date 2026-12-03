import { resolve } from "node:path";
import { defineConfig } from "rolldown";

// Command packs can be copied out of an installation. Bundle only the operations
// each pack uses, including RxJS, inside its signed directory.
const entries = {
  "folder-contents": [
    "directoryItems",
    "existingLinkStatus",
    "firstValueFrom",
    "openFile",
    "snapshot"
  ],
  "generators": [
    "fileText",
    "pathExists",
    "pathStatus",
    "processText",
    "shellResult",
    "snapshot"
  ],
  "idempotency": [
    "directoryItems",
    "snapshot"
  ],
  "proofs": [
    "canonicalPath",
    "directoryItems",
    "fileText",
    "linkStatus",
    "pathExists",
    "processText",
    "snapshot"
  ],
  "review": [
    "canonicalPath",
    "directoryItems",
    "existingLinkStatus",
    "fileBytes",
    "fileCopy",
    "fileText",
    "linkStatus",
    "mkdirSync",
    "monotonicTime",
    "pathExists",
    "processResult",
    "processText",
    "renameSync",
    "rmSync",
    "snapshot",
    "symlinkSync",
    "temporaryDirectory",
    "unlinkSync",
    "writeFileSync"
  ],
  "tla": [
    "canonicalPath",
    "directoryNames",
    "fileBytes",
    "linkStatus",
    "processText",
    "rmSync",
    "snapshot",
    "temporaryDirectory",
    "writeFileSync"
  ]
};

const modules = {
  "openFile": "src/io/sources/async-files",
  "firstValueFrom": "rxjs",
  "existingLinkStatus": "src/io/sources/paths",
  "snapshot": "src/io/bridges/snapshot",
  "directoryItems": "src/io/sources/paths",
  "shellResult": "src/io/sources/process-output",
  "processText": "src/io/sources/process-output",
  "pathExists": "src/io/sources/paths",
  "pathStatus": "src/io/sources/paths",
  "fileText": "src/io/sources/file-contents",
  "canonicalPath": "src/io/sources/paths",
  "linkStatus": "src/io/sources/paths",
  "writeFileSync": "src/io/sinks/files",
  "mkdirSync": "src/io/sinks/files",
  "rmSync": "src/io/sinks/files",
  "symlinkSync": "src/io/sinks/files",
  "unlinkSync": "src/io/sinks/files",
  "processResult": "src/io/sources/process-output",
  "temporaryDirectory": "src/io/sources/paths",
  "fileCopy": "src/io/sources/paths",
  "renameSync": "src/io/sinks/files",
  "fileBytes": "src/io/sources/file-contents",
  "monotonicTime": "src/runner/sources/clock",
  "directoryNames": "src/io/sources/paths"
};

export default defineConfig(Object.entries(entries).map(([pack, names]) => ({
  input: "warden:pack-io",
  platform: "neutral",
  resolve: { mainFields: ["module", "main"], conditionNames: ["import", "es2015", "default"] },
  external: /^node:/,
  plugins: [{
    name: "pack-io",
    resolveId(id) { if (id === "warden:pack-io") return id; },
    load(id) {
      if (id !== "warden:pack-io") return;
      return names.map((name) => {
        const module = modules[name];
        const target = module === "rxjs" ? module : resolve(module + ".ts");
        return `export { ${name} } from ${JSON.stringify(target)};`;
      }).join("\n");
    },
  }],
  output: { file: `packs/${pack}/dist/io.js`, format: "esm", minify: true },
})));
