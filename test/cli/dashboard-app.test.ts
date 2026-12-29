import { of } from "rxjs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

type Reply = { status?: number; body: unknown };
type Run = Record<string, unknown>;
type Held = { data?: unknown; error?: unknown };
type Component = (props: Record<string, unknown>) => ReturnType<typeof createElement>;

const webApp = resolve(import.meta.dirname, "../../web/app");
const load = <T>(path: string): Promise<T> => import(pathToFileURL(join(webApp, path)).href) as Promise<T>;

const origin = "http://127.0.0.1:7419";
let replies: Record<string, Reply | (() => Reply)> = {};
let requested: string[] = [];

class FakeSource {
  static OPEN = 1;
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 1;
  listeners: Record<string, ((event: { data?: string }) => void)[]> = {};
  constructor() {
    FakeSource.all.push(this);
  }
  addEventListener(name: string, listener: (event: { data?: string }) => void): void {
    (this.listeners[name] ??= []).push(listener);
  }
  fire(name: string, data?: unknown): void {
    for (const listener of this.listeners[name] ?? []) listener(data === undefined ? {} : { data: JSON.stringify(data) });
  }
  close(): void {
    this.readyState = 2;
  }
}

const answer = (path: string): Reply => {
  const reply = replies[path] ?? { status: 404, body: { error: `no reply for ${path}`, next: "add one" } };
  return typeof reply === "function" ? reply() : reply;
};

const fakeFetch = async (path: string) => {
  requested.push(path);
  const { status = 200, body } = answer(path);
  return { ok: status < 400, status, json: async () => body };
};

const place = { pathname: "/", search: "", hash: "", href: `${origin}/` };

const moveTo = (href: string): void => {
  const url = new URL(href, origin);
  Object.assign(place, { pathname: url.pathname, search: url.search, hash: url.hash, href: url.href });
};

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};

const run = (over: Record<string, unknown> = {}) => ({ at: "2026-12-15T17:00:00.000Z", run: "r1", tier: "edit", trigger: "agent-edit", outcome: "ran", result: "pass", exit: 0, ms: 900, steps: { "rules-intact": 10 }, ...over });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-15T17:00:10.000Z") });
  vi.resetModules();
  replies = { "/api/health": { body: { status: "ok", version: "0.1.29", staleAfterMs: 30000 } } };
  requested = [];
  FakeSource.all = [];
  moveTo("/");
  vi.stubGlobal("fetch", fakeFetch);
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("location", place);
  vi.stubGlobal("history", { pushState: (_: unknown, __: string, href: string) => moveTo(href), replaceState: (_: unknown, __: string, href: string) => moveTo(href) });
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("removeEventListener", vi.fn());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("marks runs that arrived after the dashboard clock's mount time as fresh", async () => {
  const clock = await import("../../src/runner/sources/clock.js");
  vi.spyOn(clock, "wallTime").mockReturnValue(of(Date.parse(run().at) - 1));
  const { Key } = await import("../../web/app/views/key.js");
  const markup = renderToStaticMarkup(createElement(Key, { color: "#D9452B", runs: [run()], label: "warden key" }));
  expect(markup).toContain("tooth depth-1 fresh");
});

it("cuts one tooth per run, at most 16: shallow for a pass, deeper for findings, errors, then alerts", async () => {
  const { Key, toothDepth } = await import("../../web/app/views/key.js");
  expect(toothDepth(run())).toBe(1);
  expect(toothDepth(run({ result: "fail", exit: 1 }))).toBe(2);
  expect(toothDepth(run({ outcome: "error", result: undefined, exit: 2 }))).toBe(3);
  expect(toothDepth(run({ outcome: "tampered" }))).toBe(4);
  expect(toothDepth(run({ alert: "unchecked-commit" }))).toBe(4);
  expect(toothDepth(run({ result: undefined }))).toBe(0);
  expect(toothDepth(run({ outcome: "empty", result: undefined }))).toBe(1);
  const runs = Array.from({ length: 20 }, (_, i) => run({ run: `r${i}` }));
  const markup = renderToStaticMarkup(createElement(Key, { color: "#D9452B", runs, label: "warden key" }));
  expect(markup.match(/<polygon/g)).toHaveLength(16);
  expect(markup).toContain('aria-label="warden key"');
});

