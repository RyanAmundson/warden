import { conformanceOf, groupsIn, sameModule, stem } from "./groups.js";

export { groupsIn } from "./groups.js";

const anchorOf = (group) => group.files.find((f) => sameModule(f, group.port)) ?? group.files[0];

const scopedGroups = (input) => {
  const groups = groupsIn(input.files, input.settings);
  if (!groups.length) input.notApplicable?.("No configured group has files in scope.");
  return groups;
};

const conformancePresent = (input) => {
  const { all } = input;
  const present = new Set(all.map(stem));
  return scopedGroups(input)
    .filter((group) => !present.has(stem(conformanceOf(group))))
    .map((group) => ({
      file: anchorOf(group),
      message: `Group ${group.name} has no conformance suite.`,
      doThis: `Add ${conformanceOf(group)}, which exports the tests every implementation of ${group.port} must pass.`,
    }));
};

export const kebab = (id) => id.toLowerCase().replaceAll(" ", "-");

const groupSuffix = (input) => scopedGroups(input).filter((group) => group.term === undefined)
  .map((group) => ({ file: anchorOf(group), message: `Group ${group.name} does not end with ${group.suffix}.`, doThis: `Rename the folder to ${group.name}${group.suffix}.` }));

const groupTerm = (input) => scopedGroups(input).flatMap((group) => {
  if (group.term === undefined) return [];
  const banned = input.terms.find((term) => term.bans.some((name) => kebab(name) === group.term));
  if (!banned && input.terms.some((term) => kebab(term.id) === group.term)) return [];
  return [{ file: anchorOf(group),
    message: banned ? `Group ${group.name} is named ${group.term}, which Term ${banned.id} bans.` : `Group ${group.name} is named ${group.term}, which is no defined Term.`,
    doThis: banned ? `Rename the folder to ${kebab(banned.id)}${group.suffix}.` : `Define Term ${group.term} in the project pack, or rename the folder after a defined Term.` }];
});

export default {
  "conformance-present": conformancePresent,
  "group-suffix": groupSuffix, "group-term": groupTerm,
};
