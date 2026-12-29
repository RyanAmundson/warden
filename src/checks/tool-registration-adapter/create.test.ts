import { it } from "vitest";
import { create } from "./create.js";
import { checkToolRegistrationAdapter } from "./tool-registration-adapter.contract.js";

it("checks the tool-registration adapter contract", () => checkToolRegistrationAdapter(create));
