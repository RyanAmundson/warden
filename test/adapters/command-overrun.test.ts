import { expect, it } from "vitest";
import { spawnBudgeted } from "../../src/adapters/cmd.js";

const run = (script: string, budgetMs: number) => spawnBudgeted("/bin/sh", ["-c", script], false, { cwd: process.cwd(), budgetMs, env: {}, signal: undefined });

const holdEventLoop = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

it("keeps the result of a command that finished just before its limit was enforced", async () => {
  const result = run("echo checked; exit 3", 100);
  holdEventLoop(1_000);
  await expect(result).resolves.toMatchObject({ code: 3, stdout: "checked\n", killed: process.platform !== "darwin" });
});

it("stops a command and its children at the limit", async () => {
  const result = await run("sleep 30 & sleep 30", 200);
  expect(result).toMatchObject({ code: null, signal: "SIGKILL", killed: true });
  expect(result.ms).toBeLessThan(15_000);
});

it("stops children that outlive a finished command", async () => {
  const result = await run("sleep 30 & exit 0", 500);
  expect(result).toMatchObject({ code: 0, killed: true });
  expect(result.ms).toBeLessThan(15_000);
});
