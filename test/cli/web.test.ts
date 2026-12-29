import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { bundledRuleCatalog } from "../../src/cli/packs.js";
import { readBundledPacks } from "../../src/records/load.js";
import { type Served, serve } from "../../src/cli/daemon.js";
import { projectFailures, runEvidence } from "../../src/cli/run-evidence.js";
import { reviewAdapters } from "../../src/review/adapter.js";
import { adapters } from "../../src/runner/run.js";
import { type Evidence, appendEvidence } from "../../src/runner/evidence.js";

const wardenRoot = resolve(import.meta.dirname, "../..");

const at = (minutes: number): string => new Date(Date.UTC(2026, 10, 18, 17, 0) + minutes * 60000).toISOString();

describe("dashboard evidence", () => {
  const receipt = (run: string, fields: Partial<Evidence> = {}): Evidence => ({
    at: at(20), kind: "cost", guardrail: "run", run, tier: "edit", trigger: "agent-edit",
    root: "/p/ex", outcome: "ran", result: "fail", ...fields,
  });
  const fired = (run: string, file: string): Evidence => ({
    at: at(20), kind: "fired", run, file, guardrail: "rule", policy: "policy", status: "fail",
  });

  it("keeps the latest unresolved failure per file and tier until its source is resolved", () => {
    const older = receipt("old");
    const latest = receipt("latest", { at: at(21) });
    const resolution: Evidence = {
      at: at(22), kind: "resolved", run: "passing", sourceRun: "old", root: "/p/ex",
      tier: "edit", guardrail: "rule", file: "open.ts", policy: "policy",
    };
    const evidence = [
      fired("old", "open.ts"), older,
      fired("latest", "open.ts"), fired("latest", "fixed.ts"), latest,
      receipt("other", { root: "/p/archived", failures: [{ file: "archived.ts", line: 1, guardrail: "rule", practice: "safe" }] }),
      receipt("passing", { outcome: "ran", result: "pass", at: at(22) }),
      resolution,
      { ...resolution, sourceRun: "latest", file: "fixed.ts" },
    ];
    expect(projectFailures(evidence, ["/p/ex"])).toEqual({
      checked: true,
      findings: [{ file: "open.ts", guardrail: "rule", source: expect.objectContaining({ run: "latest" }) }],
      problems: [],
    });
  });

  it("reports separate audit findings and latest run problems for watched checkouts", () => {
    const audit = { trigger: "main audit", ref: "refs/remotes/origin/main" } as const;
    const error = receipt("error", { outcome: "error", at: at(25), trigger: "manual" });
    delete error.result;
    const evidence = [
      fired("old-audit", "fixed.ts"), receipt("old-audit", audit),
      receipt("new-audit", { ...audit, at: at(23), result: "pass" }),
      fired("boundary", "active.ts"), receipt("boundary", { ...audit, tier: "boundary", at: at(24) }),
      receipt("old-error", { outcome: "error", at: at(22), trigger: "manual" }),
      error,
    ];
    const result = projectFailures(evidence, ["/p/ex"]);
    expect(result.findings).toEqual([expect.objectContaining({ file: "active.ts", source: expect.objectContaining({ run: "boundary" }) })]);
    expect(result.problems).toEqual([error]);
  });

  it("labels findings without resolution tracking and clears them on project coverage", () => {
    const { policy: _policy, ...untracked } = fired("whole-project", "src/module.ts");
    const evidence = [
      untracked,
      receipt("whole-project", { tier: "boundary" }),
    ];
    const report = projectFailures(evidence, ["/p/ex"]);
    expect(report.findings).toEqual([expect.objectContaining({ unverified: true, file: "src/module.ts" })]);
    const coverage: Evidence = { at: at(22), kind: "coverage", root: "/p/ex", run: "covered", tier: "boundary", members: ["rule"] };
    expect(projectFailures([...evidence, coverage], ["/p/ex"]).findings).toEqual([]);
  });

  it("opens an older retained run and recovers guardrail and file pairs beyond the receipt sample", () => {
    const detailed = { file: "first.ts", line: 3, guardrail: "rule", practice: "safe" };
    const step = { at: at(20), kind: "step", run: "older", step: "rules", state: "fail", ms: 42 } as const;
    const older = receipt("older", { failures: [detailed] });
    const evidence = [fired("older", "first.ts"), fired("older", "more.ts"), step, older, receipt("recent")];
    expect(runEvidence(evidence, "older", 1)).toEqual({
      runs: [older],
      findings: [detailed, { file: "more.ts", guardrail: "rule" }],
      steps: [{ at: at(20), step: "rules", state: "fail", ms: 42 }],
    });
    expect(runEvidence(evidence, "missing", 1)).toBeUndefined();
  });
});

