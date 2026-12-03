import { createRequire } from "node:module";
import { join } from "node:path";
import { findWardenRoot } from "../records/load.js";
import type { Guardrail } from "../records/types.js";

export const bundledTlcRule = (rule: Guardrail): boolean =>
  rule.id === "warden-tla-model" && rule.packDir === join(findWardenRoot(), "packs/tla");

const checker = (): { tlcJarPath(): string; pinnedTlcJar(): Buffer } =>
  createRequire(import.meta.url)(join(findWardenRoot(), "packs/tla/check.js"));

export const tlcEnvironment = (rule: Guardrail): NodeJS.ProcessEnv =>
  bundledTlcRule(rule) ? { WARDEN_TLC_JAR: checker().tlcJarPath() } : {};

export const missingTlcJar = (): string | undefined => {
  try {
    checker().pinnedTlcJar();
    return undefined;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return error.message;
  }
};
