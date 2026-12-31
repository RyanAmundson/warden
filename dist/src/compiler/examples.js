import { createTempDir, mkdir, rm, writeFile } from "../io/sinks/files.js";
import { commandText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { firstValueFrom } from "rxjs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { missingTools } from "../runner/needs.js";
import { adapters, prefixOf, unknownAdapters } from "../runner/run.js";
import { DidNotFinish, runOnCpuTime } from "./cpu-run.js";
import { enabledOn, literalOf, pathGroups } from "../records/paths.js";
import { exampleSet, isFields } from "../records/load.js";
import { PARSE_ERROR } from "../adapters/types.js";
const TSCONFIG = JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true }, include: ["**/*.ts"] });
export function withExampleUnits(set, guardrail, folders) {
    const fixture = guardrail.unitExample;
    if (fixture === undefined)
        return set;
    return { ...set, config: {
            ...set.config,
            unitKinds: { fixture: fixture.kind },
            units: folders.map((folder, i) => ({
                id: `fixture-${i}`, kind: "fixture", folder: posix.join(folder, fixture.folder),
                ...(fixture.publicEntry === undefined ? {} : { publicEntry: fixture.publicEntry }),
            })),
        } };
}
export const examplePrefix = (group) => (group ?? []).map(literalOf).reduce((a, b) => (b.length > a.length ? b : a), "");
export const exampleFile = (group) => `${examplePrefix(group)}warden-example.ts`;
export const exampleTree = (source, file) => typeof source === "string" ? { [posix.normalize(file)]: source } :
    Object.fromEntries(Object.entries(source).map(([path, content]) => [posix.normalize(path), content]));
