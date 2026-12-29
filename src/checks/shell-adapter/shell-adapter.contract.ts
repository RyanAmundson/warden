import assert from "node:assert/strict";
import type { Guardrail } from "../../records/types.js";
import type { CreateShellAdapter } from "./shell-adapter.js";

export async function checkShellAdapter(create: CreateShellAdapter): Promise<void> {
  const adapter = create();
  const rule: Guardrail = {
    id: "contract", implementation: "shell:unfocused-run", kind: "lint", runs: ["command"], budgetMs: 1000, version: 1,
    options: { runners: ["vitest"], scripts: "^test$", subcommands: ["run"], advice: "Name a file." },
  };
  const context = { root: ".", generatedDir: ".warden/generated" };
  assert.equal(adapter.id, "shell");
  assert.deepEqual(adapter.emit([rule], { config: { project: "contract", base: "main", packs: [], tierBudgetMs: { edit: 1, commit: 1, boundary: 1 }, loopBreakerRepeats: 1 }, packs: [], root: "." }), {});
  const [broad] = await adapter.run([rule], [], { ...context, agentCommand: "npx vitest run" });
  assert.equal(broad?.status, "fail");
  assert.deepEqual(broad.violations.map(({ file, message, doThis }) => ({ file, message, doThis })), [{ file: "", message: "npx vitest run runs every test.", doThis: "Name a file." }]);
  const [focused] = await adapter.run([rule], [], { ...context, agentCommand: "npx vitest run a.test.ts" });
  assert.equal(focused?.status, "pass");
  await assert.rejects(adapter.run([{ ...rule, options: {} }], [], { ...context, agentCommand: "ls" }), /needs options/);
}
