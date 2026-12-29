import { computed, signal } from "@angular/core";
import { takeWhile } from "rxjs";
import { frameSeconds } from "../../../src/io/sources/animation-frames.ts";
import { lost } from "./live.js";
import { resource } from "./resources.js";
import { DOCKED, DOCKS, ENDS, LANDS, SETTLES, sceneAt } from "./scene.js";
import { jangle, settle } from "./sway.js";

const SEEN = "warden-splash";
const LONGEST_FRAME = 0.05;

const playing = signal(false);
const seconds = signal(0);
const hurried = signal(false);

const answered = () => {
  const { data, error } = resource("/api/projects?view=cards")();
  return data !== undefined || error !== undefined || lost();
};

export const splash = computed(() => playing());

export const scene = computed(() => (playing() ? sceneAt(seconds()) : DOCKED));

const swing = (before, now) => {
  if (before < LANDS && now >= LANDS) jangle();
  if (before < SETTLES && now >= SETTLES) settle();
};

const play = (passed) => {
  if (!answered()) return;
  const before = seconds();
  const next = before + Math.min(passed, LONGEST_FRAME);
  const now = hurried() ? Math.max(next, DOCKS) : next;
  seconds.set(now);
  swing(before, now);
  if (now >= ENDS) playing.set(false);
};

export const skip = () => hurried.set(true);

export const startSplash = ({ page, seen, still }) => {
  if (still || page !== "overview" || seen.getItem(SEEN) !== null) return;
  seen.setItem(SEEN, "shown");
  playing.set(true);
  frameSeconds().pipe(takeWhile(() => playing())).subscribe(play);
};
