import { join } from "node:path";
import { editPack } from "./edit-pack.js";
import { isAlias, isSeq, parseDocument, visit } from "yaml";
import { checkConsistency } from "../compiler/consistency.js";
import { checkCommands } from "../compiler/skills.js";
import { RecordError, checkCapability, loadRecords } from "../records/load.js";
const USE_LOCAL = "Select an enabled .warden/packs/<id>/pack.yaml with --pack.";
function copyComments(from, to) {
    if (from.comment !== undefined)
        to.comment = from.comment;
    if (from.commentBefore !== undefined)
        to.commentBefore = from.commentBefore;
}
function amendedPack(original, records, declaration) {
    const amended = parseDocument(original);
    const existing = amended.get("capabilities", true);
    if (isSeq(existing)) {
        if (existing.anchor !== undefined) {
            visit(amended, {
                Alias: (_, alias) => {
                    if (alias.resolve(amended) !== existing)
                        return;
                    const copy = amended.createNode(records);
                    copyComments(alias, copy);
                    return copy;
                },
            });
        }
        amended.addIn(["capabilities"], declaration);
    }
    else {
        const list = amended.createNode([...records, declaration]);
        if (isAlias(existing))
            copyComments(existing, list);
        amended.set("capabilities", list);
    }
    return amended.toString();
}
function newFinding(set, next) {
    const prior = new Map();
    for (const finding of checkConsistency(set, new Map())) {
        const key = JSON.stringify(finding);
        prior.set(key, (prior.get(key) ?? 0) + 1);
    }
    return checkConsistency(next, new Map()).find((entry) => {
        const key = JSON.stringify(entry);
        const count = prior.get(key) ?? 0;
        if (count === 0)
            return true;
        prior.set(key, count - 1);
        return false;
    });
}
const correction = {
    "duplicate-capability": "choose an unused Capability ID",
    "same-purpose": "choose a Term that no Capability serves",
    "undefined-serves": "choose a Term declared by an enabled pack",
    "undefined-upheld": "use Practices declared by enabled packs in --upholds",
};
function assertConsistent(file, set, next, declaration) {
    const finding = newFinding(set, next);
    if (finding === undefined)
        return;
    const action = correction[finding.code] ?? "run warden new " + declaration.kind + " --help";
    throw new RecordError(file, "/capabilities", `Capability ${declaration.id} conflicts with the project records (${finding.code}). Next action: ${action}.`);
}
export async function runNewCapability(root, wardenRoot, packId, declaration) {
    const config = join(root, ".warden/config.yaml");
    const path = await editPack(root, ".warden/packs", packId, async (original, file) => {
        const set = await loadRecords(root, wardenRoot);
        const pack = set.packs.find(({ id }) => id === packId);
        if (pack?.file !== file) {
            throw new RecordError(config, "/packs", `The local pack is disabled. Next action: ${USE_LOCAL}`);
        }
        checkCapability(file, declaration);
        const output = amendedPack(original, pack.capabilities.map(({ pack: _pack, ...record }) => record), declaration);
        const capability = { ...declaration, pack: pack.id };
        const nextPack = { ...pack, capabilities: [...pack.capabilities, capability] };
        const next = { ...set, packs: set.packs.map((entry) => entry === pack ? nextPack : entry) };
        assertConsistent(file, set, next, declaration);
        const [badCommand] = await checkCommands({ ...set, packs: [{ ...pack, capabilities: [capability] }] }, wardenRoot);
        if (badCommand !== undefined) {
            throw new RecordError(file, "/capabilities", badCommand.message);
        }
        return output;
    });
    process.stdout.write(`${declaration.id}\t${path}\n`);
    return 0;
}