const SCAFFOLD = ["package.json", "tsconfig.json"];
const ownedBy = (owned) => (key) => {
    const path = posix.normalize(key).toLowerCase();
    const first = path.split("/")[0];
    return first === "node_modules" || first === ".warden" || [...owned].some((o) => path === o || path.startsWith(`${o}/`));
};
const adapterOf = (g) => {
    const adapter = adapters.get(prefixOf(g));
    if (adapter === undefined)
        throw new Error(`Adapter ${prefixOf(g)} is not registered`);
    return adapter;
};
export const emittedOwnership = (set) => {
    const emitted = set.packs
        .flatMap((pack) => pack.practices.flatMap((practice) => practice.guardrails))
        .flatMap((guardrail) => {
        const adapter = guardrail.kind === "instruction" ? undefined : adapters.get(guardrail.implementation.split(":", 1)[0] ?? "");
        return adapter === undefined ? [] : Object.keys(adapter.emit([guardrail], set));
    });
    return ownedBy(new Set([...SCAFFOLD, ...emitted].map((path) => path.toLowerCase())));
};
const isUnremoved = (value) => isFields(value) && typeof value.project === "string" && typeof value.cause === "string";
const removalFailure = (reason) => {
    if (isUnremoved(reason))
        return reason;
    throw new Error(`Warden could not remove an example project: ${reason instanceof Error ? reason.message : String(reason)}. Next action: delete the folder warden-examples-* in ${tmpdir()}, then run the command again.`);
};
const unremoved = (failures) => new Error(`Warden could not remove ${failures.length === 1 ? "its example project" : `${failures.length} example projects:`} ${failures.map((f) => `${f.project} (${f.cause})`).join(", ")}. Next action: delete ${failures.map((f) => f.project).join(" and ")}, then run the command again.`);
const removals = new Set();
export const exampleProjectsRemoved = async () => {
    const pending = [...removals];
    removals.clear();
    const failures = (await Promise.allSettled(pending)).flatMap((r) => (r.status === "rejected" ? [removalFailure(r.reason)] : []));
    if (failures.length > 0)
        throw unremoved(failures);
};
export async function thenRemoveExampleProjects(run, report) {
    try {
        await run();
    }
    catch (cause) {
        report(cause);
    }
    try {
        await exampleProjectsRemoved();
    }
    catch (cause) {
        report(cause);
    }
}
const IDENTITY = { GIT_AUTHOR_NAME: "warden", GIT_AUTHOR_EMAIL: "warden@example.invalid", GIT_COMMITTER_NAME: "warden", GIT_COMMITTER_EMAIL: "warden@example.invalid" };
const git = (project, args) => {
    const env = { ...process.env, ...IDENTITY };
    delete env["GIT_DIR"];
    delete env["GIT_WORK_TREE"];
    delete env["GIT_INDEX_FILE"];
    delete env["GIT_COMMON_DIR"];
    return readSnapshot(commandText("git", args, { cwd: project, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
};
export async function withExampleScaffold(fn) {
    const project = await firstValueFrom(createTempDir(join(tmpdir(), "warden-examples-")));
    try {
        await writeFile(join(project, "package.json"), "{}\n");
        await writeFile(join(project, "tsconfig.json"), TSCONFIG);
        return await fn(project);
    }
    finally {
        const removal = rm(project, { recursive: true, force: true }).catch((cause) => Promise.reject({ project, cause: cause.message }));
        removals.add(removal);
        removal.then(() => removals.delete(removal), () => undefined);
    }
}
export function withExampleProject(fn) {
    return withExampleScaffold(async (project) => {
        git(project, ["init", "-q"]);
        git(project, ["add", "-A"]);
        git(project, ["-c", "user.name=warden", "-c", "user.email=warden@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "scaffold"]);
        return fn(project, git(project, ["rev-parse", "HEAD"]).trim());
    });
}
const LABELS = [["mustFail", "fail"], ["mustPass", "pass"]];
const missingExample = (g, label, then) => ({
    code: "example-failed", record: g.id,
    message: `Guardrail ${g.id} has no ${label} example. Next action: add ${label} to Guardrail ${g.id} ${then}`,
});
const unsafeExample = (g, label, path, then) => ({
    code: "example-unsafe", record: g.id,
    message: `Guardrail ${g.id} ${label} example writes ${path}, which Warden's example project owns (node_modules, .warden, package.json, tsconfig.json, and emitted configs). Next action: move ${path} to another path in the ${label} example of Guardrail ${g.id} ${then}`,
});
const CODES = { "over-budget": "over-budget", "did-not-finish": "did-not-finish", "out-of-time": "did-not-finish" };
const outcomeFinding = (check, label, want, status) => {
    const { g, packFile } = check.checked;
    const message = status === "parse-error"
        ? `Guardrail ${g.id} ${label} example does not parse. Next action: fix the syntax of the ${label} example of Guardrail ${g.id} ${check.then}`
        : status === "over-budget"
            ? `Guardrail ${g.id} used more than its ${g.budgetMs} ms budget of ${g.implementation.startsWith("system-one:") ? "time" : "CPU time"} on its ${label} example. Next action: make the ${label} example of Guardrail ${g.id} finish within ${g.budgetMs} ms ${check.then}`
            : status === "did-not-finish"
                ? `Guardrail ${g.id} did not finish its ${label} example, so Warden stopped it. Next action: find what Guardrail ${g.id} waits for or repeats, and fix it ${check.then}`
                : status === "out-of-time"
                    ? `Guardrail ${g.id} did not finish its ${label} example within its ${g.budgetMs} ms budget by the clock, in two tries. Next action: run the same command again, and if it repeats, make the ${label} example of Guardrail ${g.id} finish within ${g.budgetMs} ms ${check.then}`
                    : `Guardrail ${g.id} ${label} example did not ${want}. Next action: change the ${label} example of Guardrail ${g.id} in ${packFile} so ${g.implementation} ${want === "pass" ? "passes" : "fails"} on it, then run warden compile.`;
    return { code: CODES[status] ?? "example-failed", record: g.id, message };
};
const outOfTime = (status) => (status === "over-budget" ? "out-of-time" : status);
const checkLabel = async (check, [label, want]) => {
    const { g, file } = check.checked;
    const source = g[label];
    if (source === undefined)
        return [missingExample(g, label, check.then)];
    const unsafe = typeof source === "string" ? undefined : Object.keys(source).find(check.audit.owned);
    if (unsafe !== undefined)
        return [unsafeExample(g, label, unsafe, check.then)];
    const { set, ctx, options } = check.audit;
    const run = () => runExample({ set, g, emitted: check.adapter.emit([g], set), source, file, ctx, options });
    const first = await run();
    const status = first === "over-budget" && prefixOf(g) === "tool" ? outOfTime(await run()) : first;
    return status === want ? [] : [outcomeFinding(check, label, want, status)];
};
const checkGuardrail = async (audit, checked, then) => {
    audit.checked.push(checked);
    if (checked.known || missingTools(checked.g).length > 0)
        return;
    const check = { audit, checked, adapter: adapterOf(checked.g), then };
    for (const labelled of LABELS)
        audit.findings.push(...(await checkLabel(check, labelled)));
};
const checkPractice = async (audit, pack, practice) => {
    const groups = pathGroups(practice.paths, audit.set.config.packs.find((p) => p.id === pack.id)?.paths ?? []);
    const file = exampleFile(groups[0]);
    for (const g of practice.guardrails) {
        if (g.kind === "instruction")
            continue;
        await checkGuardrail(audit, { g, file, groups, packFile: pack.file, known: audit.admitted(pack) }, `in ${pack.file}, then run warden compile.`);
    }
};
const checkPacks = async (audit) => {
    for (const pack of audit.set.packs)
        for (const practice of pack.practices)
            await checkPractice(audit, pack, practice);
};
const conflictsWith = (first, other) => other.g !== first.g && !(first.known && other.known) && !other.g.implementation.startsWith("cmd:") && other.g.scope !== "project" && enabledOn(first.file, other.groups);
const crossUnfinished = (code, first, { g, packFile }) => {
    const what = code === "over-budget" ? `went over its ${g.budgetMs} ms budget on` : "did not finish on";
    const then = code === "over-budget" ? "" : ", so Warden stopped it";
    return { code, record: g.id, message: `Guardrail ${g.id} ${what} the mustPass example of Guardrail ${first.g.id}${then}. Next action: find what Guardrail ${g.id} waits for or repeats, and fix it in ${packFile}, then run warden compile.` };
};
const crossFindings = async (set, checked, ctx, options) => {
    const findings = [];
    for (const first of checked) {
        const source = first.g.mustPass;
        if (typeof source !== "string")
            continue;
        for (const other of checked) {
            if (!conflictsWith(first, other))
                continue;
            const adapter = adapterOf(other.g);
            const status = await runExample({ set, g: other.g, emitted: adapter.emit([other.g], set), source, file: first.file, ctx, options });
            if (status === "did-not-finish" || status === "over-budget")
                findings.push(crossUnfinished(status, first, other));
            if (status === "fail")
                findings.push({ code: "example-conflict", record: first.g.id, message: `Guardrail ${first.g.id} mustPass example fails Guardrail ${other.g.id}. Next action: change the mustPass example of Guardrail ${first.g.id} in ${first.packFile} so it also passes ${other.g.id}, then run warden compile.` });
        }
    }
    return findings;
};
export async function runExamples(project, admitted = () => false, options = {}) {
    const set = exampleSet(project);
    const unknown = unknownAdapters(set).map(({ code, record, message }) => ({ code, record, message }));
    if (unknown.length > 0)
        return unknown;
    if (set.packs.every(admitted))
        return [];
    const findings = [];
    await withExampleProject(async (root, base) => {
        const audit = { set, admitted, owned: emittedOwnership(set), ctx: { root, generatedDir: join(root, ".warden/generated"), base }, options, findings, checked: [] };
        await checkPacks(audit);
        findings.push(...(await crossFindings(set, audit.checked, audit.ctx, options)));
    });
    return findings;
}
const writeExample = async (root, emitted, tree, made) => {
    for (const [path, content] of Object.entries(emitted)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), content);
    }
    for (const [path, content] of Object.entries(tree)) {
        const dir = await mkdir(dirname(join(root, path)), { recursive: true });
        if (dir !== undefined)
            made.push(dir);
        await writeFile(join(root, path), content);
    }
};
const removeExample = async (root, tree, made) => {
    for (const path of Object.keys(tree))
        await rm(join(root, path), { force: true });
    for (const dir of made)
        await rm(dir, { recursive: true, force: true });
};
const statusOf = (g, own) => {
    if (own === undefined)
        throw new Error(`no result for guardrail ${g.id}`);
    if (own.status === "killed" || own.overBudget === true || (own.judgment?.liveMs ?? 0) > g.budgetMs)
        return "over-budget";
    return own.judgment?.verdict === "needs-review" ? "needs-review" : own.status;
};
export async function runExample({ set, g, emitted, source, file, ctx, options }) {
    const tree = exampleTree(source, file);
    const made = [];
    try {
        await writeExample(ctx.root, emitted, tree, made);
        const { results, clockMs } = await runOnCpuTime(withExampleUnits(set, g, [""]), g, Object.keys(tree), { ctx: g.exampleToolCommands ? { ...ctx, toolCommands: g.exampleToolCommands } : ctx, hangMs: options?.hangMs });
        if (results.some((r) => r.guardrail === PARSE_ERROR && r.status === "fail"))
            return "parse-error";
        const own = results.find((r) => r.guardrail === g.id);
        options?.onTime?.({ guardrail: g.id, budgetMs: g.budgetMs, cpuMs: own?.ms ?? 0, clockMs });
        return statusOf(g, own);
    }
    catch (cause) {
        if (cause instanceof DidNotFinish)
            return "did-not-finish";
        throw cause;
    }
    finally {
        await removeExample(ctx.root, tree, made);
    }
}
