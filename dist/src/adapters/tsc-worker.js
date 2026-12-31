var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { workerRequests } from "./sources/worker-requests.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { threadCpuTime } from "../runner/sources/clock.js";
import ts from "typescript";
const { readTscConfig, TscConfigError } = await import(__rewriteRelativeImportExtension(new URL(`./tsc-config${extname(fileURLToPath(import.meta.url))}`, import.meta.url).href));
const isTypeParameters = (value) => Array.isArray(value);
const typeParametersOf = (node) => "typeParameters" in node && (node.typeParameters === undefined || isTypeParameters(node.typeParameters)) ? node.typeParameters : undefined;
const parameterNames = (file) => {
    const out = [];
    const visit = (node) => {
        if (ts.isParameter(node))
            out.push([node.name.getStart(file), node.name.end]);
        const types = typeParametersOf(node);
        if (types !== undefined)
            out.push([types.pos - 1, types.end]);
        if (ts.isInferTypeNode(node))
            out.push([node.getStart(file), node.end]);
        ts.forEachChild(node, visit);
    };
    visit(file);
    return out;
};
const atParameter = ({ file, start }) => file !== undefined && start !== undefined && parameterNames(file).some(([from, to]) => start >= from && start < to);
const registry = ts.createDocumentRegistry();
export const parseKey = (options) => registry.getKeyForCompilationSettings(options);
const programOf = (config, host) => ts.createProgram({
    rootNames: config.fileNames,
    options: config.options,
    host,
    ...(config.projectReferences === undefined ? {} : { projectReferences: config.projectReferences }),
    configFileParsingDiagnostics: ts.getConfigFileParsingDiagnostics(config),
});
let reusedFor = "";
const parsed = new Map();
const check = ({ cwd, project, parameterCodes, lockedConfig, includeProgramSize }) => {
    const format = (ds) => ts.formatDiagnostics(ds, { getCanonicalFileName: (f) => f, getCurrentDirectory: () => cwd, getNewLine: () => "\n" });
    let parsedConfig;
    try {
        parsedConfig = readTscConfig(ts, cwd, project, { locked: lockedConfig });
    }
    catch (cause) {
        if (!(cause instanceof TscConfigError))
            throw cause;
        return { stdout: "", code: 2, parameters: [], roots: 0, configError: { file: cause.file, message: cause.message } };
    }
    const { config, fatal } = parsedConfig;
    if (config === undefined)
        return { stdout: format(fatal === undefined ? [] : [fatal]), code: 1, parameters: [], roots: 0 };
    const key = parseKey(config.options);
    if (key !== reusedFor) {
        parsed.clear();
        reusedFor = key;
    }
    const host = ts.createCompilerHost(config.options);
    const read = host.getSourceFile;
    host.getCurrentDirectory = () => cwd;
    host.getSourceFile = (fileName, version, onError, create) => {
        if (!fileName.includes("/node_modules/"))
            return read(fileName, version, onError, create);
        const text = host.readFile(fileName);
        const at = `${fileName}\0${JSON.stringify(version)}`;
        const hit = parsed.get(at);
        if (hit !== undefined && hit.text === text)
            return hit.file;
        const file = read(fileName, version, onError, create);
        if (file !== undefined && text !== undefined)
            parsed.set(at, { text, file });
        return file;
    };
    const program = programOf(config, host);
    const all = program.getConfigFileParsingDiagnostics().filter((diagnostic) => diagnostic.code !== 18003);
    const fromConfig = all.length;
    all.push(...program.getSyntacticDiagnostics());
    if (all.length === fromConfig) {
        all.push(...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics());
        if (all.length === fromConfig)
            all.push(...program.getSemanticDiagnostics());
    }
    const diagnostics = ts.sortAndDeduplicateDiagnostics(all);
    const files = includeProgramSize ? program.getSourceFiles().map((f) => `${f.fileName}\n`).join("") : "";
    const parameters = diagnostics.filter((d) => parameterCodes.includes(d.code) && atParameter(d)).map((d) => format([d]).slice(0, format([d]).indexOf("): ") + 1));
    return { stdout: format(diagnostics) + files, roots: program.getRootFileNames().length, code: diagnostics.some((d) => d.category === ts.DiagnosticCategory.Error) ? 1 : 0, parameters };
};
workerRequests().subscribe(({ request, reply }) => {
    const start = readSnapshot(threadCpuTime());
    const checked = check(request);
    reply({ ...checked, cpuMs: readSnapshot(threadCpuTime()) - start });
});
