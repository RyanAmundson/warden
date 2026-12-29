import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { create } from "../../src/checks/shell-adapter/create.js";
import { simpleCommands } from "../../src/adapters/shell-commands.js";
import { readBundledPacks } from "../../src/records/load.js";
import { conformance } from "./conformance.js";
import { treeSet } from "./tree-pack.js";

const root = resolve(import.meta.dirname, "../..");
const packs = await readBundledPacks(root);
const rule = packs.flatMap((pack) => pack.practices).flatMap((practice) => practice.guardrails).find((g) => g.id === "resource-full-test-suite")!;
const reported = async (agentCommand: string): Promise<string[]> => {
  const [result] = await create().run([rule], [], { root, generatedDir: "", agentCommand });
  return result!.violations.map((v) => v.message);
};

const shellAdapter = create();

it("judges each command file in a tree", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "warden-shell-conformance-"));
  try {
    await writeFile(join(fixture, "all.sh"), "npm test\n");
    await writeFile(join(fixture, "one.sh"), "npm test -- src/a.test.ts\n");
    await conformance(shellAdapter, fixture, [rule], treeSet(rule), ["all.sh", "one.sh"], [
      { guardrail: rule.id, file: "all.sh", line: 1, message: "npm test runs every test.", doThis: expect.stringContaining("Run only the tests that cover your change") },
    ]);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

describe("the full test suite rule", () => {
  it.each([
    "npx vitest run",
    "npm test",
    "npm t",
    "npm run test:run 2>&1 | tail -20",
    "pnpm -s test",
    "cd /tmp/wt && npx vitest run",
    "node scripts/run-vitest.mjs run --project unit",
    "node node_modules/vitest/vitest.mjs run",
    "npx vitest run --reporter=dot",
    "npx --no-install vitest run --config vitest.config.ts",
    "npx vitest run -t 'one name'",
    "cat <<EOF\nhello\nEOF\nnpx vitest run",
    "caffeinate -i npm test",
    "env CI=1 npm test",
    "until npm test; do sleep 1; done",
    "echo $(npm test)",
    "python3 -m pytest",
    "npm exec -- jest",
  ])("reports %s", async (command) => {
    expect(await reported(command)).toHaveLength(1);
  });

  it.each([
    "npx vitest run src/a.test.ts",
    "npx vitest run 'src/[plugins]/git-hooks'",
    "npx vitest run CompactMenuButton.test --maxWorkers=2",
    'T=src/a.test.ts; npx vitest run "$T"',
    "npx vitest run --dir src/x",
    "npx vitest related --run src/a.ts",
    "npx vitest run --changed main",
    "npx vitest run --config /tmp/one.config.ts",
    "git diff --name-only | xargs -0 timeout 600 npx vitest run --maxWorkers=2",
    "P=(npx playwright test --project=storybook)\n$P e2e/a.spec.ts",
    "npx playwright test --grep Login",
    "npx playwright test --list",
    "npm test -- --dry-run",
    "npx vitest --version",
    "FULL_SUITE=1 npx vitest run",
    "env FULL_SUITE=1 npm test",
    "export FULL_SUITE=1; npm test",
    "npm run test:plugin -- glossary",
    "npm run typecheck:electron-tests",
    "npm run test-skips:lint",
    'git commit -m "fix npm test"',
    "grep -r vitest package.json",
    "ls node_modules/.bin/vitest",
    "pgrep -f 'vitest|jest'",
    "cat > run.sh <<'E'\nnpx vitest run\nE",
    "remote-compute check -- npm test",
    "node scripts/check-vitest-config.mjs",
    "",
  ])("stays quiet on %s", async (command) => {
    expect(await reported(command)).toEqual([]);
  });

  it("names only the test command, never the rest of the line", async () => {
    expect(await reported("TOKEN=secret npm test && curl -H 'x: secret' example.test")).toEqual(["npm test runs every test."]);
  });
});

it("splits nested and wrapped commands", () => {
  expect(simpleCommands("A=1 bash -c 'time npm test' & (cd x; ls)").map(({ words }) => words)).toEqual([[], ["npm", "test"], ["cd", "x"], ["ls"]]);
});
