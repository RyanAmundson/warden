import { matchesGlob, posix } from "node:path";
import { publicInterfaces } from "./public-interfaces.js";

const ROOT_DOCS = new Set(["README.md", "AGENTS.md"]);
const CONTROL = new Set([".git", ".warden", ".claude", ".agents"]);
const MARKDOWN = /\.(?:md|markdown|mdown|mkdn)$/i;

const keyIn = ({ ignoreCase }) => (path) => (ignoreCase ? path.normalize("NFC").toLowerCase() : path);

const projectDocuments = (settings) => new Set([...ROOT_DOCS, ...(settings?.impeccableDocuments ?? [])]);

const documentPaths = (units, key, settings) => new Set([...projectDocuments(settings), ...units.map((unit) => unit.document)].map(key));

const underControlFolder = (unit, file) => {
  const top = file.split("/", 1)[0].toLowerCase();
  return CONTROL.has(top) && unit?.folder.split("/", 1)[0].toLowerCase() !== top;
};

const isUnitDocument = (key, file, unit) => unit !== undefined && key(file) === key(unit.document);

const sectionFindings = ({ markdownSections, read }, file, unit) => {
  const actual = markdownSections(read(file));
  const required = unit.kindRecord.sections;
  if (actual.length !== required.length || required.some((heading, i) => actual[i] !== heading)) {
    return [{ file, message: `Unit ${unit.id} needs these level-two sections in order: ${required.join(", ")}.`, doThis: `Set the level-two headings in ${file} to ${required.join(", ")} in that order. Use deeper headings within a section.` }];
  }
  return [];
};

const isProjectDocument = (file, inventory) => inventory.projectDocuments.has(file) && !inventory.nonFiles.has(file);

const isInstructionImport = (file, files, nonRegularEntries, read) => file === "CLAUDE.md"
  && !nonRegularEntries.has(file)
  && files.includes("AGENTS.md") && !nonRegularEntries.has("AGENTS.md")
  && /^@AGENTS\.md(?:\r?\n)?$/.test(read(file));

const strayDocumentFinding = (file, unit) => ({
  file,
  message: unit === undefined ? `${file} has no owning Unit.` : `Unit ${unit.id} already has a document at ${unit.document}.`,
  doThis: unit === undefined ? `Declare an owning Unit for ${posix.dirname(file)} and move the documentation into its declared document.` : `Move the documentation into ${unit.document} and remove ${file}.`,
});

const unownedFindings = (key, file, nonRegularEntries, missing) => {
  const unowned = nonRegularEntries.has(file) ? file : posix.dirname(file);
  if (unowned === "." || missing.has(key(unowned))) return [];
  missing.add(key(unowned));
  return [{ file, message: `${unowned} has no owning Unit.`, doThis: `Declare an owning Unit or move ${file} into the Unit that owns it.` }];
};

const layoutFindings = (key, file, unit) => {
  const layout = unit.kindRecord.layout;
  const relative = posix.relative(key(unit.folder), key(file));
  if (layout === undefined || layout.some((glob) => matchesGlob(relative, key(glob)))) return [];
  return [{ file, message: `${file} is outside the layout for Unit kind ${unit.kind}.`, doThis: `Move ${file} to a path allowed by the layout of ${unit.kind}, or have the project owner amend the layout and run warden compile.` }];
};

const missingDocumentFindings = (units, documents) => units.filter((unit) => !documents.has(unit.id)).map((unit) => ({
  file: "", message: `Unit ${unit.id} is missing its document at ${unit.document}.`,
  doThis: `Create ${unit.document} with the required level-two headings: ${unit.kindRecord.sections.join(", ")}.`,
}));

const classifyLayoutFile = (file, unit, inventory, { files, read }) => {
  if (underControlFolder(unit, file)) return;
  if (isUnitDocument(inventory.key, file, unit)) inventory.documents.push({ file, unit });
  else if (isProjectDocument(file, inventory) || isInstructionImport(file, files, inventory.nonFiles, read)) return;
  else if (!unit) inventory.unowned.push(file);
  else if (MARKDOWN.test(file)) inventory.extra.push({ file, unit });
  else inventory.paths.push({ file, unit });
};