it("hangs the projects that need you first on the ring", async () => {
  const { ringOrder } = await load<{ ringOrder: (projects: Run[]) => { project: string }[] }>("views/ring.js");
  const projects = [
    { project: "a", openAlerts: 0, unwired: [], lastRun: run() },
    { project: "b", openAlerts: 0, unwired: [], lastRun: run({ outcome: "error", result: undefined }) },
    { project: "c", openAlerts: 3, unwired: [], lastRun: run() },
  ];
  expect(ringOrder(projects).map((entry) => entry.project)).toEqual(["c", "b", "a"]);
});

type Shape = { cy: number; ry: number; lean: number; wall: number; width: number };
type LoopView = { loopShape: (count: number, docked?: number) => Shape; hangingPoints: (count: number, shape: Shape) => { left: number; top: number; lean: number }[] };

it("hangs every key on the loop, lowest in the middle, and widens the loop as keys are added", async () => {
  const { hangingPoints, loopShape } = await load<LoopView>("views/loop.js");
  const hang = (count: number) => hangingPoints(count, loopShape(count));
  const points = hang(5);
  expect(points).toHaveLength(5);
  expect(points[2]).toMatchObject({ left: 50, top: 44 });
  expect(points[0]?.top).toBeCloseTo(points[4]?.top ?? 0);
  expect(points[0]?.top).toBeLessThan(points[1]?.top ?? 0);
  expect(hang(1)).toMatchObject([{ left: 50, top: 44 }]);
  for (const count of [2, 8, 20]) {
    for (const point of hang(count)) expect(point.top).toBeGreaterThan(0);
  }
  expect(loopShape(8).width).toBeGreaterThan(loopShape(5).width);
});

