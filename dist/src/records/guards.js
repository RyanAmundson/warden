import { Ajv } from "ajv";
import schema from "../../schema/records.schema.json" with { type: "json" };
let ajv;
export function recordValidator(kind) {
    ajv ??= new Ajv().addSchema(schema);
    const key = `records#/$defs/${kind}`;
    const validate = ajv.getSchema(key);
    if (validate === undefined)
        throw new Error(`records.schema.json does not define ${key}`);
    return validate;
}
