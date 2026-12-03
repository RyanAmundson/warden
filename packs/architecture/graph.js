import { conformanceOf, groupOf, groupsIn, inside, isCompositionRoot, isTest, sameModule, stem } from "./groups.js";

const importsOf = (imports, file) => imports.get(file) ?? [];

const dirOf = (file) => file.slice(0, file.lastIndexOf("/"));

const runsConformance = ({ files, all, imports, settings, notApplicable }) => {
  let checked = false;
  const tests = new Map();
  for (const file of all) {
    if (!isTest(file)) continue;
    const list = tests.get(dirOf(file)) ?? [];
    list.push(file);
    tests.set(dirOf(file), list);
  }
  const findings = groupsIn(files, settings).flatMap((group) => {
    const suite = conformanceOf(group);
    const factories = group.files.filter((f) => /^(adapters\/[^/]+\/)?create$/.test(stem(f).slice(group.dir.length + 1)));
    return factories.flatMap((create) => {
      checked = true;
      const dir = dirOf(create);
      const runs = (tests.get(dir) ?? []).some((test) => {
        const targets = importsOf(imports, test).map((e) => e.target);
        return targets.some((t) => sameModule(t, suite)) && targets.some((t) => sameModule(t, create));
      });
      if (runs) return [];
      return [{ file: create, message: `${create} has no test that runs ${suite}.`, doThis: `Add ${dir}/create.test.ts, which imports the conformance suite and create, and calls the suite with create.` }];
    });
  });
  if (!checked) notApplicable?.("No configured group has a scoped implementation factory.");
  return findings;
};

const itemOf = (file, collections) => {
  for (const collection of collections) {
    if (!file.startsWith(`${collection}/`)) continue;
    return `${collection}/${file.slice(collection.length + 1).split("/")[0]}`;
  }
  return undefined;
};

const itemsIn = (files, settings) => {
  const items = new Map();
  for (const file of [...files].sort()) {
    const item = itemOf(file, settings.technicalCollections);
    if (item !== undefined && !items.has(item)) items.set(item, file);
  }
  return items;
};

const groupsUsing = (items, { all, imports, settings }) => {
  const users = new Map([...items.keys()].map((item) => [item, new Set()]));
  for (const importer of all) {
    const group = groupOf(importer, settings);
    if (group === undefined || isTest(importer)) continue;
    for (const { target } of importsOf(imports, importer)) {
      const item = itemOf(target, settings.technicalCollections);
      if (item !== undefined && !inside(importer, item)) users.get(item)?.add(group.dir);
    }
  }
  return users;
};

const sharedByTwoGroups = ({ files, all, imports, settings, notApplicable }) => {
  const items = itemsIn(files, settings);
  if (!items.size) notApplicable?.("No item from a configured technical collection is in scope.");
  const users = groupsUsing(items, { all, imports, settings });
  return [...items].flatMap(([item, file]) => {
    const n = users.get(item).size;
    if (n >= 2) return [];
    const only = [...users.get(item)][0];
    return [{ file, message: `${item} is used by ${n} group${n === 1 ? "" : "s"}, and a shared item serves at least two.`, doThis: only === undefined ? `Delete ${item}, or use it from two groups.` : `Move ${item} into ${only}.` }];
  });
};

const cycles = (edges) => {
  const index = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const component = new Map();
  let next = 0;
  const enter = (node) => {
    index.set(node, next);
    low.set(node, next);
    next += 1;
    stack.push(node);
    onStack.add(node);
    return { node, targets: (edges.get(node)?.keys() ?? [])[Symbol.iterator]() };
  };
  const componentOf = (node) => {
    const members = [];
    for (;;) {
      const member = stack.pop();
      onStack.delete(member);
      members.push(member);
      if (member === node) return members;
    }
  };
  const visit = (root) => {
    const work = [enter(root)];
    while (work.length > 0) {
      const frame = work[work.length - 1];
      const step = frame.targets.next();
      if (!step.done) {
        if (!index.has(step.value)) work.push(enter(step.value));
        else if (onStack.has(step.value)) low.set(frame.node, Math.min(low.get(frame.node), index.get(step.value)));
        continue;
      }
      work.pop();
      const { node } = frame;
      const parent = work[work.length - 1];
      if (parent !== undefined) low.set(parent.node, Math.min(low.get(parent.node), low.get(node)));
      if (low.get(node) !== index.get(node)) continue;
      const members = componentOf(node);
      if (members.length > 1) for (const member of members) component.set(member, node);
    }
  };
  for (const node of edges.keys()) if (!index.has(node)) visit(node);
  return component;
};

const groupEdges = ({ files, imports, settings }) => {
  const edges = new Map();
  for (const file of files) {
    const from = groupOf(file, settings);
    if (from === undefined || isTest(file) || isCompositionRoot(file, settings)) continue;
    const out = edges.get(from.dir) ?? new Map();
    edges.set(from.dir, out);
    for (const { target, line } of importsOf(imports, file)) {
      const to = groupOf(target, settings);
      if (to === undefined || to.dir === from.dir) continue;
      out.set(to.dir, [...(out.get(to.dir) ?? []), { file, line }]);
    }
  }
  return edges;
};

const acyclicGroups = (input) => {
  const edges = groupEdges(input);
  if (!edges.size) input.notApplicable?.("No configured group has production code in scope.");
  const component = cycles(edges);
  return [...edges].flatMap(([from, out]) =>
    [...out]
      .filter(([to]) => component.has(from) && component.get(from) === component.get(to))
      .flatMap(([to, sites]) =>
        sites.map(({ file, line }) => ({
          file,
          line,
          message: `${from} imports ${to}, and the two groups depend on each other through a cycle.`,
          doThis: `Move what both groups need into one of them or into a third group, so ${from} and ${to} no longer import each other.`,
        })),
      ),
  );
};

export default {
  "runs-conformance": runsConformance,
  "shared-by-two-groups": sharedByTwoGroups,
  "acyclic-groups": acyclicGroups,
};
