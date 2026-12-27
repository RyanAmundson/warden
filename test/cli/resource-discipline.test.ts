import { expect, it, vi } from "vitest";
import { of, Subject } from "rxjs";
import { resourceMonitor, resourceReport, selectedRoots } from "../../src/cli/resource-discipline.js";
import { sampleResources, type Sample } from "../../src/cli/sources/resource-sample.js";
import { optionalRecordText } from "../../src/runner/sources/record-files.js";
import type { Daemon } from "../../src/runner/daemon-runtime.js";
import type { ProjectEntry } from "../../src/cli/daemon-projects.js";

vi.mock("../../src/cli/sources/resource-sample.js", () => ({ sampleResources: vi.fn() }));
vi.mock("../../src/runner/sources/record-files.js", () => ({ optionalRecordText: vi.fn() }));

const entries = [{ project: "app", roots: [], repositories: [], auditOnly: { root: "/app" } },
  { project: "other", roots: ["/other"], repositories: [] }] as ProjectEntry[];

it("includes selected local audit roots and excludes paused projects", () => {
  expect(selectedRoots(entries, ["app"], [])).toEqual({ "/app": "app" });
  expect(selectedRoots(entries, ["app", "other"], ["app"])).toEqual({ "/other": "other" });
});

it("samples once per interval, clears alerts and cancels an unfinished scan on shutdown", () => {
  const daemon = { watchSettings: { paused: [] } } as unknown as Daemon;
  const notify = vi.fn();
  const monitor = resourceMonitor(daemon, "/warden", () => entries, notify);
  const sample = new Subject<Sample & { at: string }>();
  const last = new Subject<Sample & { at: string }>();
  const clean = { at: "2026-12-27T00:00:00Z", pressure: "normal", skipped: 0, processes: [], alerts: [] };
  vi.mocked(optionalRecordText).mockReturnValueOnce(of(undefined)).mockReturnValue(of('{"python":"/python","projects":["app"]}'));
  vi.mocked(sampleResources).mockReturnValueOnce(sample).mockReturnValueOnce(of(clean)).mockReturnValue(last);
  monitor.tick(0);
  expect(sampleResources).not.toHaveBeenCalled();
  monitor.tick(30000);
  monitor.tick(60000);
  expect(sampleResources).toHaveBeenCalledTimes(1);
  sample.next({ ...clean, alerts: [{ project: "app", repo: "/app", root: "/app", file: "1", detail: "scope", next: "review", pids: [1] }] });
  sample.complete();
  expect(resourceReport(daemon).alerts).toHaveLength(1);
  monitor.tick(70000);
  expect(resourceReport(daemon).alerts).toEqual([]);
  expect(notify.mock.calls).toEqual([["app"], ["app"]]);
  monitor.tick(80000);
  expect(sampleResources).toHaveBeenCalledTimes(2);
  monitor.tick(100000);
  expect(last.observed).toBe(true);
  monitor.close();
  expect(last.observed).toBe(false);
});
