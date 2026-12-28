import assert from "node:assert/strict";
import type { CreateToolRegistrationAdapter } from "./tool-registration-adapter.js";

export async function checkToolRegistrationAdapter(create: CreateToolRegistrationAdapter): Promise<void> {
  const adapter = create();
  assert.equal(adapter.id, "tool");
  assert.equal(adapter.wholeTree, true);
  await assert.rejects(adapter.run([{
    id: "contract", implementation: "tool:registration", kind: "lint",
    scope: "project", runs: ["boundary"], budgetMs: 5000, version: 1,
  }], [], { root: ".", generatedDir: ".warden/generated" }), /needs a comparison base/);
}
