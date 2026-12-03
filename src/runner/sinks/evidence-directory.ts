import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export async function ensureEvidenceDirectory(home: string): Promise<string> {
  const directory = join(home, "evidence");
  await mkdir(directory, { recursive: true });
  return directory;
}