it("overlaps keys once the loop fills the page, and threads the wire only through holes that show", async () => {
  const { LoopThrough, loopShape, pitchOf } = await load<{ LoopThrough: Component; loopShape: (count: number) => Shape; pitchOf: (count: number) => number }>("views/loop.js");
  for (const count of [4, 14, 30]) expect((pitchOf(count) * loopShape(count).width) / 100).toBeCloseTo(112, 0);
  const grips = (count: number, front: number) => [...renderToStaticMarkup(createElement(LoopThrough, { shape: loopShape(count), count, front }))
    .matchAll(/transparent calc\([\d.]+% - (16px|clamp)/g)].map((match) => match[1]).slice(0, count);
  expect(grips(4, -1)).toEqual(["16px", "clamp", "clamp", "clamp"]);
  expect(grips(4, 2)).toEqual(["clamp", "clamp", "16px", "clamp"]);
});

it("holds the pointed key in front, then the page's own project", async () => {
  moveTo("/project?project=warden");
  const { held, hold, release } = await load<{ held: () => string | undefined; hold: (project: string) => void; release: (project: string) => void }>("store/held.js");
  expect(held()).toBe("warden");
  hold("agent-coupler");
  hold("context-manager");
  release("agent-coupler");
  expect(held()).toBe("context-manager");
  release("context-manager");
  expect(held()).toBe("warden");
});

it("lists pages in the rail and leaves projects to the keys", async () => {
  const directory = { projects: [{ project: "agent-coupler", openAlerts: 2, unwired: [] }] };
  replies["/api/projects?view=cards"] = { body: directory };
  const { refreshResource } = await load<{ refreshResource: (path: string) => Promise<void> }>("store/resources.js");
  await refreshResource("/api/projects?view=cards");
  const { Rail } = await load<{ Rail: Component }>("views/rail.js");
  const { Ring } = await load<{ Ring: Component }>("views/ring.js");
  const rail = renderToStaticMarkup(createElement(Rail, {}));
  const [bar, menu] = rail.split('id="menu-pages"');
  expect([...bar!.matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map(([, text]) => text)).toEqual(["Ring", "Projects"]);
  expect([...menu!.matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map(([, text]) => text)).toEqual(["Tamper", "Determinism", "Settings", "Pack catalog", "Rule catalog", "About"]);
  expect(rail).toContain('aria-label="Menu" popoverTarget="menu-pages"');
  expect(rail).not.toContain("agent-coupler");
  expect(renderToStaticMarkup(createElement(Ring, { compact: true }))).toContain("agent-coupler");
});

it("drops the loop onto the peg, then slides it into the band in one move", async () => {
  const { DOCKED, DOCKS, ENDS, LANDS, sceneAt } = await load<{ DOCKED: object; DOCKS: number; ENDS: number; LANDS: number; sceneAt: (seconds: number) => { drop: number; docked: number } }>("store/scene.js");
  expect(sceneAt(0).drop).toBeLessThan(-700);
  expect(sceneAt(LANDS).drop).toBeCloseTo(0);
  expect(sceneAt(DOCKS).docked).toBe(0);
  const slide = Array.from({ length: 21 }, (_, i) => sceneAt(DOCKS + ((ENDS - DOCKS) * i) / 20).docked);
  expect(slide).toEqual([...slide].sort((a, b) => a - b));
  expect(sceneAt(ENDS).docked).toBe(1);
  expect(Math.abs(sceneAt(ENDS).drop)).toBeLessThan(0.01);
  expect(DOCKED).toEqual({ drop: 0, docked: 1 });
});

it("prints each project's name, last result, and open alerts on its key", async () => {
  const last = run({ outcome: "error", result: undefined });
  replies["/api/projects?view=cards"] = { body: { projects: [{ project: "warden", openAlerts: 3, unwired: [], lastRun: last }] } };
  replies["/api/runs?project=warden&limit=16&view=list"] = { body: { runs: [last] } };
  const { refreshResource } = await load<{ refreshResource: (path: string) => Promise<void> }>("store/resources.js");
  await refreshResource("/api/projects?view=cards");
  const { Ring } = await load<{ Ring: Component }>("views/ring.js");
  const markup = renderToStaticMarkup(createElement(Ring, { compact: false }));
  expect(markup).toContain('aria-label="warden: 3 open alerts"');
  expect(markup).toMatch(/<strong>warden<\/strong><small class="plate-err">Error \d\d:\d\d<\/small>/);
  expect(markup).toContain('class="key-tag" title="3 open alerts">3<');
});

type Body = { angle: number; speed: number };
type Hanging = { loop: Body; keys: (Body & { name: string })[] };
type Pendulum = { atRest: (names: string[]) => Hanging; push: (state: Hanging, name: string, speed: number) => Hanging; advance: (state: Hanging, seconds: number) => Hanging; steady: (state: Hanging) => Hanging; isStill: (state: Hanging) => boolean };

const swingFor = ({ advance }: Pendulum, state: Hanging, seconds: number): Hanging[] => {
  const frames = [state];
  for (let i = 0; i < seconds * 60; i++) frames.push(advance(frames.at(-1) ?? state, 1 / 60));
  return frames;
};

it("swings a pushed key past its rest point, knocks its neighbour, and settles", async () => {
  const pendulum = await load<Pendulum>("store/pendulum.js");
  const frames = swingFor(pendulum, pendulum.push(pendulum.atRest(["a", "b", "c"]), "a", -6), 12);
  const angles = (index: number) => frames.map((frame) => frame.keys[index]?.angle ?? 0);
  expect(Math.min(...angles(0))).toBeLessThan(-0.1);
  expect(Math.max(...angles(0))).toBeGreaterThan(0.05);
  expect(Math.min(...angles(1))).toBeLessThan(-0.05);
  expect(Math.max(...frames.flatMap((frame) => frame.keys.map((key) => Math.abs(key.angle))))).toBeLessThan(0.6);
  const last = frames.at(-1);
  expect(last !== undefined && pendulum.isStill(last)).toBe(true);
});

it("brings the keys to rest soon after they arrive, and lets a later push swing them freely", async () => {
  const pendulum = await load<Pendulum>("store/pendulum.js");
  const swinging = swingFor(pendulum, pendulum.push(pendulum.atRest(["a", "b"]), "a", -3), 0.5).at(-1) ?? pendulum.atRest([]);
  const restsAfter = (state: Hanging) => swingFor(pendulum, state, 8).findIndex((frame) => pendulum.isStill(frame)) / 60;
  const arriving = restsAfter(pendulum.steady(swinging));
  expect(arriving).toBeGreaterThan(0);
  expect(arriving).toBeLessThan(1.5);
  expect(restsAfter(pendulum.push(pendulum.steady(swinging), "a", -3))).toBeGreaterThan(2 * arriving);
});

it("leaves the keys still under reduced motion", async () => {
  replies["/api/projects?view=cards"] = { body: { projects: [{ project: "warden", openAlerts: 0, unwired: [] }] } };
  const { refreshResource } = await load<{ refreshResource: (path: string) => Promise<void> }>("store/resources.js");
  await refreshResource("/api/projects?view=cards");
  const { allowSway, brush, sway } = await load<{ allowSway: (when: () => boolean) => void; brush: (project: string, distance: number, reach: number) => void; sway: () => Hanging }>("store/sway.js");
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  allowSway(() => false);
  brush("warden", 20, 1);
  expect(sway().keys).toEqual([]);
  allowSway(() => true);
  brush("warden", 20, 1);
  expect(sway().keys[0]?.speed).toBeLessThan(0);
});

type SplashStore = { splash: () => boolean; scene: () => { drop: number; docked: number }; skip: () => void; startSplash: (at: { page: string; seen: Pick<Storage, "getItem" | "setItem">; still: boolean }) => void };

const tab = (): Pick<Storage, "getItem" | "setItem"> => {
  const kept = new Map<string, string>();
  return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) };
};

const frames = (): ((count: number) => Promise<void>) => {
  const queued: ((time: number) => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: (time: number) => void) => queued.push(run));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  return async (count) => {
    for (let i = 0; i < count; i++) {
      await vi.advanceTimersByTimeAsync(20);
      for (const run of queued.splice(0)) run(performance.now());
    }
  };
};

