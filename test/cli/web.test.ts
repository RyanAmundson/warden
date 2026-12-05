import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { bundledRuleCatalog } from "../../src/cli/packs.js";
import { readBundledPacks } from "../../src/records/load.js";
import { type Served, serve } from "../../src/cli/daemon.js";
import { projectFailures, runEvidence } from "../../src/cli/run-evidence.js";
import { reviewAdapters } from "../../src/review/adapter.js";
import { adapters } from "../../src/runner/run.js";
import { type Evidence, appendEvidence } from "../../src/runner/evidence.js";

const wardenRoot = resolve(import.meta.dirname, "../..");

const { renderApp, frozenHtml }: { renderApp: (state: unknown) => string; frozenHtml: (state: unknown) => string } = await import(pathToFileURL(join(wardenRoot, "web/render.js")).href);

const at = (minutes: number): string => new Date(Date.UTC(2026, 10, 18, 17, 0) + minutes * 60000).toISOString();

const run = (over: Record<string, unknown> = {}) => ({ at: at(30), run: "r-pass", tier: "edit", trigger: "agent-edit", outcome: "ran", result: "pass", exit: 0, ms: 900, steps: { "rules-intact": 170, "tools-ready": 1, rules: 500, verdict: 50 }, files: 3, bytes: 4200, guardrails: 2, rules: { "warden-no-comments": 0.3 }, cachedRules: [], ratchet: [43634, 43634], root: "/p/ex", ...over });

const ERROR_NEXT = "run warden compile, stage .warden, and commit";

const errorRun = (id: string, minutes: number) => run({ run: id, at: at(minutes), outcome: "error", result: undefined, exit: 2, ms: 506, steps: { "rules-intact": 1.3 }, next: ERROR_NEXT, ratchet: undefined, rules: undefined });

const BLOCK_NEXT = "remove the suppression at src/cli/view.ts:212, then commit again";

const blockRun = run({ run: "r-block", at: at(20), tier: "commit", trigger: "git-commit", result: "fail", exit: 1, failures: [{ file: "src/cli/view.ts", line: 212, guardrail: "warden-no-suppressions", practice: "no-suppressions", doThis: "delete the eslint-disable comment on line 212" }], next: BLOCK_NEXT });

const exRuns = [errorRun("r-err2", 40), errorRun("r-err1", 35), run(), blockRun];

const health = { status: "ok", pid: 1, version: "0.1.8", startedAt: at(0), heartbeatAt: at(40), heartbeatFile: "/tmp/wh/daemon/heartbeat.json", intervalMs: 10000, staleAfterMs: 30000, port: 7419, projects: 2, openAlerts: 1 };

const projects = [
  { project: "example-project", roots: ["/p/ex"], lastRun: exRuns[0], openAlerts: 0 },
  { project: "warden", roots: ["/p/w", "/p/w2"], lastRun: run({ run: "w-1", root: "/p/w" }), openAlerts: 1 },
];

const detection = { project: "warden", root: "/p/w", file: "packs/core/fixtures/clean-pass.ts", detail: "source-drift", next: "revert your change to packs/core/fixtures/clean-pass.ts" };

const tamper = { open: [detection], recent: [{ ...detection, at: at(10), kind: "tampered", trigger: "daemon" }, { project: "warden", root: "/p/w", at: at(5), kind: "tampered", file: ".warden/lock.json", detail: "lock-drift", next: "revert your change to .warden/lock.json" }] };

const layers = {
  project: "warden",
  bands: [
    { band: "deterministic", kinds: [{ kind: "type", rules: [] }, { kind: "lint", rules: [{ pack: "core", guardrail: "warden-no-comments", practice: "no-comments", name: "No comments", statement: "Keep source free of comments.", kind: "lint", adapter: "eslint", runs: ["edit", "commit"], median: "shared", promote: false }] }, { kind: "runtime", rules: [] }] },
    { band: "judgment", kinds: [{ kind: "model", rules: [] }, { kind: "review", rules: [] }] },
    { band: "prose", kinds: [{ kind: "instruction", rules: [{ pack: "core", guardrail: "warden-say-why", practice: "say-why", name: "Say why", statement: "Explain the reason for the change.", kind: "instruction", adapter: "claude", runs: ["edit"], median: "–", promote: true }] }, { kind: "legacy", rules: [] }] },
  ],
  practices: [{ practice: "no-comments", strongestKind: "lint", promote: false }, { practice: "say-why", strongestKind: "instruction", promote: true }],
  packs: [{ id: "core", source: "bundled", on: true, rules: 2 }, { id: "principles", source: "bundled", on: false, rules: 9 }],
};

const violations = { project: "example-project", packs: [{ pack: "core", baselined: 30100, new: 2, lastRun: { at: at(30), trigger: "agent-edit", run: "r-pass" }, guardrails: [{ guardrail: "warden-no-comments", baselined: 29909, new: 2 }, { guardrail: "warden-no-suppressions", baselined: 191, new: null }] }] };

const determinism = { projects: [{ project: "example-project", run: "r-pass", at: at(30), counts: { deterministic: 2, judgment: 1, prose: 0, unknown: 0 } }, { project: "warden", run: null, at: null, counts: null }] };

const state = (page: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ page, project: "example-project", health, projects, data: { projects, ...data }, view: { fresh: new Set() }, now: Date.parse(at(40)), ...extra });

const checks = (html: string): [string, string, string, string][] => [...html.matchAll(/<li class="check-(pass|fail|skip)"><svg[^]*?<\/svg><span class="mono wrap">([^<]*)<\/span><span class="wrap [a-z]+">([^<]*)<\/span><span class="r">([^<]*)<\/span><\/li>/g)].map((m) => m.slice(1) as [string, string, string, string]);

