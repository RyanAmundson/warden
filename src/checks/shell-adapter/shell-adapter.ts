import type { Adapter } from "../../adapters/types.js";

export type CreateShellAdapter = () => Adapter & { id: "shell"; independentRules: true };
