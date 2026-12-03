var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { pathToFileURL } from "node:url";
const [script, ...modes] = process.argv.slice(2);
if (!script)
    throw new Error("A pack check script is required.");
const { default: runSelected } = await import(__rewriteRelativeImportExtension(pathToFileURL(script).href));
const rows = await runSelected(modes);
process.stdout.write(`\nWARDEN_PACK_RESULTS ${JSON.stringify(rows)}\n`);