describe("the daemon serves the web UI", () => {
  let scratch: string;
  let served: Served;
  const saved = { WARDEN_HOME: process.env.WARDEN_HOME, HOME: process.env.HOME };

  beforeAll(async () => {
    scratch = realpathSync(await mkdtemp(join(tmpdir(), "warden-web-")));
    process.env.WARDEN_HOME = join(scratch, "warden-home");
    process.env.HOME = join(scratch, "home");
    served = await serve(wardenRoot, 0);
  });

  afterEach(() => vi.unstubAllGlobals());

  afterAll(async () => {
    await served.close();
    process.env.WARDEN_HOME = saved.WARDEN_HOME;
    process.env.HOME = saved.HOME;
    await rm(scratch, { recursive: true, force: true });
  });

  const get = (path: string): Promise<{ status: number; type: string; body: string }> =>
    new Promise((done, fail) => {
      request({ host: "127.0.0.1", port: served.port, path }, (res) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString("utf8")));
        res.on("end", () => done({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), body }));
      })
        .on("error", fail)
        .end();
    });

  it("serves the complete bundled pack and adapter catalog without a project", async () => {
    const page = await get("/pack-catalog");
    expect(page.status).toBe(200);
    expect(page.type).toContain("text/html");

    const result = await get("/api/pack-catalog?project=missing");
    expect(result.status).toBe(200);
    type CatalogAdapter = { id: string; name: string; type: string; description: string; verdictBehavior: string; packs: string[] };
    type CatalogBucket = { behavior: string; count: number; entries: { id: string; activity: string; adapter?: string; behavior: string; runs?: string[]; when?: string }[] };
    const catalog: {
      packs: { id: string; name: string; description: string; adapters: string[]; reviewAdapters: string[]; skillAdapters: string[]; rules: number; verdictBreakdown: CatalogBucket[] }[];
      adapters: CatalogAdapter[];
      reviewAdapters: CatalogAdapter[];
      skillAdapters: CatalogAdapter[];
    } = JSON.parse(result.body);
    const dirs = await readdir(join(wardenRoot, "packs"), { withFileTypes: true });
    expect(catalog.packs.map(({ id }) => id).sort()).toEqual(dirs.filter((dir) => dir.isDirectory()).map(({ name }) => name).sort());
    expect(catalog.adapters.map(({ id }) => id).sort()).toEqual([...adapters.keys()].sort());
    expect(catalog.reviewAdapters.map(({ id }) => id).sort()).toEqual([...reviewAdapters.keys()].sort());
    expect(catalog.packs.find(({ id }) => id === "performance")).toMatchObject({ name: "Nonblocking Event Loops", rules: 1, adapters: ["eslint"], reviewAdapters: [], skillAdapters: [] });
    expect(catalog.packs.find(({ id }) => id === "review")).toMatchObject({ name: "Change Review and Regression Evidence", adapters: ["cmd"], reviewAdapters: ["superpowers-review"], skillAdapters: ["agent-skill"] });

    expect(catalog.packs.every(({ name, description, id }) => name !== id && description.length > 0)).toBe(true);
    for (const pack of catalog.packs) {
      for (const { behavior, count, entries } of pack.verdictBreakdown) {
        expect(entries).toHaveLength(count);
        expect(entries.every((entry) => entry.behavior === behavior)).toBe(true);
      }
    }
    const buckets = (pack: string) => catalog.packs.find(({ id }) => id === pack)?.verdictBreakdown;
    expect(buckets("core")).toMatchObject([{ behavior: "Deterministic", count: 3, entries: [
      { id: "warden-no-comments", activity: "check", adapter: "eslint", runs: ["edit", "commit"] },
      { id: "warden-no-inline-suppressions", activity: "check", adapter: "eslint", runs: ["edit", "commit"] },
      { id: "warden-no-skipped-tests", activity: "check", adapter: "eslint", runs: ["edit", "commit"] },
    ] }]);
    const reviewCondition = "A change is ready for independent review.";
    expect(buckets("review")).toMatchObject([
      { behavior: "Depends on the check", count: 2, entries: ["review-candidate-tests", "review-regression-witness"].map((id) => ({ id, activity: "check", adapter: "cmd", runs: ["boundary"] })) },
      { behavior: "Judgment-based", count: 1, entries: [{ id: "change-review", activity: "review", adapter: "superpowers-review", when: reviewCondition }] },
      { behavior: "No verdict", count: 1, entries: [{ id: "change-review", activity: "generation", adapter: "agent-skill", when: reviewCondition }] },
    ]);
    expect(buckets("change-video")).toMatchObject([
      { behavior: "No verdict", count: 1, entries: [{ id: "change-video", activity: "generation", adapter: "agent-skill" }] },
    ]);
    expect(catalog.adapters).toContainEqual(expect.objectContaining({ id: "cmd", verdictBehavior: "Depends on the check" }));
    expect(catalog.adapters).toContainEqual(expect.objectContaining({ id: "module", verdictBehavior: "Depends on the check" }));

    expect(catalog.adapters).toContainEqual(expect.objectContaining({ id: "system-one", name: "Jev and Laya Model Judgment", type: "Model evaluator", verdictBehavior: "Judgment-based" }));
    expect(catalog.skillAdapters).toEqual([expect.objectContaining({ id: "agent-skill", type: "Generator", verdictBehavior: "No verdict", packs: ["review", "change-video"] })]);
  });

  it("serves one searchable rule record per bundled guardrail without a watched project", async () => {
    expect(await get("/rule-catalog")).toMatchObject({ status: 200, type: expect.stringContaining("text/html") });
    const response = await get("/api/rule-catalog");
    expect(response.status).toBe(200);
    const ruleCatalog: Awaited<ReturnType<typeof bundledRuleCatalog>> = JSON.parse(response.body);
    const packs = await readBundledPacks(wardenRoot);
    const expected = packs.flatMap(({ id, practices }) => practices.flatMap(({ id: practice, paths, guardrails }) =>
      guardrails.map(({ id: rule, kind, runs, budgetMs, version, implementation }) =>
        ({ pack: id, practice, paths, rule, kind, runs, budgetMs, version, implementation }))));
    expect(ruleCatalog.rules.map(({ pack, practice, paths, id: rule, kind, runs, budgetMs, version, implementation }) =>
      ({ pack: pack.id, practice, paths, rule, kind, runs, budgetMs, version, implementation }))).toEqual(expected);
    expect(ruleCatalog.rules.every((rule) => !Object.hasOwn(rule, "packDir"))).toBe(true);
    expect(ruleCatalog.rules.find(({ id }) => id === "warden-no-comments")).toMatchObject({
      name: "No comments", behavior: "Deterministic", adapter: { id: "eslint", name: "ESLint", type: "Linter" },
    });
    expect(ruleCatalog.rules.find(({ id }) => id === "review-candidate-tests")).toMatchObject({
      adapter: { id: "cmd", name: "Command Runner", type: "Command runner" },
      behavior: "Depends on the check", runs: ["boundary"],
    });
    type Rule = (typeof ruleCatalog.rules)[number];
    vi.stubGlobal("location", new URL("http://127.0.0.1/rule-catalog"));
    const { matchingRules, ruleLocations, ruleKey } = await import("../../web/app/views/catalog.js");
    const find = (query: string, selected: Record<string, string> = {}, sort = { key: "name", direction: "ascending" }) =>
      matchingRules(ruleCatalog.rules, { selected, query, sort });
    const rule = (id: string) => ruleCatalog.rules.find((entry) => entry.id === id) as Rule;
    expect(ruleLocations(rule("warden-no-comments"))).toBe("Agent edit hooks, Git pre-commit hook, Published branch audit");
    expect(ruleLocations(rule("review-candidate-tests"))).toBe("Published branch audit");
    expect(ruleLocations(rule("typescript-strict-null"))).toBe("Git pre-commit hook");
    const activationPacks = ruleCatalog.rules
      .filter((entry) => "activationCheck" in entry && entry.activationCheck === true)
      .map((entry) => entry.pack.id);
    expect(activationPacks).toEqual(Array(5).fill("collection-folders"));
    expect(find("signed candidate check", { pack: "core" })).toEqual([]);
    const candidates = find("signed candidate check").map(ruleKey);
    expect(candidates).toContain("review:review-candidate-tests");
    expect(candidates).toContain("review:review-regression-witness");
    expect(candidates).not.toContain("core:warden-no-comments");
    expect(find("warden-no-inline-suppressions ESLINT", { pack: "core", runs: "commit", type: "Linter" }).map(ruleKey)).toEqual(["core:warden-no-inline-suppressions"]);
    expect(find("", { pack: "core", runs: "boundary" })).toEqual([]);
    for (const direction of ["ascending", "descending"]) {
      const budgets = find("", {}, { key: "budgetMs", direction }).map(({ budgetMs }) => budgetMs);
      expect(budgets).toEqual(expected.map(({ budgetMs }) => budgetMs).sort((a, b) => direction === "ascending" ? a - b : b - a));
    }
    const guidance = { ...ruleCatalog.rules[0], id: "instruction-only", name: "Instruction only", kind: "instruction", adapter: undefined, behavior: "No verdict", runs: ["edit"] } as unknown as Rule;
    expect(ruleLocations(guidance)).toBe("Agent guidance");
    const withGuidance = [guidance, ...ruleCatalog.rules];
    expect(matchingRules(withGuidance, { selected: { runs: "none" }, query: "", sort: { key: "name", direction: "ascending" } }).map(ruleKey)).toContain(ruleKey(guidance));
    expect(matchingRules(withGuidance, { selected: { runs: "edit" }, query: "", sort: { key: "name", direction: "ascending" } }).map(ruleKey)).not.toContain(ruleKey(guidance));
  });

  it("reads labels for a retained published audit from its enrollment policy", async () => {
    const root = join(scratch, "source");
    const dir = join(scratch, "enrollment");
    const ref = "refs/remotes/origin/main";
    const project = "retained-audit";
    const policy = join(dir, "policy");
    await mkdir(policy, { recursive: true });
    const config = `project: ${project}
warden: "0.1.0"
base: main
packs:
  - id: plugin-compliance
    paths: ["**/*"]
tierBudgetMs: { edit: 2000, commit: 10000, boundary: 120000 }
loopBreakerRepeats: 3
`;
    await writeFile(join(policy, "config.yaml"), config);
    const enrollments = served.daemon.auditOnly as Map<string, { project: string; root: string; dir: string; ref: string; data: string[]; links: string[] }>;
    enrollments.set(project, { project, root, dir, ref, data: [], links: [] });
    try {
      appendEvidence(project, {
        at: at(30), kind: "cost", guardrail: "run", run: "retained", root, ref, trigger: "main audit", outcome: "ran",
        rules: { "warden-pq-sdk-1": 1, "removed-rule": 2 },
      });
      const current = await get(`/api/runs?project=${project}&detail=1`);
      expect(current.status).toBe(200);
      expect(JSON.parse(current.body)).toMatchObject({
        runs: [{ run: "retained", rules: { "warden-pq-sdk-1": 1, "removed-rule": 2 } }],
        currentRuleDetails: { "warden-pq-sdk-1": { name: "Single plugin declaration", description: expect.stringContaining("The plugin declares itself once") } },
      });
      const checks = await get(`/api/project-checks?project=${project}`);
      expect(checks.status).toBe(200);
      const settings = JSON.parse(checks.body);
      expect(settings).toMatchObject({
        needsSignature: true,
        packs: expect.arrayContaining([{ id: "plugin-compliance", on: true, required: false }]),
        results: { "warden-pq-sdk-1": { run: "retained", status: "Passed" } },
      });
      const origin = `http://127.0.0.1:${served.port}`;
      const draft = await fetch(`${origin}/api/packs?project=${project}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ revision: settings.revision, changes: [{ id: "plugin-compliance", enabled: false }] }),
      });
      expect(draft.status).toBe(422);
      expect(await draft.json()).toMatchObject({ error: expect.stringContaining("Collection Folders") });
      expect(await readFile(join(policy, "config.yaml"), "utf8")).toBe(config);
      await rm(join(policy, "config.yaml"));
      const missing = await get(`/api/runs?project=${project}&run=retained`);
      expect(missing.status).toBe(200);
      expect(JSON.parse(missing.body)).not.toHaveProperty("currentRuleDetails");
    } finally {
      enrollments.delete(project);
    }
  });

  it("adds a configured checkout, stops discovery across restarts, and resumes watching it", async () => {
    const root = join(scratch, "watch-fixture");
    const project = "watch-fixture";
    execFileSync("git", ["init", "-q", root]);
    await mkdir(join(root, ".warden"));
    const config = await readFile(join(wardenRoot, "test/fixtures/project-valid/.warden/config.yaml"), "utf8");
    await writeFile(join(root, ".warden", "config.yaml"), config.replace(/^project: .*$/m, `project: ${project}`));

    const post = (body: object, trusted = true): Promise<Response> => {
      const origin = `http://127.0.0.1:${served.port}`;
      return fetch(`${origin}/api/watch`, {
        method: "POST",
        headers: { origin: trusted ? origin : "https://example.com", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    };
    const roster = async (): Promise<string[]> => JSON.parse((await get("/api/projects")).body).projects.map((entry: { project: string }) => entry.project);

    expect(await roster()).not.toContain(project);
    expect((await post({ root }, false)).status).toBe(403);
    expect((await post({ root: "." })).status).toBe(422);
    const add = await post({ root });
    expect(add.status).toBe(200);
    expect(await add.json()).toEqual({ project });
    expect(await roster()).toContain(project);
    appendEvidence(project, { at: at(30), kind: "change", root });
    expect((await post({ project, watching: false })).status).toBe(200);
    await served.daemon.discover();
    expect(await roster()).not.toContain(project);

    await served.close();
    served = await serve(wardenRoot, 0);
    expect(await roster()).not.toContain(project);
    expect(JSON.parse((await get("/api/watch")).body)).toMatchObject({ added: [{ project, root }], paused: [project] });
    expect((await post({ project, watching: true })).status).toBe(200);
    expect(await roster()).toContain(project);
  });

  it.each(["/", "/runs", "/run", "/failures", "/configuration", "/packs", "/rule-strength", "/layers", "/violations", "/determinism", "/tamper", "/projects", "/about", "/rule-catalog"])("serves %s as the page shell", async (path) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(res.type).toBe("text/html; charset=utf-8");
    expect(res.body).toContain('<script type="module" src="/app.js"></script>');
  });

  it.each([
    ["/app.css", "text/css; charset=utf-8", ".ring"],
    ["/app.js", "text/javascript; charset=utf-8", "getElementById(`app`)"],
  ])("serves %s with its content type", async (path, type, text) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(res.type).toBe(type);
    expect(res.body).toContain(text);
  });

  it("serves the splash video in byte ranges, as Safari requires", async () => {
    const res = await fetch(`http://127.0.0.1:${served.port}/splash.mp4`, { headers: { range: "bytes=4-7" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(await res.text()).toBe("ftyp");
    for (const path of ["/splash-start.webp", "/splash-rest.webp"]) expect((await get(path)).type, path).toBe("image/webp");
  });

  it("serves the dashboard as one bundle with no font or module requests", async () => {
    const [page, css] = await Promise.all([get("/"), get("/app.css")]);
    expect(page.body).not.toMatch(/fonts\.(?:googleapis|gstatic)\.com/);
    expect(css.body).not.toContain("url(");
    for (const path of ["/render.js", "/heartbeat.js", "/fonts/Archivo.woff2"]) expect((await get(path)).status, path).toBe(404);
  });

  it("refuses a page for a foreign Host", async () => {
    const res = await new Promise<{ status: number; body: string }>((done, fail) => {
      request({ host: "127.0.0.1", port: served.port, path: "/runs", headers: { host: "evil.example" } }, (r) => {
        let body = "";
        r.on("data", (c: Buffer) => (body += c.toString("utf8")));
        r.on("end", () => done({ status: r.statusCode ?? 0, body }));
      })
        .on("error", fail)
        .end();
    });
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body).next).toBe(`open http://127.0.0.1:${served.port}/ directly`);
  });

  it("answers a page with a 500 and its next action when the web folder is missing", async () => {
    const bare = join(scratch, "bare-warden");
    await mkdir(bare, { recursive: true });
    await writeFile(join(bare, "package.json"), JSON.stringify({ version: "0.0.0" }));
    await symlink(join(wardenRoot, "packs"), join(bare, "packs"), "dir");
    const other = await serve(bare, 0);
    try {
      const res = await new Promise<{ status: number; body: string }>((done, fail) => {
        request({ host: "127.0.0.1", port: other.port, path: "/runs" }, (r) => {
          let body = "";
          r.on("data", (c: Buffer) => (body += c.toString("utf8")));
          r.on("end", () => done({ status: r.statusCode ?? 0, body }));
        })
          .on("error", fail)
          .end();
      });
      expect(res.status).toBe(500);
      expect(JSON.parse(res.body).next).toBe("reinstall Warden so its web folder is present");
    } finally {
      await other.close();
    }
  });

  it("still answers an unknown path with a JSON 404", async () => {
    const res = await get("/nope.js");
    expect(res.status).toBe(404);
    expect(JSON.parse(res.body).next).toContain("/api/health");
  });
});