const layoutInventory = (input) => {
  const cached = input.cache?.get("layout");
  if (cached) return cached;
  const { files, nonRegular = [], unitStructure } = input;
  const { units, owners } = unitStructure;
  const key = keyIn(unitStructure);
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const nonFiles = new Set(nonRegular);
  const inventory = { key, nonFiles, projectDocuments: projectDocuments(input.settings), documents: [], extra: [], unowned: [], paths: [] };
  for (const file of files) {
    const unit = byId.get(owners[file]);
    classifyLayoutFile(file, unit, inventory, input);
  }
  input.cache?.set("layout", inventory);
  return inventory;
};

const layoutCheck = (check) => (input) => input.unitStructure ? check(layoutInventory(input), input) : [];

const ownership = layoutCheck(({ unowned, key, nonFiles }) => {
  const missing = new Set();
  return unowned.flatMap((file) => MARKDOWN.test(file) ? [strayDocumentFinding(file)] : unownedFindings(key, file, nonFiles, missing));
});

const oneDocument = layoutCheck(({ documents, extra, nonFiles }, { unitStructure }) => [
  ...missingDocumentFindings(unitStructure.units, new Set(documents.map(({ unit }) => unit.id))),
  ...extra.map(({ file, unit }) => strayDocumentFinding(file, unit)),
  ...documents.filter(({ file }) => nonFiles.has(file)).map(({ file, unit }) => ({
    file, message: `Unit ${unit.id} needs a regular Markdown document at ${file}.`, doThis: `Replace ${file} with a regular Markdown document.`,
  })),
]);

const allowedPaths = layoutCheck(({ paths, key }) => paths.flatMap(({ file, unit }) => layoutFindings(key, file, unit)));
const documentSections = layoutCheck(({ documents, nonFiles }, input) => documents
  .filter(({ file }) => !nonFiles.has(file)).flatMap(({ file, unit }) => sectionFindings(input, file, unit)));

const isExternal = (href) => /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href);

