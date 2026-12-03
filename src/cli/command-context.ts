import { commandText } from "../io/sources/process-output.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { errnoCode } from "./type-guards.js";

export function oneOf<T extends string>(command: string, name: string, value: string, allowed: readonly T[]): T {
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined) throw new Error(`--${name} must be one of ${allowed.join(", ")}. Next action: run warden ${command} --help`);
  return match;
}

export function root(): string {
  try {
    return readSnapshot(commandText("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })).trim();
  } catch (cause) {
    if (errnoCode(cause) === "ENOENT") {
      throw new Error("Git is not available. Next action: install git and put it on PATH, then run the command again");
    }
    throw new Error(`${process.cwd()} is not a git repository; run warden inside the project's git checkout`);
  }
}
