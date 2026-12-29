import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adapters, runGuardrails } from "../src/runner/run.js";
import { runExamples } from "../src/compiler/examples.js";
import { loadRecords } from "../src/records/load.js";
import type { Guardrail, RecordSet } from "../src/records/types.js";

const wardenRoot = resolve(import.meta.dirname, "..");
const config = (settings: string): string => [
  "warden: 0.1.0",
  "project: sample",
  "base: main",
  "packs:",
  "  - id: core",
  "    paths: [\"**/*.{ts,tsx,mts,cts,js,mjs,cjs}\"]",
  "  - id: plugin-compliance",
  "    paths: [\"**/*\"]",
  `    settings: ${settings}`,
  "tierBudgetMs: { edit: 1000, commit: 2000, boundary: 5000 }",
  "loopBreakerRepeats: 3",
  "",
].join("\n");

let root: string;
let written: string[];

const write = async (file: string, content: string): Promise<void> => {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), content);
  if (!file.startsWith(".")) written.push(file);
};

const load = async (settings = "{ plugins: [\"plugins/*\"], sharedCode: [libs], hostImports: [\"^@app/\"], legacyImports: [\"^@sdk/shims/\"], consoleFolders: [cli] }"): Promise<{ set: RecordSet; guardrails: Guardrail[] }> => {
  await write(".warden/config.yaml", config(settings));
  const set = await loadRecords(root, wardenRoot);
  return { set, guardrails: set.packs.find((p) => p.id === "plugin-compliance")?.practices.flatMap((x) => x.guardrails) ?? [] };
};

const findings = async (set: RecordSet, guardrails: Guardrail[], id: string) => {
  const g = guardrails.find((x) => x.id === id) as Guardrail;
  const adapter = adapters.get(g.implementation.slice(0, g.implementation.indexOf(":")));
  for (const [path, content] of Object.entries(adapter?.emit([g], set) ?? {})) await write(path, content);
  const [result] = await runGuardrails(set, [g], written, { root, generatedDir: join(root, ".warden/generated") });
  return result?.violations.map((v) => `${v.file}:${v.line} ${v.message}`);
};

const definition = (manifest: object): string => [
  "import { definePlugin } from \"./sdk.js\";",
  `export const notes = definePlugin({ manifest: ${JSON.stringify(manifest)}, main: () => import("./main/main.js") });`,
  "",
].join("\n");

const docs = async (folder: string): Promise<void> => {
  await write(`${folder}/README.md`, "# Notes\n");
  await write(`${folder}/CONTRACT.md`, "# Notes\n\nPublishes notes.list@1 and requests tags.search@1.\n");
  await write(`${folder}/CHANGELOG.md`, "## 2.0.0\n");
};

beforeEach(async () => {
  written = [];
  root = await mkdtemp(join(tmpdir(), "warden-plugin-compliance-"));
});

afterEach(() => rm(root, { recursive: true, force: true }));