const localTarget = (file, href) => {
  const pathname = href.split(/[?#]/, 1)[0];
  if (pathname === "") return { path: file, directory: false };
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  const target = decoded.startsWith("/") ? posix.normalize(decoded.slice(1)) : posix.join(posix.dirname(file), decoded);
  return { path: target.replace(/\/$/, "") || ".", directory: decoded.endsWith("/") };
};

const termTarget = (href) => {
  try {
    return decodeURIComponent(href.slice("term:".length));
  } catch {
    return undefined;
  }
};

const foldersIn = (files, key) => {
  const folders = new Set(["."]);
  for (const file of files) {
    for (let folder = posix.dirname(key(file)); !folders.has(folder); folder = posix.dirname(folder)) folders.add(folder);
  }
  return folders;
};

const regularFilesIn = (files, nonRegularEntries, key) => new Map(files.filter((file) => !nonRegularEntries.has(file)).map((file) => [key(file), file]));

const repositoryFinding = (file, href) => ({
  file,
  message: `The link ${href} in ${file} does not name a regular file or folder in the repository.`,
  doThis: `In ${file}, update ${href} to point to the intended file or folder.`,
});

const anchorFinding = (file, href, destination) => ({
  file,
  message: `The link ${href} in ${file} does not name a heading or anchor in ${destination}.`,
  doThis: `In ${file}, update ${href} to point to the intended heading or anchor.`,
});

const termFinding = (file, href) => ({
  file,
  message: `The link ${href} does not name a configured Term.`,
  doThis: `In ${file}, point ${href} to the exact Term ID from a configured pack. Percent-encode spaces and special characters.`,
});

const lacksAnchor = (hasAnchor, destination, href) => {
  const hash = href.indexOf("#");
  const fragment = hash < 0 ? "" : href.slice(hash + 1);
  return fragment !== "" && MARKDOWN.test(destination) && !hasAnchor(destination, fragment);
};

const localLinkFindings = (context, file, href) => {
  const target = localTarget(file, href);
  if (target === undefined) return [repositoryFinding(file, href)];
  const path = context.key(target.path);
  if (context.folders.has(path)) return [];
  const destination = target.directory ? undefined : context.regularFiles.get(path);
  if (destination === undefined) return [repositoryFinding(file, href)];
  return lacksAnchor(context.hasAnchor, destination, href) ? [anchorFinding(file, href, destination)] : [];
};

const linkFindings = (context, file, href) => {
  if (/^term:/i.test(href)) return context.termIds.has(termTarget(href)) ? [] : [termFinding(file, href)];
  if (isExternal(href)) return [];
  return localLinkFindings(context, file, href);
};

const documentLinks = ({ files, settings, nonRegular = [], read, markdownLinks, markdownAnchors, terms, unitStructure }) => {
  if (unitStructure === undefined) return [];
  const key = keyIn(unitStructure);
  const documents = documentPaths(unitStructure.units, key, settings);
  const nonRegularEntries = new Set(nonRegular);
  const texts = new Map();
  const anchors = new Map();
  const readOnce = (file) => {
    if (!texts.has(file)) texts.set(file, read(file));
    return texts.get(file);
  };
  const hasAnchor = (file, fragment) => {
    let decoded;
    try {
      decoded = decodeURIComponent(fragment);
    } catch {
      return false;
    }
    if (!anchors.has(file)) anchors.set(file, new Set(markdownAnchors(readOnce(file))));
    return anchors.get(file).has(decoded);
  };
  const context = { key, termIds: new Set(terms.map(({ id }) => id)), folders: foldersIn(files, key), regularFiles: regularFilesIn(files, nonRegularEntries, key), hasAnchor };
  const found = [];
  for (const file of files) {
    if (!documents.has(key(file)) || nonRegularEntries.has(file)) continue;
    for (const href of new Set(markdownLinks(readOnce(file)))) found.push(...linkFindings(context, file, href));
  }
  return found;
};

const normalizeProse = (text) => text.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase();
const sentenceParts = (text) => normalizeProse(text).split(/(?<=[.!?]) /);
const definitionKey = (text) => text.replace(/[.!?]+$/, "");

const definitionIndex = (markdownProse, configured) => {
  const definitions = new Map();
  const labels = new Set();
  let maxSentences = 0;
  for (const { id, definition } of configured) {
    const sentences = sentenceParts(markdownProse(definition, true).join(" "));
    const normalized = definitionKey(sentences.join(" "));
    if (normalized === "") continue;
    labels.add(normalizeProse(id));
    const ids = definitions.get(normalized) ?? [];
    ids.push(id);
    definitions.set(normalized, ids);
    maxSentences = Math.max(maxSentences, sentences.length);
  }
  return { definitions, labels, maxSentences };
};

const definedTerms = (text, known) => {
  const normalized = definitionKey(text);
  const whole = known.definitions.get(normalized) ?? [];
  const afterLabel = [...normalized.matchAll(/: /g)].filter(({ index }) => known.labels.has(normalized.slice(0, index))).flatMap(({ index }) => known.definitions.get(normalized.slice(index + 2)) ?? []);
  return [...whole, ...afterLabel];
};

const spansOf = (parts, maxSentences, take) => {
  for (let start = 0; start < parts.length; start++) {
    let text = "";
    for (let end = start; end < Math.min(parts.length, start + maxSentences); end++) {
      text = end === start ? parts[end] : `${text} ${parts[end]}`;
      take(text);
    }
  }
};

const duplicatedTerms = (blocks, known) => {
  const duplicates = new Set();
  for (const block of blocks) {
    spansOf(sentenceParts(block), known.maxSentences, (text) => {
      for (const id of definedTerms(text, known)) duplicates.add(id);
    });
  }
  return duplicates;
};

const termDefinitions = ({ files, settings, nonRegular = [], read, markdownProse, unitStructure }) => {
  if (unitStructure === undefined) return [];
  const key = keyIn(unitStructure);
  const documents = documentPaths(unitStructure.units, key, settings);
  const nonRegularEntries = new Set(nonRegular);
  const known = definitionIndex(markdownProse, unitStructure.termDefinitions);
  const found = [];
  for (const file of files) {
    if (!documents.has(key(file)) || nonRegularEntries.has(file)) continue;
    for (const id of duplicatedTerms(markdownProse(read(file)), known)) {
      found.push({ file, message: `${file} duplicates the definition of Term ${id}.`, doThis: `In ${file}, replace the repeated definition with a link to term:${encodeURIComponent(id)}.` });
    }
  }
  return found;
};

export default { ownership, "one-document": oneDocument, "allowed-paths": allowedPaths, "document-sections": documentSections, "document-links": documentLinks, "term-definitions": termDefinitions, ...publicInterfaces };
