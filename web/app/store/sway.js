import { signal } from "@angular/core";
import { takeWhile } from "rxjs";
import { frameSeconds } from "../../../src/io/sources/animation-frames.ts";
import { advance, atRest, hangKeys, isStill, push, steady, swingWhole } from "./pendulum.js";
import { resource } from "./resources.js";
import { ringOrder } from "./ring-order.js";

const NEWS = 3.4;
const JANGLE = [4.6, -3.8, 5.2, -4.4, 3.6];
const WHOLE = 0.38;
const BRUSH = 0.05;

export const sway = signal(atRest([]));

const allowed = signal(() => false);
const moving = signal(false);

export const allowSway = (when) => allowed.set(when);

const names = () => ringOrder(resource("/api/projects?view=cards")().data?.projects ?? []).map((p) => p.project);

const move = (seconds) => {
  const next = advance(sway(), seconds);
  sway.set(isStill(next) ? atRest(next.keys.map((key) => key.name)) : next);
};

const run = () => {
  if (moving()) return;
  moving.set(true);
  frameSeconds().pipe(takeWhile(() => !isStill(sway()))).subscribe({ next: move, complete: () => moving.set(false) });
};

const shove = (change) => {
  if (!allowed()()) return;
  sway.set(change(hangKeys(sway(), names())));
  run();
};

export const nudge = (project) => shove((state) => push(state, project, NEWS));

export const brush = (project, distance, reach) => shove((state) => push(state, project, -distance * reach * BRUSH));

export const settle = () => sway.update(steady);

export const jangle = () => shove((state) => swingWhole(state.keys.reduce((held, key, i) => push(held, key.name, JANGLE[i % JANGLE.length]), state), WHOLE));
