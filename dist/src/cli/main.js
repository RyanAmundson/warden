#!/usr/bin/env node
import "./require-node.js";
import { fileURLToPath } from "node:url";
import { CommanderError } from "commander";
import { wardenVersion } from "../compiler/compile.js";
import { thenRemoveExampleProjects } from "../compiler/examples.js";
import { COMMAND_PROBE, UNKNOWN_COMMAND } from "../compiler/skills.js";
import { RecordError, findWardenRoot } from "../records/load.js";
import { createProgram, reportVerdict } from "./program.js";
import { messageOf } from "./type-guards.js";
const NEVER_BLOCK = new Set(["check", "audit", "audit-packs", "guard", "session-end", "publish", "candidate", "reviewers", "glossary"]);
const outputClosed = new AbortController();
for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (cause) => {
        if (cause.code !== "EPIPE")
            throw cause;
        outputClosed.abort();
    });
}
const program = createProgram(fileURLToPath(import.meta.url), outputClosed.signal);
function canProbe(words) {
    if (words.length === 0)
        return false;
    let scope = program;
    for (const word of words) {
        const command = scope.commands.find((entry) => entry.name() === word || entry.aliases().includes(word));
        if (command === undefined)
            return false;
        if (command.commands.length === 0)
            return true;
        scope = command;
    }
    return true;
}
await thenRemoveExampleProjects(async () => {
    program.version(await wardenVersion(findWardenRoot()));
    if (process.env[COMMAND_PROBE] === "1" && !canProbe(process.argv.slice(2, -1))) {
        process.exitCode = UNKNOWN_COMMAND;
        return;
    }
    await program.parseAsync(process.argv);
}, (cause) => {
    if (cause instanceof CommanderError) {
        if (cause.exitCode === 0)
            process.exitCode = 0;
        else if (NEVER_BLOCK.has(process.argv[2] ?? ""))
            reportVerdict(2);
        else
            process.exitCode = 2;
    }
    else {
        const location = cause instanceof RecordError ? [cause.file, cause.pointer].filter(Boolean).join(" ") : "";
        process.stderr.write(`${location === "" ? "" : `${location}: `}${messageOf(cause)}\n`);
        if (NEVER_BLOCK.has(process.argv[2] ?? ""))
            reportVerdict(2);
        else
            process.exitCode = 2;
    }
});
