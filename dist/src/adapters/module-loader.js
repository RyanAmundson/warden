var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { writeSync } from "../io/sinks/files.js";
import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
const TS = /\.[cm]?tsx?$/;
const RELATIVE = /^\.\.?\//;
const bundlerCandidates = (specifier) => {
    const withoutJs = specifier.replace(/\.[cm]?jsx?$/, "");
    const sourceExtension = specifier.endsWith(".mjs") ? ".mts" : specifier.endsWith(".cjs") ? ".cts" : ".ts";
    return [`${withoutJs}${sourceExtension}`, `${withoutJs}.tsx`, `${specifier}.ts`, `${specifier}.tsx`, `${specifier}.js`, `${specifier}/index.ts`, `${specifier}/index.tsx`, `${specifier}/index.js`];
};
registerHooks({
    resolve(specifier, context, next) {
        try {
            return next(specifier, context);
        }
        catch (cause) {
            if (!RELATIVE.test(specifier))
                throw cause;
            for (const candidate of bundlerCandidates(specifier)) {
                try {
                    return next(candidate, context);
                }
                catch {
                    continue;
                }
            }
            throw cause;
        }
    },
    load(url, context, next) {
        if (!url.startsWith("file:") || !TS.test(new URL(url).pathname))
            return next(url, context);
        const file = fileURLToPath(url);
        const { outputText } = ts.transpileModule(readSnapshot(fileText(file, "utf8")), {
            fileName: file,
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
        });
        return { format: "module", source: outputText, shortCircuit: true };
    },
});
const isCallable = (value) => typeof value === "function";
const walk = (value, path) => {
    if (path.has(value))
        return "[Circular]";
    const json = "toJSON" in value ? value.toJSON : undefined;
    if (isCallable(json)) {
        path.add(value);
        const serialized = exportsAsData(json.call(value), path);
        path.delete(value);
        return serialized;
    }
    path.add(value);
    const data = Array.isArray(value)
        ? value.map((item) => exportsAsData(item, path) ?? null)
        : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, exportsAsData(item, path)]).filter(([, item]) => item !== undefined));
    path.delete(value);
    return data;
};
const exportsAsData = (value, path = new Set()) => {
    if (typeof value === "function")
        return { $function: value.name ?? "" };
    if (typeof value === "bigint")
        return value.toString();
    if (typeof value !== "object" || value === null)
        return typeof value === "symbol" ? undefined : value;
    return walk(value, path);
};
const file = process.argv[2];
if (file === undefined)
    throw new Error("module-loader needs the absolute path of the module to load");
const exported = await import(__rewriteRelativeImportExtension(pathToFileURL(file).href));
const RESULT_FD = 3;
const result = Buffer.from(JSON.stringify(exportsAsData({ ...exported })));
for (let at = 0; at < result.length;)
    at += writeSync(RESULT_FD, result, at);
process.exit(0);
