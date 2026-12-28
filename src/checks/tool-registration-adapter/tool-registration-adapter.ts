import type { Adapter } from "../../adapters/types.js";

export type CreateToolRegistrationAdapter = () => Adapter & { id: "tool"; wholeTree: true };
