import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

const pack = resolve(import.meta.dirname, "../packs/e2e-coverage");
const manifest = parse(readFileSync(join(pack, "pack.yaml"), "utf8"));
const settings = manifest.settings.examples[0];
const example: Record<string, string> = manifest.practices[0].guardrails[0].mustPass;

it("requires fresh executions for new registrations and required journeys", () => {
  const root = mkdtempSync(join(tmpdir(), "warden-coverage-test-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  const run = (config = settings) => {
    const result = spawnSync(process.execPath, [join(pack, "check.js")], {
      cwd: root, encoding: "utf8", env: { ...process.env, WARDEN_SETTINGS: JSON.stringify(config) },
    });
    if (result.error) throw result.error;
    return result;
  };
  try {
    git("init", "-q", "-b", "main");
    for (const [path, content] of Object.entries(example)) writeFileSync(join(root, path), content);
    git("add", ".");
    git("-c", "user.name=Coverage", "-c", "user.email=coverage@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "Add the file listing command");
    const passed = run();
    expect(passed.status, passed.stderr).toBe(0);
    expect(JSON.parse(passed.stdout)).toMatchObject({ head: git("rev-parse", "HEAD").toString().trim(), commands: ["list"], tests: 1 });
    expect(run({}).stderr).toContain("Configure inventory");
    expect(run({ ...settings, suites: ["other/*.e2e.test.mjs"] }).stderr).toContain("No end-to-end test files");
    const routes = join(root, "routes.mjs");
    writeFileSync(routes, 'console.log(JSON.stringify({commands:["list","list files"],routes:["files"]}));');
    const gap = run({ ...settings, journeys: ["list", "open"] });
    expect(gap.status).toBe(1);
    expect(gap.stderr).toContain("command list files");
    expect(gap.stderr).toContain("route files");
    expect(gap.stderr).toContain("journey open");
    writeFileSync(routes, example["routes.mjs"]!);
    const test = join(root, "list.e2e.test.mjs");
    writeFileSync(test, example["list.e2e.test.mjs"]!.replace(/ +appendFileSync\(.+/, ""));
    expect(run().stderr).toContain("No command or route evidence");
    writeFileSync(test, example["list.e2e.test.mjs"]!.replace('test("list"', 'test("other"'));
    expect(run().stderr).toContain("outside a completed test");
    writeFileSync(test, example["list.e2e.test.mjs"] + '\nimport {writeFileSync} from "node:fs"; writeFileSync("changed.txt", "changed");');
    expect(run().stderr).toContain("Project changed");
    writeFileSync(test, example["list.e2e.test.mjs"] + '\nthrow new Error("Cannot list files");');
    expect(run().status).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
