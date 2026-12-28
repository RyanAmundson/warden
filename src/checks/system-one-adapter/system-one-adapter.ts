import type { Adapter } from "../../adapters/types.js";

export type CreateSystemOneAdapter = () => Adapter & { id: "system-one"; wholeTree: true };
