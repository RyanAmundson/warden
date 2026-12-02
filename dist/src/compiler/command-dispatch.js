import { resolve } from "node:path";
import { argumentFiles, refuseCommand } from "./command-files.js";
import { bare, bun, deno, fileFlag, localPackageRunner, nodeLike, npm, scripted, shell } from "./command-interpreters.js";
import { addFile, addProgram } from "./command-walk.js";
import { ASSIGNMENT, unwrap } from "./command-wrappers.js";
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const PYTHON = /^python(?:\d+(?:\.\d+)?)?$/;
const LEADS = new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{"]);
const ENDS = new Set(["fi", "done", "}"]);
const UNMODELED = new Set(["case", "esac", "function", "select", "coproc", "eval", "trap"]);
const NPX_QUIET = ["--yes", "-y", "--no", "--no-install", "-q", "--quiet"];
const PYTHON_FLAGS = { inline: new Set(["-c"]), bool: /^-[uBOEsSIqbdv]+$/, valued: new Set(["-W", "-X"]) };
const PERL_FLAGS = { inline: new Set(["-e", "-E"]), bool: /^-[wWtTsnpalc0]+$/, valued: new Set(["-I", "-M", "-m"]) };
const RUBY_FLAGS = { inline: new Set(["-e"]), bool: /^-[wWvdnpalc]+$/, valued: new Set(["-I", "-r"]) };
const bareWords = (words) => {
    const kept = words.slice(Math.max(0, words.findIndex((x) => !LEADS.has(x) && !ENDS.has(x))));
    const start = kept.findIndex((x) => !ASSIGNMENT.test(x));
    return start === -1 ? [] : kept.slice(start);
};
const unwrapped = (command, words) => {
    for (;;) {
        const stripped = bareWords(words);
        if (stripped.length === 0)
            return undefined;
        const next = unwrap(command, stripped);
        if (next === undefined || next.length === 0)
            return undefined;
        if (next === stripped)
            return stripped;
        words = next;
    }
};
const directoryOf = ({ w, cwd, form, args }) => {
    const target = args.find((a) => !a.startsWith("-"));
    if (target === undefined)
        return cwd;
    if (target.includes("$")) {
        refuseCommand(w, `${form}, which changes to a folder named through a variable`, []);
        return cwd;
    }
    return resolve(cwd, target);
};
const leavesAlone = ({ cmd }) => cmd === "for";
const sourced = (call) => {
    const { w, cmd, args, cwd, form } = call;
    if (UNMODELED.has(cmd)) {
        refuseCommand(w, `${form}, a ${cmd} construct Warden does not resolve`, argumentFiles(w, cwd, args));
        return true;
    }
    if (cmd !== "source" && cmd !== ".")
        return false;
    if (args[0] === undefined)
        refuseCommand(w, `${form}, which names no script`, []);
    else
        addProgram(w, { cwd, word: args[0], form, rest: args.slice(1), kind: "shell" });
    return true;
};
const shelled = (call) => {
    const { cmd } = call;
    if (SHELLS.has(cmd))
        shell(call);
    else if (cmd === "node" || cmd === "tsx" || cmd === "ts-node")
        nodeLike(call);
    else
        return false;
    return true;
};
const npxCommand = (call) => {
    if (call.cmd !== "npx")
        return false;
    const [first, ...rest] = call.args;
    if (first === "tsx" || first === "ts-node") {
        nodeLike({ ...call, cmd: first, args: rest });
        return true;
    }
    const [bin, ...more] = call.args.filter((a) => !NPX_QUIET.includes(a));
    if (bin === undefined || bin.startsWith("-"))
        refuseCommand(call.w, `${call.form}, which names no program`, []);
    else
        bare({ ...call, cmd: bin, args: more });
    return true;
};
const scriptFlags = (cmd) => PYTHON.test(cmd) ? PYTHON_FLAGS : cmd === "perl" ? PERL_FLAGS : cmd === "ruby" ? RUBY_FLAGS : undefined;
const scriptedCommand = (call) => {
    const flags = scriptFlags(call.cmd);
    if (flags !== undefined)
        scripted(call, flags);
    else if (call.cmd === "awk" || call.cmd === "gawk" || call.cmd === "sed")
        fileFlag(call);
    else
        return false;
    return true;
};
const denoCommand = (call) => {
    if (call.args[0] === "run")
        deno({ ...call, args: call.args.slice(1) });
    else
        refuseCommand(call.w, `${call.form}, a deno subcommand Warden does not resolve`, argumentFiles(call.w, call.cwd, call.args));
};
const runtimeCommand = (call) => {
    const { cmd } = call;
    if (cmd === "deno")
        denoCommand(call);
    else if (cmd === "bun")
        bun(call);
    else if (cmd === "npm")
        npm(call);
    else if (cmd === "pnpm" || cmd === "yarn")
        localPackageRunner(call);
    else
        return false;
    return true;
};
const pathCommand = (call) => {
    const { w, cwd, cmd, form, args } = call;
    if (cmd.includes("$"))
        addProgram(w, { cwd, word: cmd, form, rest: args });
    else if (cmd.includes("/"))
        addFile(w, cwd, cmd);
    else
        bare(call);
    return true;
};
const HANDLERS = [leavesAlone, sourced, shelled, npxCommand, scriptedCommand, runtimeCommand, pathCommand];
export const simple = (w, all, cwd) => {
    const lead = all.findIndex((x) => !LEADS.has(x) && !ENDS.has(x));
    if (lead === -1)
        return cwd;
    const form = `\`${all.slice(lead).join(" ")}\``;
    const words = unwrapped({ w, cwd, form }, all.slice(lead));
    if (words === undefined)
        return cwd;
    const [cmd, ...args] = words;
    if (cmd === undefined)
        return cwd;
    if (cmd === "cd")
        return directoryOf({ w, cwd, form, cmd, args });
    const call = { w, cwd, form, cmd, args };
    for (const handler of HANDLERS)
        if (handler(call))
            break;
    return cwd;
};