describe("plugin-compliance pack", () => {
  it("has one Guardrail per checklist row, and every example holds", async () => {
    const { set: consumer } = await load();
    const pack = consumer.packs.find((p) => p.id === "plugin-compliance");
    if (!pack) throw new Error("The SDK consumer fixture must enable plugin-compliance.");
    const set = { ...consumer, packs: [pack] };
    const guardrails = pack.practices.flatMap((p) => p.guardrails);
    expect(guardrails.map((g) => g.id)).toEqual([
      "warden-pq-sdk-1", "warden-pq-sdk-2", "warden-pq-sdk-3", "warden-pq-world-1", "warden-pq-world-2", "warden-pq-effects-1", "warden-pq-logs-1", "warden-pq-docs-1",
      "warden-pq-interop-1", "warden-pq-interop-2", "warden-pq-interop-3", "warden-pq-interop-4", "warden-pq-interop-5", "warden-pq-interop-8", "warden-pq-interop-9", "warden-pq-interop-11", "warden-pq-interop-12", "warden-pq-workspace-1",
    ]);
    expect(guardrails.every((g) => g.runs.length === 1 && g.runs[0] === "boundary")).toBe(true);
    expect(await runExamples(set)).toEqual([]);
  }, 120_000);

  it.each([
    ["{}", ["passed", "passed", "passed"]],
    ["[", ["failed"]],
    ["[]", ["passed", "failed"]],
  ])("records the contract lock input and its validation for %s", async (lock, outcomes) => {
    const file = "plugins/notes/contracts.lock.json";
    await write("plugins/notes/sdk.js", "export const definePlugin = (value) => value;");
    await write("plugins/notes/plugin.ts", definition({ id: "notes", features: [] }));
    await write(file, lock);
    const { set, guardrails } = await load();
    const rule = guardrails.find(({ id }) => id === "warden-pq-interop-11")!;
    const adapter = adapters.get("module")!;
    for (const [path, content] of Object.entries(adapter.emit([rule], set))) await write(path, content);
    const [result] = await runGuardrails(set, [rule], written, { root, generatedDir: join(root, ".warden/generated") });
    expect(result?.inputs).toMatchObject({ pack: "plugin-compliance", coverage: "partial" });
    expect(result?.inputs?.files).toContainEqual(expect.objectContaining({
      path: file, source: "checkout", access: "read", outcome: "used", sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    }));
    expect(result?.inputs?.validation.filter(({ path }) => path === file).map(({ outcome }) => outcome)).toEqual(outcomes);
  });

  it("reports each source gap at its file and line, per plugin folder, so the baseline counts it per file", async () => {
    await docs("plugins/notes");
    await write("plugins/notes/sdk.js", "export const definePlugin = value => value;");
    await write("plugins/notes/plugin.ts", definition({ id: "notes", version: "2.0.0" }));
    await write("plugins/notes/main/main.ts", [
      "import { readFile } from \"node:fs/promises\";",
      "import type { Stats } from \"node:fs\";",
      "import { tags } from \"../../tags/main.js\";",
      "import { util } from \"../../../libs/util.js\";",
      "import { app } from \"@app/store\";",
      "// import { hidden } from \"@app/hidden\";",
      "export const read = () => readFile(\"x\");",
      "export const stop = setInterval(() => console.log(process.env.HOME), 1000);",
      "export const commit = (exec: (cmd: string, args: string[]) => void) => exec(\"git\", [\"-C\", dir, \"commit\"]);",
      "export type S = Stats;",
      "export const all = [tags, util, app];",
      "",
    ].join("\n"));
    await write("plugins/notes/main/main.test.ts", "import { shim } from \"@sdk/shims/host\";\nconsole.log(shim, fetch);\n");
    await write("plugins/notes/cli/run.ts", "console.log(\"ok\");\n");
    await write("plugins/tags/plugin.json", "{}\n");
    const { set, guardrails } = await load();
    expect(await findings(set, guardrails, "warden-pq-sdk-1")).toEqual([
      "plugins/tags/plugin.json:1 plugins/tags: plugin.ts is missing: the plugin declares itself with definePlugin there.",
      "plugins/tags/plugin.json:1 plugins/tags: plugin.json is a second copy of the declaration.",
    ]);
    expect(await findings(set, guardrails, "warden-pq-sdk-2")).toEqual([
      "plugins/notes/main/main.ts:3 main/main.ts: imports ../../tags/main.js, outside the plugin and its shared code",
      "plugins/notes/main/main.ts:5 main/main.ts: imports @app/store, which is host code or another plugin",
    ]);
    expect(await findings(set, guardrails, "warden-pq-sdk-3")).toEqual(["plugins/notes/main/main.test.ts:1 main/main.test.ts: imports the legacy bridge @sdk/shims/host"]);
    expect(await findings(set, guardrails, "warden-pq-world-1")).toEqual([
      "plugins/notes/main/main.ts:1 main/main.ts: imports node:fs/promises",
      "plugins/notes/main/main.ts:8 main/main.ts: reads process.env",
    ]);
    expect(await findings(set, guardrails, "warden-pq-world-2")).toEqual(["plugins/notes/main/main.ts:8 main/main.ts: polls with setInterval"]);
    expect(await findings(set, guardrails, "warden-pq-effects-1")).toEqual(["plugins/notes/main/main.ts:9 main/main.ts: runs git commit"]);
    expect(await findings(set, guardrails, "warden-pq-logs-1")).toEqual(["plugins/notes/main/main.ts:8 main/main.ts: console.log"]);
    expect(await findings(set, guardrails, "warden-pq-docs-1")).toEqual([
      "plugins/tags/plugin.json:1 plugins/tags: README.md is missing.",
      "plugins/tags/plugin.json:1 plugins/tags: CONTRACT.md is missing.",
      "plugins/tags/plugin.json:1 plugins/tags: CHANGELOG.md is missing.",
      "plugins/tags/plugin.json:1 plugins/tags: plugin.ts is missing, so its manifest cannot be checked.",
    ]);
  }, 120_000);

  it("matches the changelog to the loaded manifest even when package.json disagrees", async () => {
    await docs("plugins/notes");
    await write("plugins/notes/package.json", '{"version":"2.0.0"}');
    await write("plugins/notes/version.ts", 'export const version = "3.0.0";');
    await write("plugins/notes/plugin.ts", 'import { version } from "./version.ts"; export const notes = { manifest: { id: "notes", version }, main: () => 1 };');
    const { set, guardrails } = await load();
    expect(await findings(set, guardrails, "warden-pq-docs-1")).toEqual([
      "plugins/notes/CHANGELOG.md:1 plugins/notes: CHANGELOG.md has no heading for version 3.0.0.",
    ]);
  });

  it("decides the manifest rows from what plugin.ts exports when it runs", async () => {
    await docs("plugins/notes");
    await write("plugins/notes/sdk.ts", "export const definePlugin = <T,>(definition: T): T => definition;\n");
    const list = { id: "notes.list", version: 1, side: "main", methods: { open: { input: { type: "string" }, result: { type: "string" } } } };
    await write("plugins/notes/plugin.ts", definition({
      id: "notes", name: "Notes", version: "2.0.0",
      features: [{
        services: [list, { id: "other.svc", version: 1, side: "main", methods: {} }],
        ownedSlots: [{ id: "notes.panel@1", entry: { type: "object" }, cardinality: "many" }],
        collections: [{ id: "notes.items", version: 1, key: "id", schema: { type: "object", properties: { id: { type: "string", optional: true } } } }],
        entityKinds: ["note"],
        cliCommands: [{ namespace: "notes", name: "open", service: "notes.list@1", method: "open", description: "" }],
        contributions: [{ id: "menu", slot: "shell.menu@1" }, { id: "own", slot: "notes.panel@2" }],
      }],
    }));
    await write("plugins/notes/main/main.ts", "const TAGS = \"tags.search@1\";\nexport const go = (registry: { request(id: string): void }) => [registry.request(TAGS), registry.request(\"notes.list@1\"), registry.request(\"host.files@1\"), registry.request(\"dispatch.runs@1\")];\n");
    await write("plugins/notes/main/main.test.ts", "// [contract:notes.list@1] [absent:tags.search@1]\nexport {};\n");
    await write("plugins/notes/contracts.lock.json", JSON.stringify({ "notes.list@1": { open: "0000000000000000", close: "1111111111111111" } }));
    const { set, guardrails } = await load();
    const rows: Record<string, string[] | undefined> = {};
    for (const g of guardrails.filter((x) => x.implementation.startsWith("module:"))) rows[g.id] = await findings(set, guardrails, g.id);
    expect(rows).toEqual({
      "warden-pq-docs-1": [],
      "warden-pq-interop-1": ["plugins/notes/plugin.ts:1 plugins/notes: service other.svc is in neither the notes namespace nor a role it fills."],
      "warden-pq-interop-2": ["plugins/notes/plugin.ts:1 plugins/notes: entity kind note has 0 presentations; it needs exactly one."],
      "warden-pq-interop-3": ["plugins/notes/main/main.ts:2 plugins/notes: requests dispatch.runs@1; CONTRACT.md does not name it."],
      "warden-pq-interop-4": ["plugins/notes/main/main.ts:2 plugins/notes: no test is titled [absent:dispatch.runs@1]."],
      "warden-pq-interop-5": ["plugins/notes/plugin.ts:1 plugins/notes: command notes open has no description."],
      "warden-pq-interop-8": ["plugins/notes/plugin.ts:1 plugins/notes: collection notes.items keys by id, which is not a required string field of its schema."],
      "warden-pq-interop-9": [
        "plugins/notes/plugin.ts:1 plugins/notes: CONTRACT.md does not name other.svc@1.",
        "plugins/notes/plugin.ts:1 plugins/notes: no test is titled [contract:other.svc@1].",
        "plugins/notes/plugin.ts:1 plugins/notes: CONTRACT.md does not name notes.panel@1.",
        "plugins/notes/plugin.ts:1 plugins/notes: no test is titled [contract:notes.panel@1].",
      ],
      "warden-pq-interop-11": [
        "plugins/notes/contracts.lock.json:1 plugins/notes: notes.list@1 open changed under the same major.",
        "plugins/notes/contracts.lock.json:1 plugins/notes: notes.list@1 close was removed under the same major.",
        "plugins/notes/plugin.ts:1 plugins/notes: notes.panel@1 is not recorded.",
      ],
      "warden-pq-interop-12": [
        "plugins/notes/plugin.ts:1 plugins/notes: contribution menu targets shell.menu@1; the SDK has no shell.* slots.",
        "plugins/notes/plugin.ts:1 plugins/notes: contribution own targets notes.panel@2, which the plugin neither declares nor accepts.",
      ],
      "warden-pq-workspace-1": [],
    });
  }, 120_000);

  it("lists what each plugin adds against every plugin's slots and the host's, and records the row per plugin", async () => {
    const roles = ["activity", "panel", "right-context-panel", "workspace-tab", "dialog", "overlay"];
    const hostSlots = JSON.stringify([...roles.map((role) => ({ id: `shell.${role}`, purpose: "container" })), { id: "frame.panel@1", purpose: "container", presentation: "visual" }, { id: "host.page@1", purpose: "container", presentation: "management" }]);
    await write("plugins/notes/sdk.js", "export const definePlugin = (value) => value;");
    await write("plugins/notes/plugin.ts", definition({
      id: "notes", version: "2.0.0",
      parts: [{ id: "grouped", members: [{ slot: "shell.workspace-tab@1", contributionId: "grouped-tab" }] }],
      features: [{
        ownedSlots: [{ id: "notes.card@1", purpose: "container", presentation: "visual" }, { id: "notes.rule@1" }],
        contributions: [
          { id: "panel", slot: "frame.panel@1" }, { id: "page", slot: "host.page@1" }, { id: "tab", slot: "shell.workspace-tab@1" },
          { id: "grouped-tab", slot: "shell.workspace-tab@1" }, { id: "named", slot: "tags.card@1" }, { id: "unknown", slot: "other.thing@1" },
        ],
        automations: [{ id: "sweep", activation: "automatic" }, { id: "nightly", activation: "scheduled" }],
        services: [{ id: "notes.list", version: 1, side: "main", methods: {} }],
      }],
    }));
    await write("plugins/tags/plugin.ts", "export const tags = { manifest: { id: \"tags\", features: [{ ownedSlots: [{ id: \"tags.card@1\", purpose: \"container\" }], contributions: [{ id: \"note\", slot: \"notes.card@1\" }, { id: \"rule\", slot: \"notes.rule@1\" }] }] }, main: () => 1 };\n");
    await write("plugins/tags/plugin.json", JSON.stringify({ id: "tags", panelIds: ["tags"], contributes: [{ id: "opener", slot: "frame.panel@1", data: { panel: "tags" } }, { id: "shown", slot: "frame.panel@1", visibility: { label: "Shown" } }] }));
    const { set, guardrails } = await load(`{ plugins: ["plugins/*"], hostSlots: ${hostSlots} }`);
    const rule = guardrails.find(({ id }) => id === "warden-pq-workspace-1")!;
    for (const [path, content] of Object.entries(adapters.get("module")!.emit([rule], set))) await write(path, content);
    const [result] = await runGuardrails(set, [rule], written, { root, generatedDir: join(root, ".warden/generated") });
    expect(result?.violations.map((v) => `${v.file}:${v.line} ${v.message}`)).toEqual([
      "plugins/notes/plugin.ts:1 plugins/notes: contribution 'tab' on 'shell.workspace-tab@1' has no Show switch.",
      "plugins/notes/plugin.ts:1 plugins/notes: automation 'nightly' has no switch and is not user-started.",
    ]);
    expect(result?.inputs?.validation.filter(({ check }) => check === "Adds to workspace")).toEqual([
      { path: "plugins/notes/plugin.ts", check: "Adds to workspace", outcome: "failed", detail: "Not judged: 1 contribution on 'other.thing@1', whose owner declares no presentation; 1 services" },
      { path: "plugins/tags/plugin.ts", check: "Adds to workspace", outcome: "passed", detail: "Not judged: 1 contribution on 'notes.rule@1', whose owner declares no presentation" },
    ]);
  }, 120_000);

  it("reports a configured SDK directory that has no files", async () => {
    await write("package.json", "{}");
    const { set, guardrails } = await load('{ plugins: ["missing", "plugins/*"] }');
    expect(await findings(set, guardrails, "warden-pq-sdk-1")).toEqual([
      "package.json:1 No SDK plugin folder matches missing.",
      "package.json:1 No SDK plugin folder matches plugins/*.",
    ]);
  });

  it("reports missing SDK entry points even when a sibling has a valid manifest", async () => {
    await docs("plugins/notes");
    await write("plugins/present/plugin.ts", 'export const plugin = { manifest: { id: "present", features: [] }, main: () => 1 };');
    const { set, guardrails } = await load();
    const rules = guardrails.filter((rule) => rule.implementation.startsWith("module:"));
    expect(rules).toHaveLength(11);
    for (const [path, content] of Object.entries(adapters.get("module")!.emit(rules, set))) await write(path, content);
    const results = await runGuardrails(set, rules, written, { root, generatedDir: join(root, ".warden/generated") });
    expect(results).toHaveLength(rules.length);
    for (const result of results) {
      expect(result.status, result.guardrail).toBe("fail");
      expect(result.violations.some((v) => v.message.startsWith("plugins/notes:")), result.guardrail).toBe(true);
    }
  }, 120_000);

  it("fails every manifest row of a plugin whose plugin.ts does not load, naming the load error", async () => {
    await docs("plugins/notes");
    await write("plugins/notes/plugin.ts", "import { definePlugin } from \"@sdk/not-installed\";\nexport const notes = definePlugin({});\n");
    const { set, guardrails } = await load();
    expect(await findings(set, guardrails, "warden-pq-interop-1")).toEqual([
      expect.stringMatching(/^plugins\/notes\/plugin\.ts:1 plugins\/notes: plugin\.ts does not load, so its manifest cannot be checked: plugins\/notes\/plugin\.ts did not load: Error \[ERR_MODULE_NOT_FOUND\]: Cannot find package '@sdk\/not-installed'/),
    ]);
  }, 120_000);

  it.each(["plugins/", "./plugins", "../plugins/*"])("refuses the plugins entry %s, which would match no folder", async (entry) => {
    await expect(load(`{ plugins: ["${entry}"] }`)).rejects.toThrow("must match pattern");
  }, 120_000);

  it("checks the project root as the plugin by default", async () => {
    await write("plugin.ts", "export const plugin = { manifest: { id: \"p\" }, main: () => 1 };");
    await write("main.ts", "console.warn(\"x\");\n");
    const { set, guardrails } = await load("{}");
    expect(await findings(set, guardrails, "warden-pq-logs-1")).toEqual(["main.ts:1 main.ts: console.warn"]);
    expect(await findings(set, guardrails, "warden-pq-docs-1")).toEqual([
      "plugin.ts:1 .: README.md is missing.",
      "plugin.ts:1 .: CONTRACT.md is missing.",
      "plugin.ts:1 .: CHANGELOG.md is missing.",
      "plugin.ts:1 .: the plugin manifest declares no version.",
    ]);
  }, 120_000);
});