it("waits on the wall until the daemon answers, plays once per tab, and leaves the ring docked", async () => {
  const pass = frames();
  const { splash, scene, startSplash } = await load<SplashStore>("store/splash.js");
  const seen = tab();
  replies["/api/projects?view=cards"] = () => ({ status: 503, body: { error: "starting", next: "wait" } });
  startSplash({ page: "overview", seen, still: false });
  expect(splash()).toBe(true);
  expect(scene().drop).toBeLessThan(-700);
  await settle();
  await pass(30);
  expect(scene().drop).toBeGreaterThan(-700);
  await pass(90);
  expect(splash()).toBe(false);
  expect(scene()).toEqual({ drop: 0, docked: 1 });
  startSplash({ page: "overview", seen, still: false });
  expect(splash()).toBe(false);
});

it("skips ahead to the slide", async () => {
  const pass = frames();
  replies["/api/projects?view=cards"] = { body: { projects: [] } };
  const { splash, scene, skip, startSplash } = await load<SplashStore>("store/splash.js");
  startSplash({ page: "overview", seen: tab(), still: false });
  await pass(2);
  await settle();
  skip();
  await pass(30);
  expect(scene().docked).toBeGreaterThan(0.3);
  await pass(35);
  expect(splash()).toBe(false);
});

it("opens at once on a linked page and under reduced motion", async () => {
  const { splash, startSplash } = await load<SplashStore>("store/splash.js");
  startSplash({ page: "run", seen: tab(), still: false });
  startSplash({ page: "overview", seen: tab(), still: true });
  expect(splash()).toBe(false);
});

it("shares one request per resource and keeps held data when a refresh fails", async () => {
  const { refreshResource, resource } = await load<{ refreshResource: (path: string) => Promise<void>; resource: (path: string) => () => Held }>("store/resources.js");
  replies["/api/overview"] = { body: { projects: [] } };
  const first = resource("/api/overview");
  expect(resource("/api/overview")).toBe(first);
  await settle();
  expect(requested.filter((path) => path === "/api/overview")).toHaveLength(1);
  expect(first().data).toEqual({ projects: [] });
  replies["/api/overview"] = { status: 503, body: { error: "busy", next: "wait" } };
  await refreshResource("/api/overview");
  expect(first().data).toEqual({ projects: [] });
  expect(first().error).toEqual({ status: 503, error: "busy", next: "wait" });
});

it("refreshes only the evidence event's project and machine-wide resources", async () => {
  const { resource } = await load<{ refreshResource: (path: string) => Promise<void>; resource: (path: string) => () => Held }>("store/resources.js");
  const { startLive } = await load<{ lost: () => boolean; startLive: () => () => void }>("store/live.js");
  for (const path of ["/api/overview", "/api/runs?project=a", "/api/runs?project=b"]) {
    replies[path] = { body: {} };
    resource(path);
  }
  const stop = startLive();
  await settle();
  requested = [];
  FakeSource.all[0]?.fire("evidence", { project: "a" });
  await vi.advanceTimersByTimeAsync(300);
  expect(requested.sort()).toEqual(["/api/health", "/api/overview", "/api/runs?project=a"]);
  stop();
});

