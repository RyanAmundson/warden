import { computed, signal } from "@angular/core";
import { dashboardEvents } from "../../../src/io/sources/dashboard-events.ts";
import { snapshot } from "../../../src/io/bridges/snapshot.ts";
import { afterDelay, clockTicks, wallTime } from "../../../src/runner/sources/clock.ts";
import { refreshResource, refreshProject, refreshWhere, resource } from "./resources.js";

const clock = () => snapshot(wallTime());

export const health = resource("/api/health");
export const currentTime = signal(clock());
export const lastBeat = signal(clock());
export const streamClosed = signal(false);
export const arrivals = signal(new Map());

export const lost = computed(() => currentTime() - lastBeat() > (health().data?.staleAfterMs ?? 30000));

const pending = { projects: new Set(), directory: false, timer: undefined };

const flush = () => {
  pending.timer = undefined;
  if (pending.directory) refreshWhere((path) => path.startsWith("/api/projects") || path === "/api/overview");
  for (const project of pending.projects) refreshProject(project);
  pending.projects.clear();
  pending.directory = false;
};

const queue = (project) => {
  if (project === undefined) pending.directory = true;
  else pending.projects.add(project);
  pending.timer ??= afterDelay(250).subscribe(flush);
};

const projectIn = (data) => {
  if (data === undefined) return undefined;
  const parsed = JSON.parse(data);
  return typeof parsed?.project === "string" ? parsed.project : undefined;
};

const noteArrival = (project) => {
  if (project === undefined) return;
  arrivals.update((held) => new Map(held).set(project, clock()));
};

const beat = () => {
  lastBeat.set(clock());
  streamClosed.set(false);
};

const reconnected = () => {
  const wasLost = lost();
  beat();
  if (wasLost) refreshWhere(() => true);
};

const handle = (event) => {
  if (event.type === "heartbeat" || event.type === "open") return reconnected();
  if (event.type === "error") return streamClosed.set(event.closed);
  const project = event.type === "projects" ? undefined : projectIn(event.data);
  if (event.type === "evidence") noteArrival(project);
  queue(project);
};

export const startLive = () => {
  const events = dashboardEvents("/api/events").subscribe(handle);
  const ticks = clockTicks(1000).subscribe(() => currentTime.set(clock()));
  return () => {
    events.unsubscribe();
    ticks.unsubscribe();
  };
};

export const reconnect = () => refreshResource("/api/health").then(reconnected);
