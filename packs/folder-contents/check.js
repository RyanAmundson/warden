import * as constants from "node:constants";
import { directoryItems, existingLinkStatus, firstValueFrom, openFile, snapshot as readSnapshot } from "./dist/io.js";
import { join, relative } from "node:path";

const sourceExtension = /\.(?:sh|bash|zsh|fish|ksh|pyw?|pyc|rb|pl|pm|lua|tcl|php|[cm]?[jt]s|[jt]sx|swift|go|rs|java|cs|ps1|psm1|bat|cmd|vbs|awk|sed|iife)$/i;
const readBatchSize = 32;

async function hasShebang(file) {
  const prefix = Buffer.alloc(2);
  const fd = await firstValueFrom(openFile(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)));
  try {
    const { bytesRead } = await fd.read(prefix, 0, prefix.length, 0);
    return bytesRead === 2 && prefix.toString() === "#!";
  } finally {
    await fd.close();
  }
}

function configuredDirectory(root, folder) {
  let directory = root;
  for (const component of folder.split("/")) {
    directory = join(directory, component);
    const entry = readSnapshot(existingLinkStatus(directory));
    if (entry === undefined) return undefined;
    if (!entry.isDirectory()) throw new Error(`${folder} must be a directory inside the checkout: ${directory}`);
  }
  return directory;
}

async function scan(root, folder, scripts) {
  const directory = configuredDirectory(root, folder);
  if (directory === undefined) return false;
  const candidates = [];
  for (const entry of readSnapshot(directoryItems(directory, { recursive: true, withFileTypes: true }))) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const file = join(entry.parentPath, entry.name);
    if (sourceExtension.test(entry.name)) scripts.add(relative(root, file));
    else if (entry.isFile()) candidates.push(file);
  }
  for (let offset = 0; offset < candidates.length; offset += readBatchSize) {
    await Promise.all(candidates.slice(offset, offset + readBatchSize).map(async (file) => {
      if (await hasShebang(file)) scripts.add(relative(root, file));
    }));
  }
  return true;
}

try {
  const root = process.cwd();
  const { folders } = JSON.parse(process.env.WARDEN_SETTINGS ?? "{}");
  const scripts = new Set();
  let checked = false;
  for (const folder of folders) if (await scan(root, folder, scripts)) checked = true;
  if (!checked) console.log("WARDEN_NOT_APPLICABLE No configured output folder exists in this checkout.");
  if (scripts.size > 0) {
    for (const file of [...scripts].sort()) console.error(file);
    console.error(`Found ${scripts.size} script or source file(s). Next action: move these files to the tools that own them.`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
