import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { matchesGlob } from "node:path";

// Only comment punctuation may come before a marker, so a quoted string that mentions one is not a marker.
const MARKER = /^[\s/#*;%!<{(-]*warden:generated-(begin|end)\s+([\w.:@/]+(?:-[\w.:@/]+)*)(?:\s+sha256:([0-9a-f]{64})(?!\w))?/;
const OUTPUT_LINES = 10;
const LISTED_FILES = 5;
// The cmd adapter keeps only the last 20 lines a check prints.
const SHOWN_LINES = 20;

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const rerun = (generators, name) => {
  const declared = generators.find((g) => g.name === name);
  return declared === undefined
    ? `rerun generator ${name}, and declare it under the generators setting of the generators pack in .warden/config.yaml so Warden can name its command`
    : `run \`${declared.fix}\` instead of editing the region by hand`;
};

const begun = (report, { i, offset, open, name, hash }) => {
  if (open !== undefined) report(i + 1, `the generated region ${name} begins before region ${open.name}, which begins on line ${open.line}, ends`, open.name);
  if (hash === undefined) report(i + 1, `the generated region ${name} has no sha256:<hash> on its begin marker`, name);
  return { name, hash, line: i + 1, start: offset };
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
      open = begun(report, { i, offset, open, name, hash });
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

const tail = (text) => text.trimEnd().split("\n").filter((l) => l !== "").slice(-OUTPUT_LINES).map((l) => ` ${l}`);

export function outputFindings(files, generators, run) {
  const findings = [];
  const output = [];
  for (const g of generators.filter((x) => x.check !== undefined)) {
    const owned = files.filter((file) => g.paths.some((glob) => matchesGlob(file, glob)));
    if (owned.length === 0) continue;
    const result = run(g.check);
    if (result.error !== undefined) throw new Error(`\`${g.check}\` did not start: ${result.error.message}`);
    if (result.status === 0) continue;
    const named = owned.length > LISTED_FILES ? `${owned.slice(0, LISTED_FILES).join(", ")}, and ${owned.length - LISTED_FILES} more files` : owned.join(", ");
    const differ = owned.length === 1 ? "differs" : "differ";
    output.push(...tail(`${result.stdout ?? ""}${result.stderr ?? ""}`).map((l) => `  ${g.name}:${l}`));
    findings.push(`${named} ${differ} from what generator ${g.name} produces: \`${g.check}\` exited with ${result.status ?? result.signal}. Next action: run \`${g.fix}\` and keep what it writes; do not edit generated files by hand.`);
  }
  return { findings, output };
}

export function printed({ findings, output = [] }) {
  const shown = findings.length > SHOWN_LINES
    ? [...findings.slice(0, SHOWN_LINES - 1), `${findings.length - SHOWN_LINES + 1} more findings are not shown. Next action: fix the findings above, then run warden check again.`]
    : findings;
  const room = SHOWN_LINES - shown.length;
  return [...output.slice(Math.max(0, output.length - room)), ...shown];
}

const shell = (command) => spawnSync(command, { shell: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });

const git = (...args) => {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error !== undefined || result.status !== 0) throw new Error(`git ${args.join(" ")} failed with ${result.error?.message ?? `exit ${result.status}`}: ${result.stderr.trim() || "no output"}`);
  return result.stdout.split("\0").filter((f) => f !== "");
};

function changedFiles(base) {
  const since = base ? ["diff", "--name-only", "--no-renames", "-z", git("merge-base", base, "HEAD")[0].trim()] : ["ls-files", "-z", "--cached"];
  return [...new Set([...git(...since), ...git("ls-files", "-z", "--others", "--exclude-standard")])].sort();
}

function run(mode) {
  const { generators = [] } = JSON.parse(process.env.WARDEN_SETTINGS ?? "{}");
  const files = changedFiles(process.env.WARDEN_BASE);
  if (mode === "outputs") return outputFindings(files, generators, shell);
  if (mode !== "regions") throw new Error(`unknown mode ${mode}; use regions or outputs`);
  const findings = files.filter((f) => existsSync(f) && statSync(f).isFile()).flatMap((file) => {
    const text = readFileSync(file, "utf8");
    return text.includes("warden:generated-") ? regionFindings(file, text, generators) : [];
  });
  return { findings };
}

if (import.meta.main) {
  try {
    const result = run(process.argv[2]);
    for (const line of printed(result)) console.log(line);
    process.exitCode = result.findings.length > 0 ? 1 : 0;
  } catch (error) {
    console.error(`${error.message.replace(/\.$/, "")}. Next action: run this check through warden check, and make each declared check command runnable from the project root.`);
    process.exitCode = 2;
  }
}
