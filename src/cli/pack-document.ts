import { join } from "node:path";
import { stringify } from "yaml";
import { markdownSections } from "../adapters/sandbox-markdown.js";
import { snapshot } from "../io/bridges/snapshot.js";
import { existingLinkStatus } from "../io/sources/paths.js";
import { readText } from "../records/load.js";
import type { UnitKind } from "../records/types.js";

export const packKind: UnitKind = { document: "README.md", sections: ["Configure the pack", "What the checks report"] };

export const packUnit = (id: string, folder: string) => ({ id: `${id}-pack`, kind: "pack", folder });

export async function initialPackUnits(root: string, ids: string[]): Promise<string> {
  const units = [];
  for (const id of ids) {
    const folder = `.warden/packs/${id}`;
    const file = join(root, folder, packKind.document);
    if (!snapshot(existingLinkStatus(file))?.isFile()) continue;
    const text = await readText(file);
    if (text !== undefined && JSON.stringify(markdownSections(text)) === JSON.stringify(packKind.sections)) {
      units.push(packUnit(id, folder));
    }
  }
  return units.length ? stringify({ unitKinds: { pack: packKind }, units }) : "";
}
