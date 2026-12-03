import { pathToFileURL } from "node:url";

const [script, ...modes] = process.argv.slice(2);
if (!script) throw new Error("A pack check script is required.");
const { default: runSelected } = await import(pathToFileURL(script).href);
const rows = await runSelected(modes);
process.stdout.write(`\nWARDEN_PACK_RESULTS ${JSON.stringify(rows)}\n`);
