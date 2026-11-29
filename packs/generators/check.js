import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { matchesGlob } from "node:path";

const MARKER = /^\W*warden:generated-(begin|end)\s+(\S+)(?:\s+sha256:([0-9a-f]{64})\b)?/;
const OUTPUT_LINES = 10;
const LISTED_FILES = 5;

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const rerun = (generators, name) => {
  const declared = generators.find((g) => g.name === name);
  return declared === undefined
    ? `rerun generator ${name}, and declare it under the generators setting of the generators pack in .warden/config.yaml so Warden can name its command`
    : `run \`${declared.fix}\` instead of editing the region by hand`;
};

export function regionFindings(file, text, generators) {
  const found = [];
  const report = (line, problem, name) => found.push(`${file}:${line}: ${problem}. Next action: ${rerun(generators, name)}.`);
  let open;
  let offset = 0;
  for (const [i, line] of text.split("\n").entries()) {
    const start = offset;
    offset += line.length + 1;
    const marker = MARKER.exec(line);
    if (marker === null) continue;
    const [, edge, name, hash] = marker;
    if (edge === "begin") {
      if (open !== undefined) report(i + 1, `the generated region ${name} begins before region ${open.name}, which begins on line ${open.line}, ends`, open.name);
      if (hash === undefined) report(i + 1, `the generated region ${name} has no sha256:<hash> on its begin marker`, name);
      open = { name, hash, line: i + 1, start: offset };
    } else if (open === undefined || open.name !== name) {
      report(i + 1, `the generated region ${name} ends here but does not begin above`, name);
    } else {
      if (open.hash !== undefined && sha256(text.slice(open.start, start)) !== open.hash) {
        report(open.line + 1, `the generated region ${name} no longer matches the hash its generator wrote`, name);
      }
      open = undefined;
    }
  }
  if (open !== undefined) report(open.line, `the generated region ${open.name} has no warden:generated-end ${open.name} marker`, open.name);
  return found;
}

const tail = (text) => text.trimEnd().split("\n").filter((l) => l !== "").slice(-OUTPUT_LINES).map((l) => `  ${l}`);

export function outputFindings(files, generators, run) {
  return generators.filter((g) => g.check !== undefined).flatMap((g) => {
    const owned = files.filter((file) => g.paths.some((glob) => matchesGlob(file, glob)));
    if (owned.length === 0) return [];
    const result = run(g.check);
    if (result.error !== undefined) throw new Error(`\`${g.check}\` did not start: ${result.error.message}`);
    if (result.status === 0) return [];
    const named = owned.length > LISTED_FILES ? `${owned.slice(0, LISTED_FILES).join(", ")}, and ${owned.length - LISTED_FILES} more files` : owned.join(", ");
    const differ = owned.length === 1 ? "differs" : "differ";
    return [...tail(`${result.stdout ?? ""}${result.stderr ?? ""}`), `${named} ${differ} from what generator ${g.name} produces: \`${g.check}\` exited with ${result.status ?? result.signal}. Next action: run \`${g.fix}\` and keep what it writes; do not edit generated files by hand.`];
  });
}

const shell = (command) => spawnSync(command, { shell: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });

const git = (...args) => {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error !== undefined || result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.error?.message || "").trim()}`);
  return result.stdout.split("\0").filter((f) => f !== "");
};

export function changedFiles(base) {
  const since = base ? ["diff", "--name-only", "-z", git("merge-base", base, "HEAD")[0].trim()] : ["ls-files", "-z", "--cached"];
  return [...new Set([...git(...since), ...git("ls-files", "-z", "--others", "--exclude-standard")])].filter((f) => existsSync(f) && statSync(f).isFile()).sort();
}

function run(mode) {
  const { generators = [] } = JSON.parse(process.env.WARDEN_SETTINGS ?? "{}");
  const files = changedFiles(process.env.WARDEN_BASE);
  if (mode === "outputs") return outputFindings(files, generators, shell);
  if (mode !== "regions") throw new Error(`unknown mode ${mode}; use regions or outputs`);
  return files.flatMap((file) => {
    const text = readFileSync(file, "utf8");
    return text.includes("warden:generated-") ? regionFindings(file, text, generators) : [];
  });
}

if (import.meta.main) {
  try {
    const findings = run(process.argv[2]);
    for (const line of findings) console.log(line);
    process.exitCode = findings.length > 0 ? 1 : 0;
  } catch (error) {
    console.error(`${error.message.replace(/\.$/, "")}. Next action: run this check through warden check, and make each declared check command runnable from the project root.`);
    process.exitCode = 2;
  }
}
