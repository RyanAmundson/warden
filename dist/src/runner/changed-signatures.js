import { directoryNames, linkStatus } from "../io/sources/paths.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { git, mergeBase, must, names } from "./changed-git.js";
const scopedDiff = (q, ...trees) => names(must(q.root, ["diff", "-z", "--name-only", "--no-renames", "--ignore-submodules=none", "--relative", ...trees, "--", q.spec]));
const changedIn = (q) => {
    const committed = scopedDiff(q, q.at, q.head);
    return { committed, judged: q.staged ? scopedDiff(q, "--cached", q.at) : committed };
};
const statusesOf = (log, mark) => {
    const seen = new Set();
    const bad = new Map();
    for (const entry of log.split(mark).slice(1)) {
        const end = entry.search(/[\n\0]/);
        const status = entry.charAt(0);
        for (const path of names(entry.slice(end + 1).replace(/^\n/, ""))) {
            seen.add(path);
            if (status !== "G" && !bad.has(path))
                bad.set(path, status);
        }
    }
    return { seen, bad };
};
const onDisk = (q, p) => {
    let path = q.dir;
    for (const part of p.slice(q.dir.length + 1).split("/")) {
        const entries = readSnapshot(directoryNames(join(q.root, path)));
        const name = entries.includes(part) ? part : q.icase ? entries.find((e) => e.toLowerCase() === part.toLowerCase()) : undefined;
        if (name === undefined)
            return undefined;
        path = `${path}/${name}`;
        const entry = readSnapshot(linkStatus(join(q.root, path)));
        if (entry.isSymbolicLink() || !entry.isDirectory())
            return path;
    }
    return path;
};
const same = (q, a, b) => a === b || (q.icase && a.toLowerCase() === b.toLowerCase());
const aliasedIn = (q, paths, indexed) => new Set(paths.map((p) => p.toLowerCase())).size < paths.length || (q.icase && paths.some((p) => indexed.some((e) => e !== p && same(q, e, p))));
const restoreOf = (q, paths) => {
    const listed = (args) => (paths.length === 0 ? [] : names(must(q.root, ["--literal-pathspecs", ...args, "--", ...paths])));
    const baseEntries = listed(["ls-tree", "-r", "-z", "--name-only", "--full-tree", q.at]);
    const known = [...new Set([...baseEntries, ...listed(["ls-files", "-z", "--cached"])])].sort();
    const stray = [...new Set(paths.filter((p) => !known.includes(p)).map((p) => onDisk(q, p)).filter((p) => p !== undefined))].sort();
    const indexed = names(must(q.root, ["ls-files", "-z", "--cached", "--", q.spec]));
    const unstage = stray.filter((p) => readSnapshot(linkStatus(join(q.root, p))).isSymbolicLink()).flatMap((p) => indexed.filter((e) => same(q, e, p)));
    const aliased = aliasedIn(q, paths, indexed);
    const candidates = [...paths, ...indexed];
    const aliasEntries = aliased && q.icase ? baseEntries.filter((p) => candidates.some((e) => e !== p && same(q, e, p))) : [];
    return { base: q.at, paths, known, stray, unstage, aliased, ...(aliasEntries.length === 0 ? {} : { aliasEntries }) };
};
export function changeSignatures(root, base, query) {
    return changeSignaturesAt({ ...query, root, at: mergeBase(root, base), head: "HEAD" });
}
export function changeSignaturesAt(query) {
    const icase = git(query.root, ["config", "--bool", "core.ignorecase"]).out.trim() === "true";
    const q = { ...query, icase, spec: `:(literal${icase ? ",icase" : ""})${query.dir}` };
    const { committed, judged } = changedIn(q);
    const scope = [...new Set([...committed, ...judged])];
    const files = new Map();
    if (scope.length === 0)
        return { files, restore: { base: q.at, paths: [], known: [], stray: [], unstage: [], aliased: false } };
    const verify = ["-c", "gpg.ssh.program=ssh-keygen", "-c", "gpg.program=false", "-c", "gpg.x509.program=false", "-c", `gpg.ssh.allowedSignersFile=${q.allowedSignersFile}`, "--literal-pathspecs"];
    const mark = `\x01${randomUUID()}`;
    const log = must(q.root, [...verify, "log", "-z", "--topo-order", "--diff-merges=dense-combined", "--no-renames", "--ignore-submodules=none", "--relative", "--name-only", `--format=${mark}%G?`, `${q.at}..${q.head}`, "--", ...scope]);
    const { seen, bad } = statusesOf(log, mark);
    for (const path of committed)
        if (!seen.has(path))
            bad.set(path, "N");
    for (const path of judged) {
        const status = bad.get(path);
        if (status !== undefined)
            files.set(path, status);
    }
    const paths = [...new Set([...bad.keys(), ...scope.filter((p) => q.alongside.includes(p))])].sort();
    return { files, restore: restoreOf(q, paths) };
}