it("goes lost after the stale threshold and recovers on the next heartbeat", async () => {
  const { lost, startLive } = await load<{ lost: () => boolean; startLive: () => () => void }>("store/live.js");
  const stop = startLive();
  await settle();
  expect(lost()).toBe(false);
  await vi.advanceTimersByTimeAsync(31000);
  expect(lost()).toBe(true);
  FakeSource.all[0]?.fire("heartbeat", { at: "now" });
  expect(lost()).toBe(false);
  stop();
});

it("switches pages in place and opens legacy Layers bookmarks as Packs", async () => {
  moveTo("/layers?project=warden");
  const { navigate, pathFor, currentRoute } = await load<{ navigate: (to: string) => void; pathFor: (page: string, params?: Record<string, string>) => string; currentRoute: () => { page: string; project?: string; params: URLSearchParams } }>("store/route.js");
  expect(currentRoute().page).toBe("packs");
  expect(currentRoute().project).toBe("warden");
  navigate(pathFor("run", { project: "warden", run: "r1" }));
  expect(place.pathname).toBe("/run");
  expect(currentRoute().page).toBe("run");
  expect(currentRoute().params.get("run")).toBe("r1");
  expect(pathFor("overview")).toBe("/");
});

it("filters runs by outcome, tier, and changed file", async () => {
  const { filterRuns } = await import("../../web/app/views/runs.js");
  const runs = [run({ run: "p", file: "src/a.ts" }), run({ run: "f", tier: "commit", result: "fail", exit: 1, failures: [{ file: "src/b.ts", guardrail: "g" }] })];
  expect(filterRuns(runs, { outcome: "not", tier: "", file: "" }).map((r) => r.run)).toEqual(["f"]);
  expect(filterRuns(runs, { outcome: "all", tier: "edit", file: "" }).map((r) => r.run)).toEqual(["p"]);
  expect(filterRuns(runs, { outcome: "all", tier: "", file: "b.ts" }).map((r) => r.run)).toEqual(["f"]);
});

it("explains a failed run without saying Warden blocked it", async () => {
  const { runMessage, streakOf } = await import("../../web/app/views/run.js");
  const failed = run({ result: "fail", exit: 1 });
  expect(runMessage(failed)[0]).toBe("Rules failed");
  expect(runMessage(run({ alert: "hook-unwired", result: "pass" })).join(" ")).toContain("does not invoke Warden");
  expect(runMessage(run({ outcome: "error", result: undefined, steps: { "rules-intact": 1 } }))[0]).toBe("Error at rules intact");
  for (const message of [failed, run({ alert: "unchecked-commit" })].map(runMessage)) expect(message.join(" ")).not.toMatch(/block/i);
  const first = run({ run: "a" });
  const same = [first, run({ run: "b" }), run({ run: "c", result: "fail" })];
  expect(streakOf(same, first).map((r) => r.run)).toEqual(["a", "b"]);
});

it("renders the overview from held data: activity outcomes, and alerts grouped with their next action", async () => {
  replies["/api/overview"] = { body: {
    projects: [{ project: "warden", openAlerts: 2, unwired: [], lastRun: run() }],
    runs: { warden: [run({ run: "r9", outcome: "error", result: undefined, exit: 2, next: "run warden compile" })] },
    tamper: { open: [
      { project: "warden", detail: "unchecked-commit", file: "abc", next: "check commit abc" },
      { project: "warden", detail: "unchecked-commit", file: "def", next: "check commit def" },
    ] },
  } };
  const { refreshResource } = await load<{ refreshResource: (path: string) => Promise<void>; resource: (path: string) => () => Held }>("store/resources.js");
  await refreshResource("/api/overview");
  const { OverviewPage } = await import("../../web/app/views/overview.js");
  const markup = renderToStaticMarkup(createElement(OverviewPage, {}));
  expect(markup).toContain("Live activity");
  expect(markup).toContain("Error · rules intact");
  expect(markup).toContain("2 open");
  expect(markup).toContain("check commit abc");
  expect(markup).not.toContain("check commit def");
});

