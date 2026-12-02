import { requireNode25 } from "./node-version.js";
try {
    requireNode25(process.versions.node);
}
catch (cause) {
    process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`);
    process.exit(2);
}
