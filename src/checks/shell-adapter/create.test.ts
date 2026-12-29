import { it } from "vitest";
import { create } from "./create.js";
import { checkShellAdapter } from "./shell-adapter.contract.js";

it("checks the shell adapter contract", () => checkShellAdapter(create));
