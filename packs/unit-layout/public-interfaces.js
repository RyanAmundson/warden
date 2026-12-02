import { posix } from "node:path";

const directoriesIn = (files) => {
  const directories = new Set(["/"]);
  for (const file of files.keys()) {
    for (let folder = posix.dirname(`/${file}`); !directories.has(folder); folder = posix.dirname(folder)) directories.add(folder);
  }
  return directories;
};

const compilerHostOf = ({ ts, read, key, ignoreCase }, files, directories) => {
  const lookup = (path) => files.get(key(posix.relative("/", path)));
  const readFile = (path) => {
    const file = lookup(path);
    return file === undefined ? undefined : read(file);
  };
  const host = {
    getSourceFile: (path, languageVersion) => {
      const source = readFile(path);
      return source === undefined ? undefined : ts.createSourceFile(path, source, languageVersion, true);
    },
    getDefaultLibFileName: () => "",
    writeFile: () => { throw new Error("Public interface checking does not emit files."); },
    getCurrentDirectory: () => "/",
    getCanonicalFileName: key,
    useCaseSensitiveFileNames: () => !ignoreCase,
    getNewLine: () => "\n",
    fileExists: (path) => lookup(path) !== undefined,
    readFile,
    directoryExists: (path) => directories.has(key(path)),
  };
  return { lookup, host };
};

const interfaceProgram = ({ ts, files, read, key, ignoreCase }, entries) => {
  const { lookup, host } = compilerHostOf({ ts, read, key, ignoreCase }, files, directoriesIn(files));
  const options = {
    allowJs: true, noLib: true, types: [], module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve,
  };
  const resolution = ts.createModuleResolutionCache("/", key, options);
  const program = ts.createProgram(entries.map((file) => `/${file}`), options, host);
  return { ts, lookup, host, options, resolution, program, checker: program.getTypeChecker() };
};

const wildcardsIn = (ts, source) => source.statements.filter((statement) =>
  ts.isExportDeclaration(statement) && statement.exportClause === undefined
  && statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier));

const wildcardTarget = ({ ts, host, options, program, resolution }, source, specifier) => {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return undefined;
  const { resolvedModule } = ts.resolveModuleName(specifier, source.fileName, options, host, resolution);
  return resolvedModule === undefined ? undefined : program.getSourceFile(resolvedModule.resolvedFileName);
};

const notesModuleFormat = ({ ts, program }, source, path, issues) => {
  if (!ts.isExternalModule(source) || source.statements.some((statement) => ts.isExportAssignment(statement) && statement.isExportEquals)) {
    issues.add(`${path} must use ES module exports. Use export {} for an empty public entry.`);
  }
  if (program.getSyntacticDiagnostics(source).length > 0) issues.add(`${path} has syntax errors.`);
};

const notesAmbiguousWildcards = ({ ts, program }, source, path, issues) => {
  for (const diagnostic of program.getSemanticDiagnostics(source)) {
    if (diagnostic.code !== 2308) continue;
    issues.add(`${path} has ambiguous wildcard exports. ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`);
  }
};

const visitorIn = (context, issues) => {
  const visited = new Set();
  const visit = (source) => {
    if (visited.has(source)) return;
    visited.add(source);
    const path = context.lookup(source.fileName);
    notesModuleFormat(context, source, path, issues);
    const wildcards = wildcardsIn(context.ts, source);
    for (const statement of wildcards) {
      const specifier = statement.moduleSpecifier.text;
      const target = wildcardTarget(context, source, specifier);
      if (target === undefined) {
        issues.add(`${path} cannot resolve wildcard export ${JSON.stringify(specifier)} to a regular project file.`);
        continue;
      }
      visit(target);
    }
    if (wildcards.length > 1) notesAmbiguousWildcards(context, source, path, issues);
  };
  return visit;
};

const exportsOf = (context, file) => {
  const entry = context.program.getSourceFile(`/${file}`);
  const issues = new Set();
  const visit = visitorIn(context, issues);
  visit(entry);
  const symbol = context.checker.getSymbolAtLocation(entry);
  const names = symbol === undefined ? [] : context.checker.getExportsOfModule(symbol).map((item) => item.getName());
  return { names: names.sort(), issues };
};

const interfaceFindings = (context, { markdownListLabels, entry, document, contents }) => {
  const { names, issues } = exportsOf(context, entry);
  const found = [...issues].map((message) => ({ file: entry, message, doThis: "Fix the public entry or its re-exports, then update Interfaces with the resulting public names." }));
  if (issues.size > 0) return found;
  const documented = new Set(markdownListLabels(contents, "Interfaces"));
  for (const name of names) {
    if (documented.has(name)) continue;
    found.push({
      file: document,
      message: `${entry} exports ${JSON.stringify(name)}, which Interfaces does not list.`,
      doThis: `Start a list item in the Interfaces section with ${JSON.stringify(name)} formatted as inline code.`,
    });
  }
  return found;
};

const entryFinding = (unit, entryPath, entry) => ({
  file: entry ?? "",
  message: `Unit ${unit.id} needs a regular public entry it owns at ${entryPath}.`,
  doThis: `Create ${entryPath} in Unit ${unit.id}, or set publicEntry to a file that the Unit owns and run warden compile.`,
});

const interfacesFinding = (unit, document) => ({
  file: document ?? "",
  message: `Unit ${unit.id} needs a regular document with an Interfaces section at ${unit.document}.`,
  doThis: `Add a level-two Interfaces heading to the Unit document at ${unit.document}.`,
});

const documentContents = ({ read, owners, regular, key }, unit) => {
  const document = regular.get(key(unit.document));
  return { document, contents: document === undefined || owners[document] !== unit.id ? "" : read(document) };
};

const preparedUnit = (context, unit) => {
  const entryPath = posix.join(unit.folder, unit.publicEntry);
  const entry = context.regular.get(context.key(entryPath));
  if (entry === undefined || context.owners[entry] !== unit.id) return { finding: entryFinding(unit, entryPath, entry) };
  const { document, contents } = documentContents(context, unit);
  if (!context.markdownSections(contents).includes("Interfaces")) return { finding: interfacesFinding(unit, document) };
  return { ready: { entry, document, contents } };
};

export const publicInterfaces = (input) => {
  const { files, nonRegular = [], read, markdownSections, markdownListLabels, unitStructure } = input;
  if (unitStructure === undefined) return [];
  const { units, ignoreCase, owners } = unitStructure;
  const declared = units.filter((unit) => unit.publicEntry !== undefined);
  if (declared.length === 0) return [];
  const key = (path) => ignoreCase ? path.normalize("NFC").toLowerCase() : path;
  const excluded = new Set(nonRegular);
  const regular = new Map(files.filter((file) => !excluded.has(file)).map((file) => [key(file), file]));
  const found = [];
  const ready = [];
  for (const unit of declared) {
    const outcome = preparedUnit({ read, markdownSections, owners, regular, key }, unit);
    if (outcome.finding !== undefined) found.push(outcome.finding);
    else ready.push(outcome.ready);
  }
  if (ready.length === 0) return found;
  const context = interfaceProgram({ ts: input.ts, files: regular, read, key, ignoreCase }, ready.map(({ entry }) => entry));
  for (const { entry, document, contents } of ready) {
    found.push(...interfaceFindings(context, { markdownListLabels, entry, document, contents }));
  }
  return found;
};
