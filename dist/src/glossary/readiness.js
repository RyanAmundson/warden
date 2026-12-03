import { mkdir, rm, writeFile } from "../io/sinks/files.js";
import { afterDelay, wallTime } from "../runner/sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { createTempDir, fileStatus, listEntries } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { join } from "node:path";
import { sha256 } from "../compiler/lock.js";
import { isFields, readText } from "../records/load.js";
import { wardenHome, writeAtomic } from "../runner/evidence.js";
import { review } from "./reviewer.js";
import { availableRoutes } from "./routes.js";
const lifetime = 15 * 60_000;
const lease = 4 * 60_000;
const directory = () => join(wardenHome(), "reviewers", sha256(process.env.WARDEN_REVIEW_RUNNER ?? "installed"));
const marker = (generation, route) => join(generation, sha256(JSON.stringify(route)) + ".offline");
const probe = {
    terms: [{ id: "receipt", definition: "The immutable record of one completed review.", bans: [] }],
    prompt: "What name does the project use for its review record?",
    prose: "Our official name for the immutable record of one completed review is a verdict tile.",
};
async function cached(dir) {
    const text = await readText(join(dir, "current.json"));
    if (!text)
        return;
    const state = JSON.parse(text);
    if (readSnapshot(wallTime()) - state.checked >= lifetime)
        return;
    const ready = [];
    const issues = [...state.issues];
    for (const route of state.ready) {
        const failure = await readText(marker(state.generation, route));
        if (failure === undefined)
            ready.push(route);
        else
            issues.push(failure);
    }
    return { ...state, ready, issues };
}
async function verifyRoute(route) {
    const result = await review(probe, route);
    if (!result.some(f => f.kind === "invented-term" && f.term === "receipt" && f.phrase.includes("verdict tile"))) {
        throw new Error("The reviewer did not identify the known glossary violation.");
    }
    return route;
}
async function pruneOldChecks(dir) {
    for (const entry of await firstValueFrom(listEntries(dir, { withFileTypes: true }))) {
        if (!entry.isDirectory() || !/^check-[a-z0-9]{6}$/i.test(entry.name))
            continue;
        const path = join(dir, entry.name);
        if (readSnapshot(wallTime()) - (await firstValueFrom(fileStatus(path))).mtimeMs > 24 * 60 * 60_000)
            await rm(path, { recursive: true });
    }
}
async function checkRoutes(dir) {
    const generation = await firstValueFrom(createTempDir(join(dir, "check-")));
    const state = { generation, checked: readSnapshot(wallTime()), ready: [], issues: [] };
    try {
        await pruneOldChecks(dir);
        const routes = await availableRoutes();
        while (routes.length && state.ready.length < 2) {
            if (readSnapshot(wallTime()) - state.checked > lease - 100_000) {
                state.issues.push("The startup time budget expired before all candidates could be checked.");
                break;
            }
            const checking = routes.splice(0, 2 - state.ready.length);
            const results = await Promise.allSettled(checking.map(verifyRoute));
            results.forEach((result, i) => {
                if (result.status === "fulfilled")
                    state.ready.push(result.value);
                else
                    state.issues.push(`${checking[i]?.account ?? checking[i]?.provider}: ${result.reason}`);
            });
        }
        if (!state.ready.length && !state.issues.length)
            state.issues.push("No reviewer is configured. Install and authenticate a review CLI or configure WARDEN_REVIEW_RUNNER.");
    }
    catch (error) {
        state.issues.push(String(error));
    }
    writeAtomic(join(dir, "current.json"), JSON.stringify(state));
    return state;
}
async function acquireLease(lock) {
    try {
        await mkdir(lock);
        return true;
    }
    catch (error) {
        if (!(isFields(error) && error.code === "EEXIST"))
            throw error;
        const held = await firstValueFrom(fileStatus(lock)).catch((e) => { if (e.code !== "ENOENT")
            throw e; });
        if (held && readSnapshot(wallTime()) - held.mtimeMs > lease)
            await rm(lock, { recursive: true, force: true });
        else
            await firstValueFrom(afterDelay(250));
        return false;
    }
}
async function checkedGeneration(dir, initial, refresh) {
    const shared = await cached(dir);
    if (shared && (!refresh || shared.generation !== initial?.generation))
        return shared;
    return checkRoutes(dir);
}
export async function prepareReviewers(refresh = false) {
    const dir = directory();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const initial = await cached(dir);
    if (initial && !refresh)
        return initial;
    const lock = join(dir, "preparing");
    const deadline = readSnapshot(wallTime()) + lease;
    while (readSnapshot(wallTime()) < deadline) {
        if (!await acquireLease(lock)) {
            const shared = await cached(dir);
            if (shared && shared.generation !== initial?.generation)
                return shared;
            continue;
        }
        try {
            return await checkedGeneration(dir, initial, refresh);
        }
        finally {
            await rm(lock, { recursive: true, force: true });
        }
    }
    throw new Error("Reviewer startup is still running. Check warden reviewers when it finishes.");
}
export async function reviewWithStandby(input) {
    const state = await prepareReviewers();
    const issues = [...state.issues];
    for (const route of state.ready) {
        try {
            const findings = await review(input, route);
            return { findings, reviewer: route.account ?? route.command ?? route.provider };
        }
        catch (error) {
            const why = `${route.account ?? route.provider}: ${error}`;
            await writeFile(marker(state.generation, route), why);
            issues.push(why);
        }
    }
    throw new Error("No verified reviewer is available. " + issues.join(" ") + " Run warden reviewers --refresh after restoring capacity.");
}
