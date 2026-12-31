var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { mkdirSync, renameSync, writeFileSync, writeSync } from "../io/sinks/files.js";
import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { createHash, randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const TS = /\.[cm]?tsx?$/;
const RELATIVE = /^\.\.?\//;
const [, , file, transpiled, cpuFd] = process.argv;
const require = createRequire(import.meta.url);
const { version } = require("typescript/package.json");
const readTranspiled = (path) => {
    try {
        return readSnapshot(fileText(path, "utf8"));
    }
    catch {
        return undefined;
    }
};
const transpile = (name, text) => {
    const ts = require("typescript");
    return ts.transpileModule(text, {
        fileName: name,
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
};
const TRANSPILE_OPTIONS_ID = "esnext-es2022-react-jsx-interop";
const javascriptOf = (name) => {
    const text = readSnapshot(fileText(name, "utf8"));
    if (transpiled === undefined)
        return transpile(name, text);
    const key = createHash("sha256").update(JSON.stringify([TRANSPILE_OPTIONS_ID, version, extname(name), text])).digest("hex");
    const kept = join(transpiled, `${key}.js`);
    const known = readTranspiled(kept);
    if (known !== undefined)
        return known;
    const output = transpile(name, text);
    try {
        mkdirSync(transpiled, { recursive: true });
        const temp = `${kept}.${randomUUID()}.tmp`;
        writeFileSync(temp, output);
        renameSync(temp, kept);
    }
    catch (cause) {
        process.stderr.write(`Warden could not keep the JavaScript for ${name}, so the next load repeats the work: ${String(cause)}\n`);
    }
    return output;
};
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
        return { format: "module", source: javascriptOf(fileURLToPath(url)), shortCircuit: true };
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
if (file === undefined)
    throw new Error("module-loader needs the absolute path of the module to load");
if (cpuFd !== undefined) {
    process.on("exit", () => {
        const { user, system } = process.cpuUsage();
        writeSync(Number(cpuFd), `\n${(user + system) / 1000}`);
    });
}
const exported = await import(__rewriteRelativeImportExtension(pathToFileURL(file).href));
const RESULT_FD = 3;
const result = Buffer.from(JSON.stringify(exportsAsData({ ...exported })));
for (let at = 0; at < result.length;)
    at += writeSync(RESULT_FD, result, at);
process.exit(0);
