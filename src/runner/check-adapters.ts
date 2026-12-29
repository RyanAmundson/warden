import type { CreateShellAdapter } from "../checks/shell-adapter/shell-adapter.js";
import type { CreateSystemOneAdapter } from "../checks/system-one-adapter/system-one-adapter.js";
import type { CreateToolRegistrationAdapter } from "../checks/tool-registration-adapter/tool-registration-adapter.js";
import { create as shell } from "../checks/shell-adapter/create.js";
import { create as systemOne } from "../checks/system-one-adapter/create.js";
import { create as toolRegistration } from "../checks/tool-registration-adapter/create.js";

export const createShellAdapter: CreateShellAdapter = shell;
export const createSystemOneAdapter: CreateSystemOneAdapter = systemOne;
export const createToolRegistrationAdapter: CreateToolRegistrationAdapter = toolRegistration;
