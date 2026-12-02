export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function errnoCode(cause: unknown): unknown {
  if (cause === null || cause === undefined) throw new Error(`A system call threw ${cause} instead of an Error.`);
  return isRecord(cause) ? cause.code : undefined;
}

export function messageOf(cause: unknown): unknown {
  if (cause === null || cause === undefined) throw new Error(`A command threw ${cause} instead of an Error.`);
  return isRecord(cause) ? cause.message : undefined;
}