const nextActions = (html: string): string[] => [...html.matchAll(/<div class="next"><span class="lbl">Next action<\/span><code>([^<]*)<\/code>/g)].map((m) => m[1] as string);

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
    const html = renderApp(state("failures", { failures: { project: "example-project", ...result, alerts: [] } }));
    expect(html).toContain("Current failures · example-project");
    expect(html).toContain('href="/run?project=example-project&amp;run=boundary"');
    expect(html).toContain('href="/run?project=example-project&amp;run=error"');
    expect(html).not.toContain("fixed.ts");
  });

  it("labels findings without resolution tracking and clears them on project coverage", () => {
    const { policy: _policy, ...untracked } = fired("whole-project", "src/module.ts");
    const evidence = [
      untracked,
      receipt("whole-project", { tier: "boundary" }),
    ];
    const report = projectFailures(evidence, ["/p/ex"]);
    expect(report.findings).toEqual([expect.objectContaining({ unverified: true, file: "src/module.ts" })]);
    const html = renderApp(state("failures", { failures: { project: "example-project", ...report, alerts: [] } }));
    expect(html).toContain("Findings with unverified status");
    expect(html).toContain("src/module.ts");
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

describe("pages render from API responses", () => {
  it("renders the overview with alerts, project cards, and the live stream", () => {
    const html = renderApp(state("overview", { tamper, runs: { "example-project": exRuns, warden: [run({ run: "w-1" })] } }));
    expect(html).toContain('<h1 class="h1">Overview</h1>');
    expect(html).toContain("2 projects watched");
    expect(html).toContain("source-drift");
    expect(html).toContain("1 of 2");
    expect(html.match(/class="carousel-card"/g)).toHaveLength(1);
    expect(html).toContain(`href="/run?project=example-project&amp;run=r-err2"`);
    expect(html).toContain("Error · rules intact");
    expect(html).toContain("43,634");
    expect((html.match(/<tr data-run-row class="held">/g) ?? []).length).toBe(3);
    expect(html).toContain('aria-current="page">Overview');
  });

  it("shows all projects in the overview stream without a project filter", () => {
    const html = renderApp(state("overview", { tamper, runs: { "example-project": exRuns, warden: [run({ run: "w-1", trigger: "manual" })] } }));
    expect(html).toContain("manual run");
    expect(html).toContain('href="/run?project=example-project&amp;run=r-pass"');
    expect(html).not.toContain('id="ov-proj"');
  });

  it("links the full-width history to failures and filters to not passing", () => {
    const all = renderApp(state("runs", { runs: { project: "example-project", runs: exRuns } }, { view: { run: "r-block", outcome: "all", fresh: new Set() } }));
    expect(all).toContain("Runs · example-project");
    expect(all).toContain("4 recent runs · 3 not passing");
    expect(all).toContain(">Blocked</span>");
    expect(all).toContain('title="src/cli/view.ts:212">view.ts:212');
    expect(all).toContain('href="/failures?project=example-project">Current failures');
    expect(all).toContain(`<td class="mono clip" title="${ERROR_NEXT}">${ERROR_NEXT}</td>`);
    const not = renderApp(state("runs", { runs: { project: "example-project", runs: exRuns } }, { view: { outcome: "not", fresh: new Set() } }));
    expect(not).toContain("Not passing · newest first");
    expect(not).not.toContain('run=r-pass"');
  });

  it("shows which ref is automatically audited even after a later manual run", () => {
    const audit = run({ run: "r-main", trigger: "main audit", ref: "refs/remotes/origin/main" });
    const watched = [{ ...projects[0], lastRun: exRuns[0], lastMainAudit: audit }, { ...projects[1], repositories: [{ repo: "/p/w/.git", roots: ["/p/w", "/p/w2"], openAlerts: 0 }, { repo: "/p/copy/.git", roots: ["/p/copy"], openAlerts: 1 }] }];
    const html = renderApp(state("project", { projects: watched, failures: { alerts: [] } }));
    expect(html).toContain('title="refs/remotes/origin/main">origin/main');
    expect(html).toContain('href="/run?project=example-project&amp;run=r-main">Edit audit');
  });

  it("keeps edit findings and the passing boundary audit visible after a later manual check", () => {
    const shared = { trigger: "main audit", ref: "refs/remotes/origin/main", commit: "a".repeat(40) };
    const edit = run({ ...shared, run: "main-edit", result: "fail", exit: 0 });
    const boundary = run({ ...shared, tier: "boundary", run: "main-boundary" });
    const manual = run({ run: "manual", trigger: "manual", at: at(50) });
    const watched = [{ ...projects[0], lastRun: manual, lastMainAudit: boundary, mainAuditRuns: [edit, boundary] }];
    const html = renderApp(state("project", { projects: watched, failures: { alerts: [] } }, { projects: watched }));
    const sidebar = html.match(/<ul class="nav project-nav" aria-label="Projects">([\s\S]*?)<\/ul>/)?.[1] ?? "";
    expect(sidebar).toContain('class="project-name">example-project</span>');
    expect(sidebar).not.toMatch(/Automatic audit|edit ·|boundary ·/);
    expect(html).toContain('href="/run?project=example-project&amp;run=main-edit">Edit audit</a> <span class="tag err">Advisory findings</span>');
    expect(html).toContain('href="/run?project=example-project&amp;run=main-boundary">Boundary audit</a> <span class="tag pass">Pass</span>');
  });

  it("shows advisory findings and the exact main audit receipt in both run views", () => {
    const audit = run({
      run: "r-audit", tier: "boundary", trigger: "main audit", ref: "refs/remotes/origin/main", result: "fail", exit: 0,
      root: "/worktrees/example-project-main-audit", commit: "0123456789abcdef0123456789abcdef01234567", scope: "full", packs: ["core", "delivery"],
      file: "build/core-plugin-bundles.ts", files: 1, ms: 2875, rules: { "warden-no-comments": 0.3, "delivery-boundary": 135.2 }, cachedRules: ["warden-no-suppressions"],
      failures: [{ file: "build/core-plugin-bundles.ts", line: 1, guardrail: "delivery-boundary", practice: "delivery-check" }],
    });
    const overview = renderApp(state("runs", { runs: { project: "example-project", runs: [audit] } }));
    expect(overview).toContain("Advisory findings");
    {
      const html = renderApp(state("run", { runs: { project: "example-project", runs: [audit] } }, { view: { run: "r-audit" } }));
      expect(html).toContain("Advisory findings");
      expect(html).toContain("main branch update · 2,875 ms · exit 0");
      expect(html).toContain("/worktrees/example-project-main-audit");
      expect(html).toContain("0123456789abcdef0123456789abcdef01234567");
      expect(html).toContain("refs/remotes/origin/main");
      expect(html).toContain("Full tier");
      expect(html).toContain("build/core-plugin-bundles.ts:1");
      expect(html).toContain('<code class="mono">core</code>, <code class="mono">delivery</code>');
      expect(checks(html).filter(([, label]) => label.includes("-"))).toEqual([
        ["fail", "delivery-boundary", "failed · 1 finding shown below", "135 ms"],
        ["pass", "warden-no-comments", "passed", "&lt;1 ms"],
        ["pass", "warden-no-suppressions", "passed, cached result", "cached"],
      ]);
      expect(html).not.toContain("Block · L1");
    }
  });

  it("shows the recorded name and description for a failed rule in the run detail", () => {
    const failed = run({
      run: "named", tier: "boundary", trigger: "main audit", result: "fail", exit: 0,
      rules: { "warden-pq-sdk-1": 1 }, cachedRules: ["removed-rule"], failedRules: ["warden-pq-sdk-1"],
      ruleDetails: { "warden-pq-sdk-1": { name: "Single plugin declaration", description: 'Checks use of <definePlugin>.' } },
      failures: [{ file: "plugin.ts", line: 4, guardrail: "warden-pq-sdk-1", practice: "pq-sdk-1" }],
    });
    const html = renderApp(state("run", { runs: { project: "example-project", runs: [failed] } }));
    expect(html.match(/title="warden-pq-sdk-1">Single plugin declaration/g)).toHaveLength(2);
    expect(html).toContain("Checks use of &lt;definePlugin&gt;.");
    expect(html).toContain("failed · 1 finding shown below");
    expect(html).toContain('<span class="mono wrap">removed-rule</span><span class="wrap muted">passed, cached result</span><span class="r">cached</span>');
    expect(html).not.toContain("Descriptions use the current rule definitions.");
  });

  it("distinguishes an incomplete audit from refusal and leaves unknown receipt fields blank", () => {
    const incomplete = run({ run: "r-incomplete", trigger: "main audit", result: "fail", exit: 1, rules: undefined, cachedRules: undefined, scope: undefined, commit: undefined });
    const refused = run({ run: "r-refused", trigger: "audit", outcome: "refused", result: "fail", exit: 1, alert: "lock-drift" });
    const runs = { project: "example-project", runs: [incomplete, refused] };
    const list = renderApp(state("runs", { runs }));
    expect(list).toContain("Incomplete audit");
    expect(list).toContain(">Refused</span>");
    const incompleteDetail = renderApp(state("run", { runs }, { view: { run: incomplete.run } }));
    expect(checks(incompleteDetail)).toContainEqual(["skip", "Rules", "no per-rule results were recorded", ""]);
    expect(incompleteDetail).toContain('>Commit</dt><dd>–</dd>');
    expect(incompleteDetail).toContain('>Scope</dt><dd>–</dd>');
    const detail = renderApp(state("run", { runs }, { view: { run: refused.run } }));
    expect(detail).toContain("Audit refused by an open tamper alert");
    expect(detail).not.toContain("Blocked by an open tamper alert");
  });

  it("shows a historical continuous audit finding without implying that it blocked an edit", () => {
    const previous = run({ trigger: "continuous audit", result: "fail", failures: [{ file: "build/delivery.ts", line: 1 }] });
    const html = renderApp(state("runs", { runs: { project: "example-project", runs: [previous] } }));
    expect(html).toContain("continuous audit");
    expect(html).toContain("Advisory findings");
    expect(html).toContain('title="build/delivery.ts:1">delivery.ts:1');
  });

  it("renders the error-run state with one next action and the streak", () => {
    const html = renderApp(state("run", { runs: { project: "example-project", runs: exRuns } }, { view: { run: "r-err2", fresh: new Set() } }));
    expect(html).toContain("Error at rules intact");
    expect(html).toContain("stopped at step 1 of 4");
    expect(html).toContain("not reached");
    expect(html).toContain("Same outcome, 2 runs in a row");
    expect(nextActions(html)).toEqual([ERROR_NEXT]);
  });

  it("plays a run's change video with its keyframes, and shows nothing extra for a run without one", () => {
    const recorded = run({ run: "r-video", video: { file: "change.webm", keyframes: ["01-before.jpg", "02-after.jpg"] } });
    const page = (id: string) => renderApp(state("run", { runs: { project: "example-project", runs: [recorded, ...exRuns] } }, { view: { run: id, fresh: new Set() } }));
    const html = page("r-video");
    const src = (file: string) => `/api/video?project=example-project&amp;run=r-video&amp;file=${file}`;
    expect(html).toContain(`<video controls preload="metadata" width="1280" height="800" src="${src("change.webm")}"></video>`);
    expect(html).toContain("Recorded by the agent that made the change · 2 keyframes");
    expect([...html.matchAll(/<img src="([^"]+)" alt="([^"]+)"/g)].map((m) => [m[1], m[2]])).toEqual([[src("01-before.jpg"), "Keyframe 01-before.jpg"], [src("02-after.jpg"), "Keyframe 02-after.jpg"]]);
    for (const id of ["r-pass", "r-err2"]) {
      const plain = page(id);
      expect(plain).not.toContain("<video");
      expect(plain).not.toContain("Change video");
    }
  });

  it("uses sidebar links as the project switcher on project pages", () => {
    const data = {
      layers,
      violations,
      runs: { project: "example-project", runs: exRuns },
      failures: { project: "example-project", findings: [], problems: [], alerts: [] },
    };
    for (const page of ["runs", "failures", "packs", "rule-strength", "violations"]) {
      const html = renderApp(state(page, data));
      const sidebar = html.match(/<ul class="nav project-nav" aria-label="Projects">([\s\S]*?)<\/ul>/)?.[1] ?? "";
      expect(sidebar).toContain('href="/project?project=example-project" aria-current="page"');
      expect(sidebar).toContain('href="/project?project=warden"');
      expect(html).not.toContain('data-nav="project"');
    }
  });

  it("keeps watch management in Configuration and describes Warden on About without activity", () => {
    const configuration = renderApp(state("configuration", { layers, tamper }));
    const about = renderApp(state("about", { layers, tamper }));
    expect(configuration).toContain('aria-label="Dashboard"');
    expect(configuration).toContain('href="/configuration" aria-current="page">Configuration');
    expect(configuration).toContain("Choose project folder");
    expect(configuration).toContain("Watched projects");
    expect(configuration).not.toMatch(/pack-settings|watch-root|aria-label="Policy"/);
    expect(about).toContain("What Warden does");
    expect(about).toContain("<dt>Deterministic</dt>");
    expect(about).toContain("<dt>Judgment</dt>");
    expect(about).toContain("<dt>Prose</dt>");
    expect(about).toContain("Tamper alerts");
    expect(about).toContain('href="/pack-catalog">Browse packs and adapters');
    expect(about).toContain('href="/pack-catalog#adapter-eslint"');
    expect(about).toContain('implementation: &quot;eslint:warden/no-comments&quot;');
    expect(about).toContain("mustFail: |");
    expect(about).toContain("mustPass: |");
    for (const term of ["Edit", "Commit", "Boundary", "Published branch", "After the fact", "Static analysis", "Runtime checks", "Models and proofs", "Judgment and review", "Written guidance"]) {
      expect(about).toContain(`<dt>${term}</dt>`);
    }
    expect(about).toContain("warden audit --tier boundary");
    expect(about).toContain("warden candidate");
    expect(about).toContain("warden publish");
    expect(about).not.toMatch(/source-drift|pack-settings/);
  });

  it("bounds Overview to six projects and 50 recent runs, with a separate full gallery", () => {
    const watched = Array.from({ length: 8 }, (_, i) => ({ project: `repo-${i}`, openAlerts: 0 }));
    const runs = { "repo-0": Array.from({ length: 52 }, (_, i) => run({ run: `entry-${i}`, at: at(i) })) };
    const all = { projects: watched, tamper: { open: [] }, runs };
    const overview = renderApp(state("overview", all, { projects: watched }));
    const gallery = renderApp(state("projects", all, { projects: watched }));
    expect(overview.match(/class="project-card"/g)).toHaveLength(6);
    expect(overview.match(/<tr data-run-row/g)).toHaveLength(50);
    expect(overview).toContain('href="/projects">See more');
    expect(overview).not.toContain('run=entry-1"');
    expect(gallery.match(/class="project-card"/g)).toHaveLength(8);
    expect(gallery).not.toMatch(/Recent runs|carousel-card/);
  });

  it("keeps the same watch button identity when a project is stopped", () => {
    const project = projects[0]?.project;
    const active = renderApp(state("packs", { layers }));
    const stopped = renderApp(state("packs", { watch: { added: [], paused: [project] }, projects: projects.slice(1) }, { view: { watchSaving: true } }));
    expect(active).toContain('id="watch-toggle-example-project" data-watch="example-project" data-watching="false"');
    expect(stopped).toContain('id="watch-toggle-example-project" data-watch="example-project" data-watching="true" aria-label="Resume watching example-project" aria-disabled="true"');
  });

  it("groups rules by their authored practice and shows their strength", () => {
    const html = renderApp(state("rule-strength", { layers }, { project: "warden", view: { ruleGroup: "purpose" } }));
    expect(html).toContain('data-rule-group="purpose" aria-pressed="true"');
    expect(html).toContain('<h2 class="h2">core</h2>');
    expect(html).toContain('<h3 class="policy-subhead">Keep source free of comments.</h3><ul class="policy-rules">');
    expect(html).toContain('Deterministic · lint');
    expect(html).toContain('Prose · instruction');
    expect(html).toContain('<code>warden-no-comments</code>');
  });

  it("groups saved pack states and exposes checks and readiness without disclosure", () => {
    const layersWithSettings = {
      ...layers,
      packSettings: {
        root: "/p/w",
        packs: [{ id: "core", on: true, required: true }, { id: "principles", on: false, required: false }],
        details: [{
          id: "principles",
          setup: "Configure & verify.",
          adapters: [{ id: "cmd", status: "Needs setup", setup: "Install <runner>." }],
          checks: [
            { id: "check-1", statement: "Check the <boundary>.", adapter: "cmd", runs: ["commit"] },
            { id: "check-2", statement: "Check the <boundary>.", adapter: "cmd", runs: ["edit"] },
          ],
        }],
      },
    };
    const html = renderApp(state("packs", { layers: layersWithSettings }, { project: "warden", view: { packDraft: new Map([["principles", true]]), fresh: new Set() } }));
    expect(html).toMatch(/id="enabled-packs">.*?<\/h3>.*?href="#pack-info-core"/);
    expect(html).toMatch(/id="disabled-packs">.*?<\/h3>.*?href="#pack-info-principles"/);
    expect(html).toContain('href="#pack-info-principles"');
    expect(html).toContain('data-pack="principles" aria-label="principles pack" checked>On (unsaved)');
    expect(html).toContain("On · Required");
    expect(html).toContain("Check and setup details are unavailable.");
    expect(html.match(/<strong>Check the &lt;boundary&gt;.<\/strong>/g)).toHaveLength(1);
    expect(html).toContain("<code>check-2</code><span>cmd · edit</span>");
    expect(html).toContain("Configure &amp; verify.");
    expect(html).toContain("Install &lt;runner&gt;.");
    expect(html).not.toContain("<details");
    expect(html.indexOf('data-action="discard-packs"')).toBeGreaterThan(html.indexOf('data-pack="principles"'));
  });

  it("renders violations by pack with counts and the ratchet", () => {
    const html = renderApp(state("violations", { violations: { ...violations, availablePacks: layers.packs, ratchet: [43634, 43634] } }));
    expect(html).toContain("Violations · example-project");
    expect(html).toContain("30,100");
    expect(html).toContain("43,634 → 43,634");
    expect(html).toContain("blocking until fixed");
    expect(html).toContain("Off in this project · 9 rules");
  });

  it("renders determinism shares and stops", () => {
    const projects = determinism.projects.map((p) => p.project === "example-project" ? { ...p, depth: exRuns.length, stops: { error: 2 } } : p);
    const html = renderApp(state("determinism", { determinism: { projects } }));
    expect(html).toContain("67%");
    expect(html).toContain("No run has reached rules yet");
    expect(html).toContain("Stops before any rule ran");
    expect(html).toMatch(/example-project<\/td><td class="r">0<\/td><td class="r">0<\/td><td class="r">2<\/td>/);
  });

  it("renders the tamper state with exactly one next action", () => {
    const html = renderApp(state("tamper", { tamper }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("Tamper detected in warden");
    expect(nextActions(html)).toEqual([detection.next]);
    expect(html).toContain("Open now · 1 detection");
    expect(html).toContain("Not open now");
  });

  it("shows alert history state by repository or by checkout and keeps unknown legacy records neutral", () => {
    const cloneA = { project: "warden", root: "/p/clone-a", repo: "/p/clone-a/.git" };
    const cloneB = { project: "warden", root: "/p/clone-b", repo: "/p/clone-b/.git" };
    const worktreeB = { ...cloneB, root: "/p/worktree-b" };
    const hook = { file: "pre-commit", detail: "hook-unwired", next: "inspect Git hooks" };
    const lock = { file: ".warden/lock.json", detail: "lock-drift", next: "inspect the lock" };
    const open = [{ ...cloneB, ...hook }, { ...cloneB, ...lock }];
    const recent = [
      { ...cloneA, ...hook, at: at(10) },
      { ...worktreeB, ...hook, at: at(11) },
      { ...cloneB, ...lock, at: at(12) },
      { ...worktreeB, ...lock, at: at(13) },
      { project: "warden", ...hook, at: at(14) },
      { project: "warden", repo: cloneB.repo, ...lock, at: at(15) },
    ];
    const html = renderApp(state("tamper", { tamper: { open, recent } }));
    const history = html.slice(html.indexOf('class="tamper-history-table"'));
    const rows = [...history.matchAll(/<tr><td>(.*?)<\/tr>/g)].map((match) => match[1]);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toContain('title="/p/clone-a">…/p/clone-a');
    expect(rows[0]).toContain(">Not open now<");
    expect(rows[1]).toContain('title="/p/worktree-b">…/p/worktree-b');
    expect(rows[1]).toContain(">Open<");
    expect(rows[2]).toContain(">Open<");
    expect(rows[3]).toContain(">Not open now<");
    expect(rows[4]).toContain("Checkout unavailable");
    expect(rows[4]).toContain(">Unknown<");
    expect(rows[5]).toContain("Repo …/p/clone-b");
    expect(rows[5]).toContain(">Unknown<");
  });

  it("renders the refused outcome with its next action", () => {
    const refused = run({ run: "r-ref", at: at(45), tier: "commit", trigger: "git-commit", outcome: "refused", result: undefined, exit: 1, steps: { "rules-intact": 2 }, next: "start the daemon: warden daemon install", ratchet: undefined, rules: undefined });
    const html = renderApp(state("run", { runs: { project: "example-project", runs: [refused, ...exRuns] } }, { view: { run: "r-ref", fresh: new Set() } }));
    expect(html).toContain("Refused at rules intact");
    expect(nextActions(html)).toEqual(["start the daemon: warden daemon install"]);
    const projects = determinism.projects.map((p) => p.project === "example-project" ? { ...p, depth: exRuns.length + 1, latest: refused, stops: { error: 2, refused: 1 } } : p);
    const stops = renderApp(state("determinism", { determinism: { projects } }));
    expect(stops).toMatch(/example-project<\/td><td class="r">0<\/td><td class="r">1<\/td><td class="r">2<\/td>/);
  });

  it("renders the sparse-checkout next action of a commit run whose failing file is not on disk", () => {
    const next = "run git sparse-checkout add --skip-checks -- 'packs/core' to bring packs/core/a.ts onto disk, then change the code at the lines above to match \"Do this\"";
    const sparse = run({ run: "r-sparse", at: at(45), tier: "commit", trigger: "git-commit", result: "fail", exit: 1, treeOid: "abc", failures: [{ file: "packs/core/a.ts", line: 3, guardrail: "warden-no-comments", practice: "no-comments" }], next });
    const html = renderApp(state("run", { runs: { project: "example-project", runs: [sparse, ...exRuns] } }, { view: { run: "r-sparse", fresh: new Set() } }));
    expect(html).toContain("Check blocked");
    expect(nextActions(html).map((n) => n.replaceAll("&#39;", "'").replaceAll("&quot;", '"'))).toEqual([next]);
  });

  it("renders a run that stopped before its first step", () => {
    const early = run({ run: "r-early", outcome: "error", result: undefined, exit: 2, steps: {}, next: "run warden check --base main", ratchet: undefined, rules: undefined });
    const html = renderApp(state("run", { runs: { project: "example-project", runs: [early] } }, { view: { run: "r-early", fresh: new Set() } }));
    expect(html).toContain("Error before the first step");
    expect(checks(html)).toEqual([
      ["skip", "No open alerts", "not reached", ""],
      ["skip", "Rules intact", "not reached", ""],
      ["skip", "Tools ready", "not reached", ""],
      ["skip", "Rules", "did not run, because Warden stopped first", ""],
    ]);
    expect(html).toContain("0 passed · 0 failed · 4 not run");
    expect(nextActions(html)).toEqual(["run warden check --base main"]);
  });

  it("renders gate-off and unchecked-commit detections with their API next action and no lock art", () => {
    const open = [
      { project: "warden", root: "/p/w", file: "run r-9", detail: "gate-off", next: "run warden check at the commit tier without WARDEN_DAEMON=off" },
      { project: "warden", root: "/p/w", file: "3f2a9c1", detail: "unchecked-commit", next: "run warden check --base main and fix what it reports" },
    ];
    const html = renderApp(state("tamper", { tamper: { open, recent: [] } }));
    expect(nextActions(html)).toEqual([open[0]?.next]);
    expect(html).toContain("skipped the daemon gate");
    expect(html).toContain("without a commit check that judged its tree");
    expect(html).not.toContain("The key no longer fits");
  });

  it("says so when a linked run is not among the fetched runs", () => {
    const html = renderApp(state("run", { runs: { project: "example-project", runs: exRuns } }, { view: { run: "r-old", fresh: new Set() } }));
    expect(html).toContain('Warden has no retained record for run <span class="mono">r-old</span> in example-project.');
    expect(html).not.toContain("Error at rules intact");
  });

  it("escapes band names from the layers API", () => {
    const html = renderApp(state("rule-strength", { layers: { ...layers, bands: [{ band: '"><x-inj>', kinds: [] }] } }, { project: "warden" }));
    expect(html).not.toContain("<x-inj>");
  });

  it("renders the tamper page clear when nothing is open", () => {
    const html = renderApp(state("tamper", { tamper: { open: [], recent: [] } }));
    expect(html).toContain("No open tamper detections in any watched project.");
    expect(nextActions(html)).toEqual([]);
  });

  it("renders the empty state on every project page when nothing is watched", () => {
    const overview = renderApp({ ...state("overview", {}), projects: [], data: { projects: [], tamper: { open: [] } } });
    expect(overview).toContain("No projects are watched yet");
    expect(overview).toContain('href="/configuration">Add a project');
    for (const page of ["project", "runs", "run", "rule-strength", "violations", "determinism", "tamper"]) {
      const html = renderApp({ ...state(page, {}), projects: [], data: { projects: [] } });
      expect(html).toContain("No projects are watched yet");
      expect(nextActions(html)).toEqual(["run warden init in a project"]);
    }
  });

  it("renders the daemon-lost state over the frozen page", () => {
    const html = renderApp({ ...state("overview", {}), lost: true, frozen: "<p>frozen overview</p>", frozenAt: at(41) });
    expect(html).toContain("The Warden daemon stopped answering");
    expect(html).toContain("Daemon not answering");
    expect(html).toContain('<div class="frozen"');
    expect(html).toContain("<p>frozen overview</p>");
    expect(html).toContain("Reconnecting every 10 seconds");
    expect(nextActions(html)).toEqual(["run warden daemon install"]);
  });

  it("renders an API error with the next action the API gave", () => {
    const html = renderApp({ ...state("packs", {}), error: { status: 422, error: "lock written by an older Warden", next: "run warden compile" } });
    expect(html).toContain("lock written by an older Warden");
    expect(nextActions(html)).toEqual(["run warden compile"]);
  });

  it("escapes values from the API", () => {
    const html = renderApp(state("tamper", { tamper: { open: [{ ...detection, file: "<img src=x onerror=alert(1)>" }], recent: [] } }));
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("an unwired project and audit mode", () => {
  const hook = { project: "example-project", root: "/p/ex", file: ".warden/generated/hooks/pre-commit", detail: "hook-unwired", next: "make .git/hooks/pre-commit run Warden" };
  const unchecked = { project: "example-project", root: "/p/ex", file: "4fbbfa67b769", detail: "unchecked-commit", next: "check commit 4fbbfa67b769" };
  const unwiredRun = run({ run: "r-unwired", at: at(39), alert: "hook-unwired", next: hook.next, rules: { "warden-no-comments": 0.3 }, cachedRules: ["warden-no-suppressions"] });
  const wired = [{ ...projects[0], lastRun: unwiredRun, openAlerts: 3, mode: "enforce", unwired: [hook] }, projects[1]];
  const at2 = (page: string, data: Record<string, unknown>, view: Record<string, unknown> = {}) => ({ ...state(page, data, { view: { fresh: new Set(), ...view } }), projects: wired, data: { projects: wired, ...data } });

  it("shows an unwired project as its own setup error, apart from tamper alerts and rule results", () => {
    const overview = renderApp(at2("overview", { tamper: { open: [hook, unchecked], recent: [] }, runs: { "example-project": [unwiredRun], warden: [] } }));
    expect(overview).toContain("Git pre-commit hook is not wired to Warden");
    expect(overview).toContain("1 of 3");
    const otherCard = renderApp(at2("overview", { tamper: { open: [hook, unchecked], recent: [] }, runs: { "example-project": [unwiredRun], warden: [] } }, { alertIndex: 1 }));
    expect(otherCard).toContain("2 of 3");
    expect(otherCard).toContain("unchecked-commit");
    const page = renderApp(at2("run", { runs: { project: "example-project", runs: [unwiredRun] } }, { run: "r-unwired" }));
    expect(page).toContain("Git pre-commit hook is not wired to Warden");
    expect(checks(page)).toEqual([
      ["fail", "No open alerts", "Warden is unwired. Git must invoke Warden’s generated pre-commit hook through the configured Git hooks path.", ""],
      ["pass", "Rules intact", "done", "170 ms"],
      ["pass", "Tools ready", "done", "1 ms"],
      ["pass", "warden-no-comments", "passed", "&lt;1 ms"],
      ["pass", "warden-no-suppressions", "passed, cached result", "cached"],
    ]);
    expect(page).toContain("4 passed · 1 failed · 0 not run");
  });

  it("labels audit-mode failures as recorded and not blocking", () => {
    const failed = run({ run: "r-audit-mode", result: "fail", exit: 0, mode: "audit", failedRules: ["warden-no-comments"], failures: [{ file: "b.ts", line: 1, guardrail: "warden-no-comments", practice: "no-comments" }] });
    const list = renderApp(at2("runs", { runs: { project: "example-project", runs: [failed] } }));
    expect(list).toContain("Failed · not blocked");
    expect(list).not.toContain(">Blocked</span>");
    expect(list).toContain("Enforcing: Failures block agent edits and commits.");
    const page = renderApp(at2("run", { runs: { project: "example-project", runs: [failed] } }, { run: "r-audit-mode" }));
    expect(page).toContain("Audit mode. Warden recorded this run and did not block.");
    expect(page).toContain("Rules failed in audit mode");
    expect(checks(page)).toContainEqual(["fail", "warden-no-comments", "failed · 1 finding shown below", "&lt;1 ms"]);
  });
});

describe("runs blocked by an open alert", () => {
  const alertRun = run({ run: "r-alert", at: at(39), tier: "commit", trigger: "git-commit", exit: 1, result: "pass", scope: "full", alert: "source-drift", next: "revert your change to src/a.ts" });

  it("shows a run blocked by an alert as blocked in the runs table and the run page, with the alert's next action", () => {
    const runs = [alertRun, run()];
    const list = renderApp(state("runs", { runs: { project: "example-project", runs } }, { view: { run: "r-alert", outcome: "not", fresh: new Set() } }));
    expect(list).toContain("1 not passing");
    expect(list).toContain("Blocked by alert");
    expect(list).toContain('href="/run?project=example-project&amp;run=r-alert"');
    const page = renderApp(state("run", { runs: { project: "example-project", runs } }, { view: { run: "r-alert", fresh: new Set() } }));
    expect(page).toContain("Blocked by an open tamper alert");
    expect(page).toContain("open tamper alert: source-drift");
    expect(page).not.toContain(">Pass<");
    expect(nextActions(page)).toEqual(["revert your change to src/a.ts"]);
  });

  it("names the Git hook that raised the alert and explains an agent edit’s zero exit", () => {
    const hookRun = { ...alertRun, tier: "edit", trigger: "agent-edit", exit: 0, alert: "hook-unwired" };
    const page = renderApp(state("run", { runs: { project: "example-project", runs: [hookRun] } }));
    expect(page).toContain("Git pre-commit hook is not wired to Warden");
    expect(page).toContain("The run’s rules passed. Warden reported a block to the agent hook and exited with status 0.");
    expect(page).not.toContain("open tamper alert: hook-unwired");
  });

  it("names the repository of each open detection", () => {
    const html = renderApp(state("tamper", { tamper: { ...tamper, open: [{ ...detection, repo: "/p/w/.git" }] } }));
    expect(html).toContain('title="/p/w/.git">…/p/w</div>');
  });
});

describe("UI QA fixes", () => {
  it("links the timestamp to the run page and keeps the history full width", () => {
    const html = renderApp(state("runs", { runs: { project: "example-project", runs: exRuns } }));
    expect(html).toContain('href="/run?project=example-project&amp;run=r-block" aria-label="Open git commit run at ');
    expect(html).toContain('<section class="mod run-list"');
    expect(html).not.toContain('id="detail"');
  });

  it("marks the current watched project in the sidebar, and the stylesheet styles it", async () => {
    const html = renderApp(state("runs", { runs: { project: "example-project", runs: exRuns } }));
    expect(html).toContain('href="/project?project=example-project" aria-current="page"');
    const css = await readFile(join(wardenRoot, "web/app.css"), "utf8");
    expect(css).toContain(".nav a[aria-current]{");
  });

  it("labels a project with no run in the gallery", () => {
    const watched = projects.map((entry) => ({ ...entry, lastRun: null, openAlerts: 0 }));
    const html = renderApp(state("overview", { projects: watched, tamper: { open: [] }, runs: {} }, { projects: watched }));
    expect(html.match(/>No runs yet<\/span>/g)).toHaveLength(2);
  });

  it("offers no dead link from the empty state and words None yet as plain text", () => {
    const html = renderApp({ ...state("packs", {}), projects: [], data: { projects: [] } });
    expect(html).not.toContain('href="/layers">See the bundled packs');
    expect(html).toContain('<li class="empty-item">None yet</li>');
    expect(html).toContain('<h1 class="h1">Configuration</h1>');
    expect(html).toContain('id="watch-add"');
  });

  it("makes the frozen page inert while the daemon is lost", () => {
    const html = renderApp({ ...state("overview", {}), lost: true, frozen: '<button data-action="pause">Pause live</button>', frozenAt: at(41) });
    expect(html).toMatch(/<div class="frozen" inert[ >]/);
  });

  it("retains the empty judgment band in the strength grouping", () => {
    const html = renderApp(state("rule-strength", { layers }, { project: "warden" }));
    const judgment = html.slice(html.indexOf(">Judgment</h2>"), html.indexOf(">Prose</h2>"));
    expect(judgment).toContain("No rules at this strength.");
    expect(html).not.toContain("<table");
  });
});

describe("review and UI QA round 2", () => {
  const lost = (page: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const live = state(page, data, extra);
    return renderApp({ ...live, lost: true, frozen: frozenHtml(live), frozenAt: at(41) });
  };

  it("shows only the banner's next action while the daemon is lost, over a real failing page", () => {
    const overview = lost("overview", { tamper, runs: { "example-project": exRuns, warden: [] } });
    expect(overview).toContain("example-project");
    expect(nextActions(overview)).toEqual(["run warden daemon install"]);
    expect(overview).not.toContain("Next action:");
    expect(overview.match(/next action/gi)).toHaveLength(1);
    const runPage = lost("run", { runs: { project: "example-project", runs: exRuns } }, { view: { run: "r-block", fresh: new Set() } });
    expect(runPage).toContain("Check blocked");
    expect(nextActions(runPage)).toEqual(["run warden daemon install"]);
    const list = lost("runs", { runs: { project: "example-project", runs: exRuns } }, { view: { run: "r-block" } });
    expect(nextActions(list)).toEqual(["run warden daemon install"]);
    expect(list).not.toContain(BLOCK_NEXT);
    expect(list).not.toContain(ERROR_NEXT);
    expect(list).not.toContain("See run details");
  });

  it("wraps long rule identifiers and recorded finding paths", async () => {
    const css = await readFile(join(wardenRoot, "web/app.css"), "utf8");
    expect(css).toContain(".policy-group,.policy-group .modh{overflow-wrap:anywhere}");
    expect(css).toContain("td.path{overflow-wrap:anywhere");
    const html = renderApp(state("run", { runs: { project: "example-project", runs: exRuns } }, { view: { run: "r-block", fresh: new Set() } }));
    expect(css).toMatch(/\.finding-row\{[^}]*overflow-wrap:anywhere/);
    expect(html).toContain('<div class="finding-location"><div class="mono">src/cli/view.ts:212</div>');
  });

  it("stacks each alert tag above its text below 780 px, so the link stays beside the text", async () => {
    const css = await readFile(join(wardenRoot, "web/app.css"), "utf8");
    expect(css.slice(css.indexOf("@media (max-width:779px)"))).toContain(".alert>.slot{flex-basis:100%}");
  });

  it("only renders the current alert card and wraps the carousel controls", () => {
    const data = { tamper, runs: { "example-project": exRuns, warden: [] } };
    const first = renderApp(state("overview", data));
    expect(first).toContain('data-alert="previous" data-index="1"');
    expect(first).toContain("Open project alerts");
    expect(first).not.toContain(">Open run</a>");
    const second = renderApp(state("overview", data, { view: { alertIndex: 1 } }));
    expect(second).toContain('data-alert="next" data-index="0"');
    expect(second).toContain('run=r-err2">Open run</a>');
    expect(second).not.toContain("Open project alerts");
  });

  it("names the time the data loaded, not the time of the last draw", () => {
    const html = renderApp(state("overview", { tamper, runs: { "example-project": exRuns, warden: [] } }, { loadedAt: Date.parse(at(10)) }));
    expect(html).toContain(`updated ${new Date(Date.parse(at(10))).toTimeString().slice(0, 8)}`);
  });

  it("says the page no longer reconnects when the event stream closed", () => {
    const html = renderApp({ ...state("overview", {}), lost: true, streamClosed: true, frozen: "", frozenAt: at(41) });
    expect(html).toContain("no longer reconnects on its own");
    expect(html).not.toContain("Reconnecting every");
  });

  it("escapes the project name in the sidebar", () => {
    const evil = [{ ...projects[0], project: "<x-inj>" }];
    const html = renderApp({ ...state("tamper", { tamper: { open: [], recent: [] } }), projects: evil });
    expect(html).toContain("&lt;x-inj&gt;");
    expect(html).not.toContain("<x-inj>");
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

    const html = renderApp(state("pack-catalog", { catalog }, { projects: [], project: undefined }));
    expect(html).toContain('href="/pack-catalog" aria-current="page">Pack catalog');
    expect(html).toContain('href="#adapter-eslint">ESLint');
    expect(html).toContain('href="/rule-catalog?pack=core">View rules');
    expect(html).toContain('href="#pack-performance">Nonblocking Event Loops');
    expect(html).toContain('href="#review-adapter-superpowers-review">Independent Requirements Review');
    expect(html).toContain('aria-label="Verdict behavior breakdown"');
    expect(html).toContain('>3 Deterministic</summary>');
    expect(html).toContain('>2 Depends on the check</summary>');
    expect(html).toContain('<code>warden-no-comments</code>');
    expect(html).toContain('<dt>Runs</dt><dd>Edit, Commit</dd>');
    expect(html).toContain('<dt>Runs</dt><dd>Boundary</dd>');
    expect(html).toContain('On demand from a review brief');
    expect(html).toContain('During warden compile or on demand with warden skill render');
    expect(html).toContain('<strong>Measured precision</strong>');
    expect(html).toContain('<code>warden report --learning</code>');
    for (const [key, anchor] of [["adapters", "adapter"], ["reviewAdapters", "review-adapter"], ["skillAdapters", "skill-adapter"]] as const) {
      for (const adapter of catalog[key]) {
        expect(adapter.description).not.toBe("");
        expect(["Deterministic", "Depends on the check", "Judgment-based", "No verdict"]).toContain(adapter.verdictBehavior);
        expect(html).toContain(`class="tag catalog-verdict">${adapter.verdictBehavior}</span>`);
        expect(html).toContain(`${adapter.type} · <code>${adapter.id}</code>`);
        expect(adapter.packs).toEqual(catalog.packs.filter((pack) => pack[key].includes(adapter.id)).map(({ id }) => id));
        expect(html).toContain(`id="${anchor}-${adapter.id}"`);
      }
    }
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
    const catalogState = (view: Record<string, unknown> = {}) => state("rule-catalog", { ruleCatalog }, { projects: [], project: undefined, view });
    const html = renderApp(catalogState());
    expect(html).toContain('href="/rule-catalog" aria-current="page">Rule catalog');
    expect(html.match(/<th scope="row">/g)).toHaveLength(expected.length);
    expect(html).toContain('aria-sort="ascending"><button type="button" id="rule-sort-name"');
    expect(html).toContain('href="/pack-catalog#adapter-eslint">ESLint');
    expect(html).toContain('href="/pack-catalog#pack-core">');
    expect(html).toContain('id="rule-sort-locations" data-rule-sort="locations">Automatic checks');
    const locations = (id: string) => html.match(new RegExp(`id="catalog-rule-[^"]+:${id}-row"[\\s\\S]*?<td class="rule-locations">([^<]+)</td>`))?.[1];
    expect(locations("warden-no-comments")).toBe("Agent edit hooks, Git pre-commit hook, Published branch audit");
    expect(locations("review-candidate-tests")).toBe("Published branch audit");
    expect(locations("typescript-strict-null")).toBe("Git pre-commit hook");
    const activation = renderApp(catalogState({ ruleFilters: { query: "pack activation in project checks" } }));
    const activationPacks = ruleCatalog.rules
      .filter((rule) => "activationCheck" in rule && rule.activationCheck === true)
      .map((rule) => rule.pack.id);
    expect(activationPacks).toEqual(Array(5).fill("collection-folders"));
    expect(activation).toContain(`5 of ${expected.length} rules`);
    expect(activation).toContain("<dt>Other entry points</dt><dd>Manual CLI check, Pack activation in Project Checks</dd>");
    expect(renderApp(catalogState({ ruleFilters: { query: "signed candidate check", pack: "core" } }))).toContain("No rules match");
    const candidates = renderApp(catalogState({ ruleFilters: { query: "signed candidate check" } }));
    expect(candidates).toContain('catalog-rule-review:review-candidate-tests-row');
    expect(candidates).toContain('catalog-rule-review:review-regression-witness-row');
    expect(candidates).not.toContain('catalog-rule-core:warden-no-comments-row');
    const filtered = renderApp(catalogState({ ruleFilters: { query: "warden-no-inline-suppressions ESLINT", pack: "core", runs: "commit", type: "Linter" } }));
    expect(filtered).toContain(`1 of ${expected.length} rules`);
    expect(filtered).toContain('catalog-rule-core:warden-no-inline-suppressions-row');
    expect(filtered).not.toContain('catalog-rule-core:warden-no-comments-row');
    expect(renderApp(catalogState({ ruleFilters: { pack: "core", runs: "boundary" } }))).toContain("No rules match");
    for (const direction of ["ascending", "descending"]) {
      const sorted = renderApp(catalogState({ ruleSort: { key: "budgetMs", direction } }));
      const budgets = [...sorted.matchAll(/<td class="r">([\d,]+)<\/td><td class="r">/g)]
        .map(([, value]) => Number(value?.replaceAll(",", "")));
      expect(budgets).toEqual(expected.map(({ budgetMs }) => budgetMs).sort((a, b) => direction === "ascending" ? a - b : b - a));
      expect(sorted).toContain(`aria-sort="${direction}"><button type="button" id="rule-sort-budgetMs"`);
    }
    const guidance = { ...ruleCatalog.rules[0], id: "instruction-only", name: "Instruction only", kind: "instruction",
      adapter: undefined, behavior: "No verdict", runs: ["edit"] };
    const guidanceHtml = renderApp(state("rule-catalog", { ruleCatalog: { rules: [guidance, ...ruleCatalog.rules] } },
      { view: { ruleFilters: { runs: "none" } } }));
    expect(guidanceHtml).toContain(":instruction-only-row");
    expect(guidanceHtml).toContain("<td>No adapter</td>");
    expect(guidanceHtml).toContain("<td>Guidance only</td>");
    expect(guidanceHtml).toContain('<td class="rule-locations">Agent guidance</td>');
    const editable = renderApp(state("rule-catalog", { ruleCatalog: { rules: [guidance, ...ruleCatalog.rules] } },
      { view: { ruleFilters: { runs: "edit" } } }));
    expect(editable).not.toContain(":instruction-only-row");
    expect(renderApp(state("rule-catalog", { ruleCatalog: { rules: [] } }))).toContain("This build contains no bundled rules.");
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

  it.each(["/", "/runs", "/run", "/failures", "/configuration", "/packs", "/rule-strength", "/layers", "/violations", "/determinism", "/tamper"])("serves %s as the page shell", async (path) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(res.type).toBe("text/html; charset=utf-8");
    expect(res.body).toContain('<script type="module" src="/app.js"></script>');
  });

  it.each([
    ["/app.css", "text/css; charset=utf-8", ".tag{"],
    ["/heartbeat.js", "text/javascript; charset=utf-8", "heartbeatClock"],
    ["/app.js", "text/javascript; charset=utf-8", 'from "./render.js"'],
    ["/render.js", "text/javascript; charset=utf-8", "export const renderApp"],
  ])("serves %s with its content type", async (path, type, text) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(res.type).toBe(type);
    expect(res.body).toContain(text);
  });

  it("serves every module imported by the dashboard entry point", async () => {
    const pending = new Set(["/app.js"]);
    for (const path of pending) {
      const module = await get(path);
      expect(module.status, path).toBe(200);
      expect(module.type, path).toBe("text/javascript; charset=utf-8");
      for (const [, specifier] of module.body.matchAll(/^(?:import|export) .+ from "([^"]+)";$/gm)) {
        if (specifier) pending.add(new URL(specifier, `http://localhost${path}`).pathname);
      }
    }
    expect(pending).toContain("/bridges/dashboard.js");
    const renderer = await import(pathToFileURL(join(wardenRoot, "web/render.js")).href);
    const previousExports = [
      "PAGES", "STEPS", "apiError", "beatText", "checklist", "checkoutPageUnavailable", "clock", "determinismPage",
      "durationBar", "emptyState", "esc", "failuresPage", "filterRuns", "frozenHtml", "lostBanner", "mainHtml",
      "notPassing", "outcome", "overviewPage", "packsPage", "pageTitle", "passed", "projectStatus", "renderApp",
      "ruleStrengthPage", "runPage", "runsPage", "share", "stoppedAt", "streakOf", "tamperPage", "unwiredBanner",
      "violationsPage", "weakest",
    ];
    expect(Object.keys(renderer)).toEqual(expect.arrayContaining(previousExports));
  });

  it("loads both dashboard fonts from the daemon", async () => {
    const [page, css] = await Promise.all([get("/"), get("/app.css")]);
    expect(page.body).not.toMatch(/fonts\.(?:googleapis|gstatic)\.com/);
    const fonts = ["/fonts/Archivo.woff2", "/fonts/JetBrainsMono.woff2"];
    for (const path of fonts) expect(css.body).toContain(`url("${path}")`);
    for (const font of await Promise.all(fonts.map(get))) {
      expect(font.status).toBe(200);
      expect(font.type).toBe("font/woff2");
      expect(font.body.slice(0, 4)).toBe("wOF2");
    }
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
