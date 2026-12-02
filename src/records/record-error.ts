import type { ErrorObject, ValidateFunction } from "ajv";

export class RecordError extends Error {
  override readonly message: string;

  constructor(
    public readonly file: string,
    public readonly pointer: string,
    message: string,
  ) {
    super(`${file} ${pointer}: ${message}`);
    this.message = message;
    this.name = "RecordError";
  }
}

export function textOf(params: Record<string, unknown>, key: "additionalProperty" | "missingProperty"): string | undefined {
  const value = params[key];
  return typeof value === "string" ? value : undefined;
}

const leafOf = (pointer: string): string => pointer.split("/").at(-1) ?? "";

function pointerOf(error: ErrorObject): string {
  const leaf = textOf(error.params, "additionalProperty") ?? textOf(error.params, "missingProperty");
  return leaf === undefined ? error.instancePath : `${error.instancePath}/${leaf}`;
}

const SHAPES: Record<string, string> = {
  id: "a skill id starts with a lowercase letter or digit and contains only those characters and hyphens",
  mustFail: "an example is a non-empty string or a map of relative paths to file contents",
  mustPass: "an example is a non-empty string or a map of relative paths to file contents",
  implementation: "an implementation is <adapter>:<target>, such as eslint:no-var",
  command: "a command replacement uses a single line of unquoted command words and arguments",
};

export function invalid(file: string, validate: ValidateFunction): RecordError {
  const shaped = (validate.errors ?? []).find((e) => ["anyOf", "pattern"].includes(e.keyword) && SHAPES[leafOf(e.instancePath)] !== undefined);
  if (shaped !== undefined) {
    const leaf = leafOf(shaped.instancePath);
    const parent = shaped.instancePath.slice(0, -leaf.length - 1);
    return new RecordError(file, shaped.instancePath, `${SHAPES[leaf]}. Next action: fix ${leaf} at ${parent} in ${file}, then run warden compile.`);
  }
  const error = (validate.errors ?? []).find((e) => e.keyword !== "if");
  if (error === undefined) return new RecordError(file, "", "record failed validation");
  const missingProperty = textOf(error.params, "missingProperty");
  const next = missingProperty === undefined ? "" : `. Next action: add ${missingProperty} at ${error.instancePath} in ${file}, then run warden compile.`;
  return new RecordError(file, pointerOf(error), `${error.message ?? "invalid"}${next}`);
}
