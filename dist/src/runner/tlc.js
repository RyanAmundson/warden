import { createRequire } from "node:module";
import { join } from "node:path";
import { findWardenRoot } from "../records/load.js";
export const bundledTlcRule = (rule) => rule.id === "warden-tla-model" && rule.packDir === join(findWardenRoot(), "packs/tla");
const checker = () => createRequire(import.meta.url)(join(findWardenRoot(), "packs/tla/check.js"));
export const tlcEnvironment = (rule) => bundledTlcRule(rule) ? { WARDEN_TLC_JAR: checker().tlcJarPath() } : {};
export const missingTlcJar = () => {
    try {
        checker().pinnedTlcJar();
        return undefined;
    }
    catch (error) {
        if (!(error instanceof Error))
            throw error;
        return error.message;
    }
};
