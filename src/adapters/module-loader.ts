import { writeSync } from "../io/sinks/files.ts";
import { fileText } from "../io/sources/file-contents.ts";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.ts";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const TS = /\.[cm]?tsx?$/;
const RELATIVE = /^\.\.?\//;

const bundlerCandidates = (specifier: string): string[] => {
  const withoutJs = specifier.replace(/\.[cm]?jsx?$/, "");
  const sourceExtension = specifier.endsWith(".mjs") ? ".mts" : specifier.endsWith(".cjs") ? ".cts" : ".ts";
  return [`${withoutJs}${sourceExtension}`, `${withoutJs}.tsx`, `${specifier}.ts`, `${specifier}.tsx`, `${specifier}.js`, `${specifier}/index.ts`, `${specifier}/index.tsx`, `${specifier}/index.js`];
};

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (cause) {
      if (!RELATIVE.test(specifier)) throw cause;
      for (const candidate of bundlerCandidates(specifier)) {
        try {
          return next(candidate, context);
        } catch {
          continue;
        }
      }
      throw cause;
    }
  },
  load(url, context, next) {
    if (!url.startsWith("file:") || !TS.test(new URL(url).pathname)) return next(url, context);
    const file = fileURLToPath(url);
    const { outputText } = ts.transpileModule(readSnapshot(fileText(file, "utf8")), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

const isCallable = (value: unknown): value is (...args: unknown[]) => unknown => typeof value === "function";

const walk = (value: object, path: Set<object>): unknown => {
  if (path.has(value)) return "[Circular]";
  const json: unknown = "toJSON" in value ? value.toJSON : undefined;
  if (isCallable(json)) {
    path.add(value);
    const serialized = exportsAsData(json.call(value), path);
    path.delete(value);
    return serialized;
  }
  path.add(value);
  const data = Array.isArray(value)
    ? value.map((item: unknown) => exportsAsData(item, path) ?? null)
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, exportsAsData(item, path)]).filter(([, item]) => item !== undefined));
  path.delete(value);
  return data;
};

const exportsAsData = (value: unknown, path = new Set<object>()): unknown => {
  if (typeof value === "function") return { $function: value.name ?? "" };
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object" || value === null) return typeof value === "symbol" ? undefined : value;
  return walk(value, path);
};

const file = process.argv[2];
if (file === undefined) throw new Error("module-loader needs the absolute path of the module to load");
const exported: Record<string, unknown> = await import(pathToFileURL(file).href);
const RESULT_FD = 3;
const result = Buffer.from(JSON.stringify(exportsAsData({ ...exported })));
for (let at = 0; at < result.length; ) at += writeSync(RESULT_FD, result, at);
process.exit(0);
