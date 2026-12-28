import assert from "node:assert/strict";
import type { CreateSystemOneAdapter } from "./system-one-adapter.js";

export async function checkSystemOneAdapter(create: CreateSystemOneAdapter): Promise<void> {
  const adapter = create();
  assert.equal(adapter.id, "system-one");
  assert.equal(adapter.wholeTree, true);
  await assert.rejects(adapter.run([{
    id: "contract", implementation: "system-one:noul", kind: "model",
    scope: "project", runs: ["boundary"], budgetMs: 5000, version: 1,
  }], [], { root: ".", generatedDir: ".warden/generated" }), /Supply an exact model version/);
}
