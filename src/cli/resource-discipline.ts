import { isAbsolute, join } from "node:path";
import { map, of, switchMap, type Subscription } from "rxjs";
import type { Daemon } from "../runner/daemon-runtime.js";
import { wardenHome } from "../runner/evidence.js";
import { optionalRecordText } from "../runner/sources/record-files.js";
import type { ProjectEntry } from "./daemon-projects.js";
import { sampleResources, type Sample } from "./sources/resource-sample.js";

type Report = Partial<Sample> & { status: string; at?: string; projects?: string[] };
const reports = new WeakMap<Daemon, Report>();
export const resourceReport = (daemon: Daemon): Report => reports.get(daemon) ?? { status: "disabled" };
export const resourceAlerts = (daemon: Daemon, project?: string) =>
  (resourceReport(daemon).alerts ?? []).filter((alert) => project === undefined || project === alert.project);

export function selectedRoots(entries: ProjectEntry[], projects: string[], paused: string[]) {
  const roots: Record<string, string> = {};
  for (const entry of entries) {
    if (!projects.includes(entry.project) || paused.includes(entry.project)) continue;
    for (const root of entry.auditOnly ? [entry.auditOnly.root] : entry.roots) roots[root] = entry.project;
  }
  return roots;
}

export function resourceMonitor(daemon: Daemon, root: string, entries: () => ProjectEntry[], notify: (project: string) => void) {
  const file = join(wardenHome(), "daemon", "resource-discipline.json");
  let pending: Subscription | undefined;
  let due = 0;
  const publish = (report: Report) => {
    const previous = resourceReport(daemon);
    reports.set(daemon, report);
    const keys = (r: Report) => r.alerts?.map((a) => [a.project, a.detail, a.pids]) ?? [];
    if (JSON.stringify(keys(previous)) === JSON.stringify(keys(report))) return;
    for (const project of new Set([...(previous.alerts ?? []), ...(report.alerts ?? [])].map((a) => a.project))) notify(project);
  };
  const tick = (now: number) => {
    if (now < due || (pending && !pending.closed)) return;
    due = now + 30000;
    pending = optionalRecordText(file).pipe(switchMap((text) => {
      if (text === undefined) return of({ status: "disabled" });
      const { python, projects } = JSON.parse(text);
      if (typeof python !== "string" || !isAbsolute(python) || !Array.isArray(projects) || !projects.every((p) => typeof p === "string")) {
        throw new Error("Invalid resource settings");
      }
      const roots = selectedRoots(entries(), projects, daemon.watchSettings.paused);
      if (!Object.keys(roots).length) return of({ status: "No selected project is active" });
      return sampleResources(python, root, roots).pipe(map((sample) =>
        ({ ...sample, status: "active", at: new Date().toISOString(), projects: [...new Set(Object.values(roots))] })));
    })).subscribe({
      next: publish,
      error: () => {
        const status = "Resource data unavailable. Check resource-discipline.json, macOS, Python and psutil.";
        if (resourceReport(daemon).status !== status) process.stderr.write(status + "\n");
        publish({ ...resourceReport(daemon), status });
      },
    });
  };
  return { tick, close: () => pending?.unsubscribe() };
}

export function resourceText(report: Report): string {
  const lines = [report.status];
  if (report.at) lines.push("Last sample " + report.at + " · " + report.projects?.join(", ") + " · memory pressure " + report.pressure + " · skipped " + report.skipped);
  for (const alert of report.alerts ?? []) lines.push(alert.project + " · " + alert.detail + " · " + alert.file, alert.next);
  return lines.join("\n") + "\n";
}
