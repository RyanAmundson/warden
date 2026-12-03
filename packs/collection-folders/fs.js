const bracketed = (segment) => /^\[.*\]$/.test(segment);

const firstFiles = (files, dirOf) => {
  const first = new Map();
  for (const file of [...files].sort()) {
    for (const dir of dirOf(file)) if (!first.has(dir)) first.set(dir, file);
  }
  return first;
};

const holdsOnlyFolders = ({ files }) =>
  files
    .filter((file) => {
      const segments = file.split("/");
      return segments.length > 1 && bracketed(segments[segments.length - 2]);
    })
    .map((file) => ({ file, message: `${file} is a file directly inside a collection.`, doThis: "Move this file into an item folder of its collection." }));

const doNotNest = ({ files }) => {
  const nested = firstFiles(files, (file) => {
    const segments = file.split("/");
    const dirs = [];
    for (let i = 1; i < segments.length - 1; i++) if (bracketed(segments[i]) && bracketed(segments[i - 1])) dirs.push(segments.slice(0, i + 1).join("/"));
    return dirs;
  });
  return [...nested].map(([dir, file]) => ({ file, message: `${dir} is a collection directly inside a collection.`, doThis: `Remove the brackets from ${dir} so it becomes an item folder.` }));
};

const IRREGULAR = "children|people|men|women|feet|teeth|mice|geese|oxen|data|media|criteria|phenomena|matrices|indices|vertices";
const plural = new RegExp(`(?:^|-)(?:[a-z0-9]*(?<!s)s|${IRREGULAR})$`, "i");

const collectionNames = (input) => {
  const existing = input.cache?.get("collectionNames");
  if (existing) return existing;
  const names = firstFiles(input.files, (file) => {
    const segments = file.split("/");
    return segments.flatMap((name, i) => i < segments.length - 1 && bracketed(name) ? [segments.slice(0, i + 1).join("/")] : []);
  });
  input.cache?.set("collectionNames", names);
  return names;
};

const naming = (pattern, form) => (input) => [...collectionNames(input)]
  .filter(([dir]) => !pattern.test(dir.split("/").at(-1).slice(1, -1)))
  .map(([dir, file]) => ({ file, message: `${dir} needs a ${form} collection name.`, doThis: `Rename ${dir} using a ${form} name, such as [quality-gates].` }));

const entryOf = (name, entry) => (entry === name || entry.startsWith(`${name}.`) ? `<item>${entry.slice(name.length)}` : entry);

const itemsIn = (files) => {
  const collections = new Map();
  for (const file of [...files].sort()) {
    const segments = file.split("/");
    for (let i = 0; i < segments.length - 2; i++) {
      if (!bracketed(segments[i])) continue;
      const collection = segments.slice(0, i + 1).join("/");
      const items = collections.get(collection) ?? new Map();
      const name = segments[i + 1];
      const item = items.get(name) ?? { first: file, entries: new Map() };
      const entry = segments[i + 2];
      item.entries.set(entry, entryOf(name, entry));
      items.set(name, item);
      collections.set(collection, items);
    }
  }
  return collections;
};

const shapeOf = (entries) => [...new Set(entries.values())].sort().join("/");

const shapeMostShare = (items) => {
  const count = new Map();
  for (const { entries } of items.values()) count.set(shapeOf(entries), (count.get(shapeOf(entries)) ?? 0) + 1);
  const ranked = [...count].sort((x, y) => y[1] - x[1]);
  if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) return undefined;
  return new Set(ranked[0][0].split("/"));
};

const lacksOf = (want, entries, name) => [...want].filter((x) => ![...entries].some(([real, compared]) => real === x || compared === x)).map((x) => x.replace("<item>", name));

const extraOf = (want, entries) => [...entries].filter(([real, compared]) => !want.has(real) && !want.has(compared)).map(([real]) => real);

const differences = (want, { entries }, name) => {
  const lacks = lacksOf(want, entries, name);
  const extra = extraOf(want, entries);
  if (lacks.length + extra.length === 0) return undefined;
  return [lacks.length > 0 ? `lacks [${lacks.join(", ")}]` : "", extra.length > 0 ? `has extra [${extra.join(", ")}]` : ""].filter((x) => x !== "");
};

const itemsShareOneShape = ({ files, notApplicable }) => {
  let compared = false;
  const found = [];
  for (const [collection, items] of itemsIn(files)) {
    if (items.size < 2) continue;
    const want = shapeMostShare(items);
    if (want === undefined) continue;
    compared = true;
    for (const [name, item] of items) {
      const parts = differences(want, item, name);
      if (parts === undefined) continue;
      found.push({
        file: item.first,
        message: `${collection}/${name} differs from the shape most items in ${collection} share: ${parts.join(", ")}.`,
        doThis: `Give ${collection}/${name} the top-level files and folders its collection expects: ${[...want].map((x) => x.replace("<item>", name)).join(", ")}.`,
      });
    }
  }
  if (!compared) notApplicable?.("No collection has comparable items with a common shape.");
  return found;
};

const inCollection = (check) => (input) => {
  if (collectionNames(input).size) return check(input);
  input.notApplicable?.("No bracketed collection folder in scope.");
  return [];
};

export default {
  "holds-only-folders": inCollection(holdsOnlyFolders),
  "do-not-nest": inCollection(doNotNest),
  "plural": inCollection(naming(plural, "plural")),
  "kebab-case": inCollection(naming(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "lowercase kebab-case")),
  "items-share-one-shape": inCollection(itemsShareOneShape),
};
