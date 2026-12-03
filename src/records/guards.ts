import { Ajv, type ValidateFunction } from "ajv";
import schema from "../../schema/records.schema.json" with { type: "json" };
import type { Capability, Pack, Practice, ProjectConfig, Term } from "./types.js";

export type PackRecord = Omit<Pack, "file" | "practices" | "capabilities"> & {
  practices: Omit<Practice, "pack">[];
  capabilities?: Omit<Capability, "pack">[];
};

interface RecordsByKind {
  term: Term;
  config: ProjectConfig;
  pack: PackRecord;
  capability: Omit<Capability, "pack">;
}

let ajv: Ajv | undefined;

export function recordValidator<K extends keyof RecordsByKind>(kind: K): ValidateFunction<RecordsByKind[K]> {
  ajv ??= new Ajv().addSchema(schema);
  const key = `records#/$defs/${kind}`;
  const validate = ajv.getSchema<RecordsByKind[K]>(key);
  if (validate === undefined) throw new Error(`records.schema.json does not define ${key}`);
  return validate;
}
