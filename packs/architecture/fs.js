import { conformanceOf, groupsIn, sameModule, stem } from "./groups.js";

export { groupsIn } from "./groups.js";

const anchorOf = (group) => group.files.find((f) => sameModule(f, group.port)) ?? group.files[0];

const conformancePresent = ({ files, all, settings }) => {
  const present = new Set(all.map(stem));
  return groupsIn(files, settings)
    .filter((group) => !present.has(stem(conformanceOf(group))))
    .map((group) => ({
      file: anchorOf(group),
      message: `Group ${group.name} has no conformance suite.`,
      doThis: `Add ${conformanceOf(group)}, which exports the tests every implementation of ${group.port} must pass.`,
    }));
};

export const kebab = (id) => id.toLowerCase().replaceAll(" ", "-");

const groupSuffix = ({ files, settings }) => groupsIn(files, settings).filter((group) => group.term === undefined)
  .map((group) => ({ file: anchorOf(group), message: `Group ${group.name} does not end with ${group.suffix}.`, doThis: `Rename the folder to ${group.name}${group.suffix}.` }));

const groupTerm = ({ files, settings, terms }) => groupsIn(files, settings).flatMap((group) => {
  if (group.term === undefined) return [];
  const banned = terms.find((term) => term.bans.some((name) => kebab(name) === group.term));
  if (!banned && terms.some((term) => kebab(term.id) === group.term)) return [];
  return [{ file: anchorOf(group),
    message: banned ? `Group ${group.name} is named ${group.term}, which Term ${banned.id} bans.` : `Group ${group.name} is named ${group.term}, which is no defined Term.`,
    doThis: banned ? `Rename the folder to ${kebab(banned.id)}${group.suffix}.` : `Define Term ${group.term} in the project pack, or rename the folder after a defined Term.` }];
});

export default {
  "conformance-present": conformancePresent,
  "group-suffix": groupSuffix, "group-term": groupTerm,
};
