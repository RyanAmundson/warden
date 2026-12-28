import { it } from "vitest";
import { create } from "./create.js";
import { checkSystemOneAdapter } from "./system-one-adapter.conformance.js";

it("checks the system-one adapter contract", () => checkSystemOneAdapter(create));
