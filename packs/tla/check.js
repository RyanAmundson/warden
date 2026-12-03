import { canonicalPath, directoryNames, fileBytes, linkStatus, processText, rmSync, snapshot as readSnapshot, temporaryDirectory, writeFileSync } from "./dist/io.js";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const TLC_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const TLC_VIOLATIONS = new Map([
  [10, [2104]],
  [11, [2114]],
  [12, [2107, 2110]],
  [13, [2108, 2112, 2116]],
  [14, [2132]],
]);
const TLC_TIMEOUT_MS = 20_000;

const firstLine = (text) => text?.trim().split(/\r?\n/, 1)[0];

const diagnostics = (output) => [...output.matchAll(/^@!@!@STARTMSG (\d+):[12] @!@!@\r?\n([^\r\n]+)/gm)];

const counterexampleTrace = (model, output, counterexample) => {
  const states = [...output.matchAll(/^@!@!@STARTMSG \d+:4 @!@!@\r?\n([\s\S]*?)\r?\n@!@!@ENDMSG \d+ @!@!@/gm)];
  const trace = states.slice(-2).map(([, state]) => state);
  return { code: 1, message: [...trace, `${model}.tla: ${counterexample[2]}`].join("\n") };
};

const stoppedDetail = (result, messages) => {
  const parser = result.stdout.match(/\*\*\*Parse Error\*\*\*\r?\n([^\r\n]+)(?:\r?\n(Encountered [^\r\n]+))?/);
  const semantic = result.stdout.match(/^\*\*\* Errors: \d+\r?\n([\s\S]*?)(?=^@!@!@STARTMSG)/m)?.[1];
  const semanticDetail = semantic?.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 3).join(" ");
  return parser ? parser.slice(1).filter(Boolean).join(" ") : semanticDetail || (messages[0]?.[2] ?? firstLine(result.stderr));
};

export function interpretTlc(model, result) {
  if (result.error) throw new Error(`${model}.tla: ${result.error.message}`);
  if (result.status === 0) return { code: 0 };
  const messages = diagnostics(result.stdout);
  const counterexample = messages.find(([, code]) => TLC_VIOLATIONS.get(result.status)?.includes(Number(code)));
  if (counterexample) return counterexampleTrace(model, result.stdout, counterexample);
  const detail = stoppedDetail(result, messages);
  const reason = detail?.trim() || `TLC exited with status ${result.status ?? result.signal}`;
  throw new Error(`${model}.tla: TLC stopped without a model verdict. ${reason.slice(0, 600)}`);
}

const regularBytes = (file) => {
  if (!readSnapshot(linkStatus(file)).isFile()) throw new Error(`Use a regular file at ${file}`);
  return readSnapshot(fileBytes(file));
};

function modelPath() {
  const { model } = JSON.parse(process.env.WARDEN_SETTINGS ?? "{}");
  if (typeof model !== "string" || !/^(?:[\w-]+\/)*[A-Za-z][A-Za-z0-9_]*$/.test(model)) {
    throw new Error("Set the tla pack's model to a project-relative module path without the .tla extension");
  }
  return model;
}

export const tlcJarPath = () => process.env.WARDEN_TLC_JAR ?? join(homedir(), ".local", "share", "warden", "local-tools", "tla2tools-1.7.4.jar");

export function pinnedTlcJar() {
  const jar = tlcJarPath();
  if (!isAbsolute(jar)) throw new Error("WARDEN_TLC_JAR must name an absolute path to the official TLC 1.7.4 JAR");
  let jarBytes;
  try {
    jarBytes = regularBytes(readSnapshot(canonicalPath(jar)));
  } catch (error) {
    throw new Error(`The official TLC 1.7.4 JAR is unavailable at ${jar}: ${error.message}`);
  }
  if (createHash("sha256").update(jarBytes).digest("hex") !== TLC_SHA256) {
    throw new Error(`The JAR at ${jar} does not match the pinned official TLC 1.7.4 release`);
  }
  return jarBytes;
}

function modelDirectory(root, model) {
  const directory = readSnapshot(canonicalPath(resolve(root, dirname(model))));
  const parent = relative(root, directory);
  if (parent === ".." || parent.startsWith(`..${sep}`) || isAbsolute(parent)) {
    throw new Error("Keep the model directory inside the project");
  }
  return directory;
}

function run() {
  const model = modelPath();
  const jarBytes = pinnedTlcJar();
  const root = readSnapshot(canonicalPath(process.cwd()));
  const directory = modelDirectory(root, model);
  const module = basename(model);
  const modules = readSnapshot(directoryNames(directory)).filter((file) => file.endsWith(".tla"));
  if (!modules.includes(`${module}.tla`)) throw new Error(`Add the selected module at ${model}.tla`);
  const config = `${module}.cfg`;
  const scratch = readSnapshot(temporaryDirectory(join(tmpdir(), "warden-tlc-")));
  try {
    const tool = join(scratch, "tla2tools.jar");
    writeFileSync(tool, jarBytes);
    for (const file of [...modules, config]) writeFileSync(join(scratch, file), regularBytes(join(directory, file)));
    const result = readSnapshot(processText("java", [
      "-Xmx512m", "-XX:+UseParallelGC", `-Duser.home=${scratch}`, "-cp", tool, "tlc2.TLC",
      "-tool", "-workers", "1", "-metadir", join(scratch, "states"), "-config", config, `${module}.tla`,
    ], {
      cwd: scratch,
      env: { PATH: process.env.PATH, LANG: "C.UTF-8" },
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: TLC_TIMEOUT_MS,
      killSignal: "SIGKILL",
    }));
    const verdict = interpretTlc(model, result);
    if (verdict.message !== undefined) console.log(verdict.message);
    return verdict.code;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    process.exitCode = run();
  } catch (error) {
    console.error(`${error.message.replace(/\.$/, "")}. Next action: check the TLC JAR, Java on PATH, and the selected model and configuration.`);
    process.exitCode = 2;
  }
}