it("shows held data with the error instead of blanking when the daemon stops answering", async () => {
  replies["/api/overview"] = { body: { projects: [], runs: {}, tamper: { open: [] } } };
  const { refreshResource } = await load<{ refreshResource: (path: string) => Promise<void>; resource: (path: string) => () => Held }>("store/resources.js");
  await refreshResource("/api/overview");
  replies["/api/overview"] = () => {
    throw new Error("connection refused");
  };
  await refreshResource("/api/overview");
  const { OverviewPage } = await import("../../web/app/views/overview.js");
  const markup = renderToStaticMarkup(createElement(OverviewPage, {}));
  expect(markup).toContain("Live activity");
  expect(markup).toContain("connection refused");
});

it("renders every page while it loads and after the API answers with an error", async () => {
  const { PAGES } = await load<{ PAGES: Record<string, Component> }>("views/pages.js");
  const { refreshWhere } = await load<{ refreshWhere: (matches: () => boolean) => void }>("store/resources.js");
  expect(Object.keys(PAGES).sort()).toEqual(["about", "configuration", "determinism", "failures", "overview", "pack-catalog", "packs", "project", "projects", "rule-catalog", "rule-strength", "run", "runs", "tamper", "violations"]);
  replies["/api/projects?view=cards"] = { body: { projects: [{ project: "warden", openAlerts: 0, unwired: [] }] } };
  const at = (page: string, query = "project=warden") => ({ page, project: "warden", params: new URLSearchParams(query), hash: "" });
  const pages = [...Object.entries(PAGES).map(([page, Page]) => [page, Page, at(page)] as const), ["checks", PAGES.project as Component, at("project", "project=warden&tab=checks")] as const];
  for (const [page, Page, where] of pages) expect(renderToStaticMarkup(createElement(Page, { at: where })), page).toMatch(/\S/);
  await settle();
  refreshWhere(() => true);
  await settle();
  for (const [page, Page, where] of pages) expect(renderToStaticMarkup(createElement(Page, { at: where })), page).toMatch(/\S/);
});

it("compares a worktree's check with the main checkout", async () => {
  const { versusMain } = await import("../../web/app/views/checkouts.js");
  const fail = { status: "Findings" };
  const pass = { status: "Passed" };
  expect(versusMain(fail, pass)).toBe("Only in this worktree");
  expect(versusMain(fail, { status: "Timed out" })).toBe("Also failing on main");
  expect(versusMain(pass, fail)).toBe("Fixed here, not on main yet");
  expect(versusMain(undefined, fail)).toBeUndefined();
  expect(versusMain(pass, pass)).toBeUndefined();
});

it("gives each project a stable cap color and an unknown project a neutral one", async () => {
  const { capColor } = await import("../../web/app/views/key.js");
  expect(capColor("warden", ["warden", "agent-coupler"])).toBe(capColor("warden", ["agent-coupler", "warden"]));
  expect(capColor("agent-coupler", ["warden", "agent-coupler"])).not.toBe(capColor("warden", ["warden", "agent-coupler"]));
  expect(capColor("warden", [])).toBe("#A9AFAE");
});

it("collapses consecutive runs of the same kind into one activity row", async () => {
  const { groupRuns } = await import("../../web/app/views/overview.js");
  const error = { project: "cm", trigger: "main audit", outcome: "error", result: undefined };
  const stream = [run({ ...error, run: "a" }), run({ ...error, run: "b" }), run({ project: "w", run: "c" }), run({ ...error, run: "d" })];
  expect(groupRuns(stream).map((group) => group.runs.map((r) => r.run))).toEqual([["a", "b"], ["c"], ["d"]]);
});

it("sets a next action's command as one mono span and keeps sentence punctuation outside paths", async () => {
  const { actionWords } = await import("../../web/app/views/common.js");
  const markup = renderToStaticMarkup(createElement("p", null, ...actionWords("ask the owner to run warden trust abc1234 --key <their key> --reason \"<why>\" in /Users/me/warden, in a terminal")));
  expect(markup).toContain('<code class="command">warden trust abc1234 --key &lt;their key&gt; --reason &quot;&lt;why&gt;&quot;</code>');
  expect(markup).toContain("<code>/Users/me/warden</code>,");
  expect(renderToStaticMarkup(createElement("p", null, ...actionWords("revert .warden/lock.json now")))).toContain("<code>.warden/lock.json</code>");
});
